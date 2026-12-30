"""Short-form routing against the pinned upstream extractors; all tests offline."""
import contextlib
import copy
import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch
from yt_dlp import YoutubeDL
from yt_dlp.utils import ExtractorError

# Reuse the adapter instance that owns the global request-handler registry.
from test_transport import transport

# IDs/URLs come from yt-dlp 2026.08.19 extractor fixture definitions. The tests
# check matching/routing, not whether those public posts remain available today.
YOUTUBE_ID = '18NGQq7p3LY'
YOUTUBE_URLS = (
    'https://www.youtube.com/shorts/' + YOUTUBE_ID,
    'https://m.youtube.com/shorts/' + YOUTUBE_ID,
    'https://www.youtube.com/watch?v=' + YOUTUBE_ID,
    'https://www.youtube.com/embed/' + YOUTUBE_ID,
    'https://youtu.be/' + YOUTUBE_ID,
)
INSTAGRAM_URLS = (
    ('https://www.instagram.com/reel/Chunk8-jurw/', 'Chunk8-jurw'),
    ('https://www.instagram.com/reels/Cop84x6u7CP/', 'Cop84x6u7CP'),
    ('https://www.instagram.com/marvelskies.fc/reel/CWqAgUZgCku/', 'CWqAgUZgCku'),
)


# What a real watch page of such a video carries, reduced to what is read: its
# own answer, with formats that have no address, and YouTube's own notice.
KIDS_PAGE = ('<script>var ytInitialPlayerResponse = {"playabilityStatus": {"status": "OK"}, "streamingData": {"adaptiveFormats": [{"itag": 399}]}, '
             '"videoDetails": {"videoId": "' + YOUTUBE_ID + '"}};</script>'
             '{"simpleText":"This action is turned off for content made for kids"}')


class ShortFormsTests(unittest.TestCase):
    def setUp(self):
        state = patch.dict(transport.STATE, {'platform': None, 'mode': 'analyze', 'bytes': 0, 'requests': 0, 'byte_limit': None}, clear=True)
        state.start()
        self.addCleanup(state.stop)

    def test_short_watch_embed_and_share_links_select_same_youtube_id(self):
        for url in YOUTUBE_URLS:
            with self.subTest(url=url):
                self.assertTrue(transport._YouTube.suitable(url))
                self.assertEqual(transport._YouTube._match_id(url), YOUTUBE_ID)

    def test_instagram_reel_variants_keep_pinned_extractor_and_post_id(self):
        for url, identity in INSTAGRAM_URLS:
            with self.subTest(url=url):
                self.assertTrue(transport._Instagram.suitable(url))
                self.assertEqual(transport._Instagram._match_id(url), identity)

    def test_channel_and_playlist_routes_do_not_select_single_video_extractor(self):
        for url in (
            'https://www.youtube.com/playlist?list=PL-example',
            'https://www.youtube.com/@publicchannel/shorts',
            'https://www.youtube.com/shorts/',
        ):
            with self.subTest(url=url):
                self.assertFalse(transport._YouTube.suitable(url))

    def test_adapter_dispatches_short_forms_without_rewriting_or_losing_portrait_formats(self):
        for extractor, url, identity in (
            (transport._YouTube, YOUTUBE_URLS[0], YOUTUBE_ID),
            (transport._Instagram, INSTAGRAM_URLS[0][0], INSTAGRAM_URLS[0][1]),
            (transport._Instagram, INSTAGRAM_URLS[1][0], INSTAGRAM_URLS[1][1]),
        ):
            record = {'id': identity, 'title': 'Public portrait fixture', 'duration': 15,
                      'formats': [{'format_id': 'portrait', 'url': 'https://rr1.googlevideo.com/media' if extractor is transport._YouTube else 'https://scontent.cdninstagram.com/media.mp4',
                                   'protocol': 'https', 'width': 1080, 'height': 1920,
                                   'vcodec': 'avc1.640028', 'acodec': 'mp4a.40.2'}]}
            with self.subTest(url=url), tempfile.TemporaryDirectory() as folder, contextlib.chdir(folder), \
                    YoutubeDL({'quiet': True, 'no_warnings': True, 'js_runtimes': {}}, auto_init=False) as downloader, \
                    patch.object(extractor, 'extract', return_value=copy.deepcopy(record)) as native, \
                    patch.object(downloader, 'urlopen', side_effect=AssertionError('offline test attempted network')):
                result = transport.DwnlIE(downloader)._extract_owned(url)
                native.assert_called_once_with(url)
                metadata = json.loads(pathlib.Path('metadata.json').read_text(encoding='utf-8'))
                self.assertEqual(result['id'], identity)
                fmt = metadata['entries'][0]['formats'][0]
                self.assertEqual((fmt['width'], fmt['height']), (1080, 1920))
                self.assertEqual(fmt['vcodec'], 'avc1.640028')
                self.assertEqual(fmt['acodec'], 'mp4a.40.2')

    def test_short_form_access_refusal_does_not_try_alternative_route_or_client(self):
        response = {'playabilityStatus': {'status': 'LOGIN_REQUIRED', 'reason': 'Sign in to confirm your age'}}
        with patch.object(transport.YoutubeIE, '_extract_player_response', return_value=response) as upstream:
            with self.assertRaisesRegex(Exception, 'DWNL_ACCESS_RESTRICTED'):
                transport._YouTube(None)._extract_player_response('web')
            upstream.assert_called_once_with('web')

    def players(self, webpage, answers):
        """Runs the pinned upstream client loop with canned player responses."""
        asked = []

        def answer(extractor, client, *args, **kwargs):
            asked.append(client)
            if isinstance(answers[client], Exception):
                raise answers[client]
            return copy.deepcopy(answers[client])
        with YoutubeDL({'quiet': True, 'no_warnings': True, 'js_runtimes': {}}, auto_init=False) as downloader, \
                patch.object(downloader, 'urlopen', side_effect=AssertionError('offline test attempted network')), \
                patch.object(transport.YoutubeIE, '_extract_player_response', answer), \
                patch.object(transport.YoutubeIE, '_download_ytcfg', return_value={}) as config, \
                patch.object(transport.YoutubeIE, '_extract_player_url', return_value=None), \
                patch.object(transport.YoutubeIE, '_download_player_url', return_value=None):
            extractor = transport._YouTube(downloader)
            # A usable JS runtime is what makes upstream queue its embedded client.
            extractor._jsc_director = unittest.mock.Mock(providers={'fixture': unittest.mock.Mock(is_available=lambda: True)})
            responses, _ = extractor._extract_player_responses(['visionos', 'web'], YOUTUBE_ID, webpage, 'web', {}, False)
        self.assertFalse({'web_embedded', 'tv_downgraded'} & {call.args[0] for call in config.call_args_list})
        return asked, responses

    def test_made_for_kids_video_uses_the_one_extra_public_client(self):
        response = lambda status, **data: {'playabilityStatus': {'status': status}, 'videoDetails': {'videoId': YOUTUBE_ID}, 'streamingData': data}
        answers = {'visionos': response('UNPLAYABLE'), 'ios_producer': response('OK', adaptiveFormats=[{'itag': 137}])}
        asked, responses = self.players(KIDS_PAGE, answers)
        self.assertEqual(asked, ['visionos', 'ios_producer'], 'embedded and TV fallbacks are skipped, not requested')
        self.assertEqual([f['itag'] for r in responses for f in (r['streamingData'] or {}).get('adaptiveFormats', [])], [399, 137])

    def test_other_videos_never_reach_the_extra_client(self):
        response = lambda status, **data: {'playabilityStatus': {'status': status}, 'videoDetails': {'videoId': YOUTUBE_ID}, 'streamingData': data}
        usable = response('OK', adaptiveFormats=[{'itag': 137}])
        for webpage, visionos in ((KIDS_PAGE, usable), ('ordinary', response('UNPLAYABLE')), ('ordinary', usable)):
            with self.subTest(webpage=webpage, status=visionos['playabilityStatus']):
                asked, _ = self.players(webpage, {'visionos': visionos, 'web': response('OK')})
                self.assertNotIn('ios_producer', asked)

    def test_words_on_the_page_do_not_turn_a_refused_video_into_one_for_kids(self):
        response = lambda status, **data: {'playabilityStatus': {'status': status}, 'videoDetails': {'videoId': YOUTUBE_ID}, 'streamingData': data}
        blocked = KIDS_PAGE.replace('"OK"', '"UNPLAYABLE"')
        for webpage in ('This video is NOT made for kids', 'title: slime made for kids', blocked):
            with self.subTest(webpage=webpage), self.assertRaisesRegex(Exception, 'DWNL_ACCESS_RESTRICTED'):
                self.players(webpage, {'visionos': response('UNPLAYABLE'), 'web': response('OK')})

    def test_a_video_for_kids_needs_a_real_refusal_first(self):
        asked, _ = self.players(KIDS_PAGE, {'visionos': ExtractorError('timed out')})
        self.assertEqual(asked, ['visionos'])


if __name__ == '__main__':
    unittest.main()

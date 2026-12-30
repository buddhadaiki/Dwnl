"""The visitor route of X: what is sent, where, and how posts are read. Offline."""
import unittest

from support import Site, adapter, metadata, transport, wire
from unittest.mock import MagicMock
from yt_dlp.networking.common import Request

POST = 'https://x.com/fixture/status/1349794411333394432'
ACTIVATE = 'POST api.x.com/1.1/guest/activate.json'
GRAPHQL = 'GET x.com/i/api/graphql/' + transport.TwitterIE._GRAPHQL_ENDPOINT
PUBLIC = 'Bearer ' + transport.TwitterIE._AUTH
GUEST = '1349794411333394432'


def media(kind, number, **extra):
    record = {'type': kind, 'id_str': f'90000000000000000{number}',
              'media_url_https': f'https://pbs.twimg.com/media/fixture{number}.jpg',
              'original_info': {'width': 1200, 'height': 900}, 'sizes': {'small': {'w': 680, 'h': 510}}}
    if kind != 'photo':
        record['video_info'] = {'duration_millis': 12000, 'variants': [
            {'bitrate': 832000, 'content_type': 'video/mp4', 'url': f'https://video.twimg.com/media{number}/640x360/clip.mp4'}]}
    if kind == 'animated_gif':
        record['video_info'] = {'variants': [
            {'bitrate': 0, 'content_type': 'video/mp4', 'url': f'https://video.twimg.com/tweet_video/clip{number}.mp4'}]}
    return {**record, **extra}


def tweet(*entries, text='Public fixture https://t.co/abcdef', card=None, **legacy):
    result = {'__typename': 'Tweet', 'legacy': {'full_text': text, **legacy},
              'core': {'user_results': {'result': {'legacy': {'name': 'Fixture', 'screen_name': 'fixture'}}}}}
    if entries:
        result['legacy']['extended_entities'] = {'media': list(entries)}
    if card:
        result['card'] = {'legacy': {'name': card[0], 'url': 'https://t.co/card', 'binding_values': [
            {'key': key, 'value': {'type': 'STRING', 'string_value': value}} for key, value in card[1].items()]}}
    return result


def site(result=None, **routes):
    answers = {ACTIVATE: lambda: wire({'guest_token': GUEST}),
               GRAPHQL: lambda: wire({'data': {'tweetResult': {'result': result} if result else {}}})}
    for number in range(1, 5):
        answers[f'GET pbs.twimg.com/media/fixture{number}.jpg'] = lambda: wire(b'preview')
    return Site({**answers, **routes})


class VisitorRouteTests(unittest.TestCase):
    def read(self, result, url=POST):
        offline = site(result)
        with adapter(offline) as (extract, folder):
            extract(url)
            return offline, metadata(folder)

    def test_public_code_goes_only_to_the_two_visitor_addresses(self):
        offline, _ = self.read(tweet(media('video', 1), media('photo', 2)))
        self.assertEqual([headers.get('authorization') for headers in offline.headers(ACTIVATE)], [PUBLIC])
        self.assertNotIn('x-guest-token', offline.headers(ACTIVATE)[0])
        self.assertEqual([(headers.get('authorization'), headers.get('x-guest-token')) for headers in offline.headers(GRAPHQL)],
                         [(PUBLIC, GUEST)])
        for key, _, headers in offline.sent:
            self.assertFalse({'cookie', 'x-csrf-token', 'x-twitter-auth-type'} & set(headers), key)
            if key not in (ACTIVATE, GRAPHQL):
                self.assertFalse({'authorization', 'x-guest-token'} & set(headers), key)

    def send(self, url, method='GET', headers=None, routes=None, platform='x'):
        offline = Site(routes or {})
        with adapter(offline):
            transport.STATE.update(platform=platform)
            handler = transport.DwnlRH(logger=MagicMock())
            handler.send(Request(url, method=method, headers=headers or {'Authorization': PUBLIC, 'X-Guest-Token': GUEST})).close()
        return offline

    def test_public_code_is_dropped_for_any_other_value_method_host_or_path(self):
        ok = lambda: wire({})
        graphql = 'https://' + GRAPHQL.split(' ')[1]
        activate = 'https://' + ACTIVATE.split(' ')[1]
        for url, method, headers, platform in (
            (graphql, 'GET', {'Authorization': 'Bearer personal'}, 'x'),
            (graphql, 'GET', {'Authorization': 'Bearer ' + transport.TwitterIE._LEGACY_AUTH}, 'x'),
            (graphql, 'POST', None, 'x'),
            (graphql + '/more', 'GET', None, 'x'),
            (activate, 'GET', None, 'x'),
            (activate + '?next=1', 'POST', None, 'x'),
            (graphql.replace('x.com', 'www.x.com'), 'GET', None, 'x'),
            ('https://x.com/i/api/graphql/other/TweetResultByRestId', 'GET', None, 'x'),
            ('https://pbs.twimg.com/media/fixture1.jpg', 'GET', None, 'x'),
            ('https://www.youtube.com/watch', 'GET', None, 'youtube'),
        ):
            host_path = url.removeprefix('https://').split('?')[0]
            with self.subTest(url=url, method=method, headers=headers):
                offline = self.send(url, method, headers, {f'{method} {host_path}': ok}, platform)
                self.assertFalse({'authorization', 'x-guest-token'} & set(offline.sent[0][2]))

    def test_guest_token_must_be_a_plain_number(self):
        url = 'https://' + GRAPHQL.split(' ')[1]
        offline = self.send(url, headers={'Authorization': PUBLIC, 'X-Guest-Token': '1; other=2'}, routes={GRAPHQL: lambda: wire({})})
        self.assertFalse({'authorization', 'x-guest-token'} & set(offline.sent[0][2]))

    def test_redirect_never_carries_the_public_code_or_the_guest_token(self):
        away = lambda: wire(b'', '302 Found', 'Location: https://twitter.com/elsewhere\r\n')
        offline = self.send('https://' + GRAPHQL.split(' ')[1], routes={GRAPHQL: away, 'GET twitter.com/elsewhere': lambda: wire({})})
        self.assertIn('authorization', offline.sent[0][2])
        self.assertFalse({'authorization', 'x-guest-token'} & set(offline.sent[1][2]))

    def test_refusal_is_final_and_never_falls_back_to_syndication(self):
        for status in ('401 Unauthorized', '403 Forbidden', '429 Too Many Requests'):
            for refused in (ACTIVATE, GRAPHQL):
                with self.subTest(status=status, refused=refused):
                    offline = site(tweet(media('video', 1)), **{refused: lambda: wire({}, status)})
                    with adapter(offline) as (extract, _), self.assertRaisesRegex(Exception, 'DWNL_ACCESS_RESTRICTED'):
                        extract(POST)
                    self.assertFalse([key for key, _, _ in offline.sent if 'syndication' in key])
                    self.assertEqual(len(offline.headers(refused)), 1)

    def test_syndication_is_closed_even_when_called_directly(self):
        with self.assertRaisesRegex(Exception, 'DWNL_ACCESS_RESTRICTED'):
            transport._Twitter(None)._call_syndication_api('1')


class PostTests(unittest.TestCase):
    read = VisitorRouteTests.read

    def test_photos_and_videos_keep_the_order_of_the_post(self):
        offline, result = self.read(tweet(media('photo', 1), media('video', 2), media('photo', 3, media_url_https='https://pbs.twimg.com/media/fixture3.png'),
                                          text='Three items https://t.co/abcdef'))
        self.assertEqual([entry['id'][-1] for entry in result['entries']], ['1', '2', '3'])
        self.assertEqual([entry['formats'][0]['format_id'] == 'photo' for entry in result['entries']], [True, False, True])
        self.assertEqual([result['entries'][index]['formats'][0]['ext'] for index in (0, 2)], ['jpg', 'png'])
        first = result['entries'][0]
        self.assertEqual(first['title'], 'Fixture - Three items #1')
        self.assertIsNone(first['duration'])
        self.assertEqual({key: first['formats'][0][key] for key in ('format_id', 'vcodec', 'acodec', 'width', 'height', 'protocol')},
                         {'format_id': 'photo', 'vcodec': 'mjpeg', 'acodec': 'none', 'width': 1200, 'height': 900, 'protocol': 'https'})
        self.assertEqual(result['entries'][2]['formats'][0]['vcodec'], 'png')
        self.assertEqual(result['omitted'], 0)

    def test_photo_is_downloaded_in_its_original_size(self):
        offline = site(tweet(media('photo', 1)))
        with adapter(offline) as (extract, _):
            self.assertEqual(extract(POST)['formats'][0]['url'], 'https://pbs.twimg.com/media/fixture1.jpg?name=orig')

    def test_photo_and_video_links_mean_the_whole_post(self):
        for link in ('/photo/2', '/video/1', '/photo/9', '?s=20'):
            with self.subTest(link=link):
                _, result = self.read(tweet(media('video', 1), media('photo', 2)), POST + link)
                self.assertEqual(len(result['entries']), 2)

    def test_animated_image_offers_the_clip_and_a_gif_from_the_same_file(self):
        offline = site(tweet(media('animated_gif', 1)))
        with adapter(offline) as (extract, folder):
            formats = extract(POST)['formats']
            self.assertEqual([(f['ext'], f['acodec']) for f in formats], [('mp4', 'none'), ('gif', 'none')])
            self.assertEqual(formats[1]['format_id'], 'gif')
            self.assertEqual(formats[0]['url'], formats[1]['url'])
            self.assertEqual(formats[1]['vcodec'], 'unknown')
            # The post states the size the author sent, not the size of the clip.
            self.assertEqual([(f.get('width'), f.get('height')) for f in formats], [(None, None)] * 2)

    def test_link_cards_neither_break_the_post_nor_lead_elsewhere(self):
        for name in ('summary', 'summary_large_image', 'player', 'poll2choice_text_only', 'audiospace', '3691233323:audiospace'):
            values = {'card_url': 'https://example.com/a', 'player_url': 'https://example.com/b', 'id': 'space'}
            with self.subTest(card=name):
                _, result = self.read(tweet(media('video', 1), card=(name, values)))
                self.assertEqual([entry['id'][-1] for entry in result['entries']], ['1'])
                self.assertEqual(result['omitted'], 0)
                offline = site(tweet(card=(name, values), entities={'urls': [{'expanded_url': 'https://www.youtube.com/watch?v=abcdefghijk'}]}))
                with adapter(offline) as (extract, _), self.assertRaisesRegex(Exception, 'DWNL_NO_MEDIA'):
                    extract(POST)

    def test_image_card_never_opens_the_linked_post(self):
        for link in ('https://x.com/other/status/42', 'https://example.com/shop'):
            offline = site(tweet(card=('unified_card', {'unified_card': '{"type": "image_website", "media_entities": {}}'}),
                                 entities={'urls': [{'expanded_url': link}]}))
            with self.subTest(link=link), adapter(offline) as (extract, _), self.assertRaisesRegex(Exception, 'DWNL_NO_MEDIA'):
                extract(POST)
            self.assertEqual(len(offline.sent), 2)

    def quote(self, quoted, *own):
        return {**tweet(*own, is_quote_status=True), 'quoted_status_result': {'result': quoted}}

    def test_quoted_post_counts_only_when_the_post_has_nothing_of_its_own(self):
        for wrap in (lambda post: post, lambda post: {'__typename': 'TweetWithVisibilityResults', 'tweet': post}):
            quoted = wrap(tweet(media('photo', 3), media('video', 4)))
            with self.subTest(quoted=quoted['__typename']):
                _, result = self.read(self.quote(quoted, media('photo', 1)))
                self.assertEqual([entry['id'][-1] for entry in result['entries']], ['1'])
                _, result = self.read(self.quote(quoted))
                self.assertEqual([entry['id'][-1] for entry in result['entries']], ['3', '4'])

    def test_quoted_photo_without_words_is_named_after_who_made_it(self):
        quoted = tweet(media('photo', 3), text='')
        quoted['core']['user_results']['result']['legacy']['name'] = 'Bruno'
        for wrap in (lambda post: post, lambda post: {'__typename': 'TweetWithVisibilityResults', 'tweet': post}):
            for text, expected in (('https://t.co/quoted', 'Foto de Bruno'), ('', 'Foto de Bruno'), ('Olha isso https://t.co/quoted', 'Fixture - Olha isso')):
                with self.subTest(text=text, wrapped=wrap(quoted)['__typename']):
                    _, result = self.read({**tweet(text=text, is_quote_status=True), 'quoted_status_result': {'result': wrap(quoted)}})
                    self.assertEqual(result['entries'][0]['title'], expected)
            # A video card of its own is still the author's.
            card = ('unified_card', {'unified_card': '{"media_entities": {"1": {"type": "video", "id_str": "900000000000000002", "video_info": {"variants": [{"bitrate": 832000, "content_type": "video/mp4", "url": "https://video.twimg.com/media2/640x360/clip.mp4"}]}}}}'})
            _, result = self.read({**tweet(text='', card=card, is_quote_status=True), 'quoted_status_result': {'result': wrap(quoted)}})
            self.assertIn('Vídeo de Fixture', [entry['title'] for entry in result.get('entries') or [result]])
            # And so is a photo.
            _, result = self.read({**tweet(media('photo', 1), text='', is_quote_status=True), 'quoted_status_result': {'result': wrap(quoted)}})
            self.assertEqual(result['entries'][0]['title'], 'Foto de Fixture')

    def test_numbers_survive_long_names_and_follow_the_list(self):
        post = tweet(media('photo', 1, media_url_https=None), media('photo', 2), media('photo', 3), text='palavra ' * 40)
        post['core']['user_results']['result']['legacy']['name'] = 'N' * 50
        _, result = self.read(post)
        self.assertEqual([entry['title'][-3:] for entry in result['entries']], [' #1', ' #2'])
        self.assertTrue(all(len(entry['title']) <= 110 for entry in result['entries']))
        self.assertEqual(result['omitted'], 1)

    def test_titles_drop_link_tails_and_read_entities(self):
        for text, expected in (('https://t.co/a https://t.co/b', 'Foto de Fixture'), ('Part one - https://t.co/b', 'Fixture - Part one'), ('Tom &amp; Jerry &gt; all https://t.co/b', 'Fixture - Tom & Jerry > all')):
            with self.subTest(text=text):
                _, result = self.read(tweet(media('photo', 1), text=text))
                self.assertEqual(result['entries'][0]['title'], expected)

    def test_photo_address_in_query_form(self):
        offline = site(tweet(media('photo', 1, media_url_https='https://pbs.twimg.com/media/fixture1?format=jpg&name=small')),
                       **{'GET pbs.twimg.com/media/fixture1': lambda: wire(b'preview')})
        with adapter(offline) as (extract, _):
            self.assertEqual(extract(POST)['formats'][0]['url'], 'https://pbs.twimg.com/media/fixture1?format=jpg&name=orig')

    def test_post_without_media_or_removed_says_so(self):
        removed = {'__typename': 'TweetTombstone', 'tombstone': {'text': {'text': 'This Post was deleted by the Post author. Learn more'}}}
        for result in (tweet(), None, removed, {'__typename': 'TweetUnavailable', 'reason': 'Suspended'}):
            with self.subTest(result=result), adapter(site(result)) as (extract, _), self.assertRaisesRegex(Exception, 'DWNL_NO_MEDIA'):
                extract(POST)

    def test_restricted_post_is_reported_as_blocked(self):
        adult = {'__typename': 'TweetTombstone', 'tombstone': {'text': {'text': 'Age-restricted adult content. This content might not be appropriate'}}}
        for result in (adult, *({'__typename': 'TweetUnavailable', 'reason': reason} for reason in ('NsfwLoggedOut', 'Protected', 'Withheld'))):
            with self.subTest(result=result), adapter(site(result)) as (extract, _), self.assertRaisesRegex(Exception, 'DWNL_ACCESS_RESTRICTED'):
                extract(POST)

    def test_post_without_text_is_named_after_its_author(self):
        _, result = self.read(tweet(media('photo', 1), text='https://t.co/abcdef'))
        self.assertEqual(result['entries'][0]['title'], 'Foto de Fixture')
        _, result = self.read(tweet(media('photo', 1), media('photo', 2), text='https://t.co/abcdef'))
        self.assertEqual([entry['title'] for entry in result['entries']], ['Foto de Fixture #1', 'Foto de Fixture #2'])
        _, result = self.read(tweet(media('photo', 1), media('animated_gif', 2), text='https://t.co/abcdef'))
        self.assertEqual([entry['title'] for entry in result['entries']], ['Foto de Fixture', 'Vídeo de Fixture'])


if __name__ == '__main__':
    unittest.main()

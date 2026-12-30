"""Photo posts, slideshows, numbered titles and previews. Offline."""
import json
import threading
import time
import unittest
from unittest.mock import patch

from support import Site, adapter, metadata, transport, wire
from test_x import media, site as x_site, tweet, POST as X_POST

POST = '7123456789012345678'
SLIDES = 'https://www.tiktok.com/@fixture/photo/7123456789012345678'
SLIDES_PAGE = 'GET www.tiktok.com/@fixture/video/7123456789012345678'
INSTAGRAM = 'https://www.instagram.com/p/CvYrSgnsKjv/'


def key(n):
    return f'{n:032x}'


def page(item, status=0):
    data = {'__DEFAULT_SCOPE__': {'webapp.video-detail': {'statusCode': status, 'itemInfo': {'itemStruct': item}}}}
    return b'<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">' + json.dumps(data).encode() + b'</script></html>'


def slideshow(count=3, music='https://v16-ies-music.tiktokcdn.com/fixture-sound', **extra):
    return {'id': '7123456789012345678', 'desc': 'Slides of the fixture', 'author': {'uniqueId': 'fixture', 'nickname': 'Fixture'},
            'video': {'duration': 0, 'cover': 'https://p16-common-sign.tiktokcdn.com/cover.jpeg'},
            'music': {'title': 'Fixture sound', 'playUrl': music, 'duration': 60},
            'imagePost': {'title': '', 'images': [
                {'imageURL': {'urlList': [f'https://p16-common-sign.tiktokcdn.com/{key(n)}~tplv-photomode-image.jpeg?sig=a',
                                          f'https://p19-common-sign.tiktokcdn.com/{key(n)}~tplv-photomode-image.jpeg?sig=b']},
                 'imageWidth': 1290, 'imageHeight': 824} for n in range(1, count + 1)]}, **extra}


def slideshow_site(item, status=0, **routes):
    previews = {f'GET p16-common-sign.tiktokcdn.com/{key(n)}~tplv-photomode-image.jpeg': lambda n=n: wire(b'slide%d' % n) for n in range(1, 40)}
    return Site({SLIDES_PAGE: lambda: wire(page(item, status)), **previews, **routes})


def instagram_photo(number, **extra):
    return {'pk': str(3160000000000000000 + number), 'media_type': 1, 'original_width': 1440, 'original_height': 1800, 'image_versions2': {'candidates': [
        {'url': f'https://scontent.cdninstagram.com/photo{number}_n.heic?stp=dst-jpg_e35&size=full'},
        {'url': f'https://scontent.cdninstagram.com/photo{number}_n.jpg?stp=dst-jpg_e35_p640&size=640', 'width': 640, 'height': 800},
        {'url': f'https://scontent.cdninstagram.com/photo{number}_n.jpg?stp=dst-jpg_e35_p240&size=240', 'width': 240, 'height': 300},
        {'url': f'https://scontent.cdninstagram.com/photo{number}_n.jpg?stp=dst-jpg_e35_p80&size=80', 'width': 80, 'height': 100}]}, **extra}


def instagram_video(number):
    return {**instagram_photo(number), 'media_type': 2, 'has_audio': True, 'video_duration': 8.5,
            'video_versions': [{'url': f'https://scontent.cdninstagram.com/video{number}.mp4', 'type': 101, 'width': 720, 'height': 1280}]}


class PhotoPostTests(unittest.TestCase):
    def slides(self, item, url=SLIDES, **options):
        offline = slideshow_site(item, **options)
        with adapter(offline) as (extract, folder):
            extract(url)
            return offline, metadata(folder), {path.name: path.read_bytes() for path in folder.glob('thumbs/*')}

    def instagram(self, post):
        previews = {f'GET scontent.cdninstagram.com/photo{n}_n.jpg': lambda n=n: wire(b'photo%d' % n) for n in range(1, 30)}
        offline = Site(previews)
        native = lambda extractor, url: extractor._extract_product({'user': {'username': 'fixture'}, 'pk': '3160000000000000000', **post}, video_id='CvYrSgnsKjv', get_comments=False)
        with adapter(offline) as (extract, folder), patch.object(transport._Instagram, 'extract', native):
            info = extract(INSTAGRAM)
            return offline, info, metadata(folder), {path.name: path.read_bytes() for path in folder.glob('thumbs/*')}

    def test_slideshow_link_gives_one_item_per_photo_and_the_sound(self):
        for url in (SLIDES, SLIDES.replace('/photo/', '/video/')):
            with self.subTest(url=url):
                offline, result, _ = self.slides(slideshow(3), url)
                self.assertEqual(offline.sent[0][0], SLIDES_PAGE)
                self.assertEqual([entry['id'] for entry in result['entries']],
                                 [f'{POST}-{key(n)}' for n in (1, 2, 3)] + [f'{POST}-sound'])
                self.assertEqual([entry['title'] for entry in result['entries']],
                                 ['Slides of the fixture #1', 'Slides of the fixture #2', 'Slides of the fixture #3', 'Slides of the fixture (som)'])
                photo, sound = result['entries'][0]['formats'], result['entries'][-1]['formats']
                self.assertEqual({key: photo[0][key] for key in ('format_id', 'ext', 'vcodec', 'acodec', 'width', 'height')},
                                 {'format_id': 'photo', 'ext': 'jpg', 'vcodec': 'mjpeg', 'acodec': 'none', 'width': 1290, 'height': 824})
                self.assertEqual([(f['vcodec'], f['acodec']) for f in sound], [('none', 'unknown')])
                self.assertTrue(all(entry['duration'] is None for entry in result['entries']))
                self.assertEqual(result['omitted'], 0)

    def test_slideshow_without_music_or_with_unreadable_slides(self):
        item = slideshow(3, music='')
        item['imagePost']['images'][1]['imageURL'] = {'urlList': []}
        _, result, thumbs = self.slides(item)
        self.assertEqual([entry['id'] for entry in result['entries']], [f'{POST}-{key(1)}', f'{POST}-{key(3)}'])
        self.assertEqual([entry['title'][-2:] for entry in result['entries']], ['#1', '#2'], 'numbers follow the list the person sees')
        self.assertEqual(result['omitted'], 1)
        self.assertEqual(thumbs, {'0': b'slide1', '1': b'slide3'})

    def test_blocked_slideshow_is_reported_as_blocked(self):
        for status in (10204, 10216, 10222, 10231):
            with self.subTest(status=status), adapter(slideshow_site({}, status)) as (extract, _), self.assertRaisesRegex(Exception, 'DWNL_ACCESS_RESTRICTED'):
                extract(SLIDES)

    def test_ordinary_clip_keeps_ignoring_the_library_track(self):
        for post in (None, {}, {'images': []}):
            clip = {**slideshow(), 'imagePost': post, 'video': {'duration': 6, 'width': 576, 'height': 1024, 'playAddr': 'https://v16.tiktokcdn.com/clip.mp4'}}
            with self.subTest(post=post):
                offline, result, thumbs = self.slides(clip, SLIDES.replace('/photo/', '/video/'))
                self.assertEqual([[f['format_id'] for f in entry['formats']] for entry in result['entries']], [['play']])
                self.assertEqual(result['entries'][0]['duration'], 6)
                self.assertEqual((thumbs, len(offline.sent)), ({}, 1), 'a single video asks for no preview')

    def test_slide_uses_an_address_the_transport_allows_and_a_file_it_can_save(self):
        photo = lambda host, ext: f'https://{host}/tos-photomode/abcdefabcdefabcdefabcdefabcdef01~tplv-photomode-image.{ext}?sig=a'
        for urls, chosen in (
            ([photo('p16.tiktokcdn-eu.com', 'jpeg')], 'p16.tiktokcdn-eu.com'),
            ([photo('p16.elsewhere.test', 'jpeg'), photo('p19-common-sign.tiktokcdn.com', 'jpeg')], 'p19-common-sign.tiktokcdn.com'),
            ([photo('p16-common-sign.tiktokcdn.com', 'webp'), photo('p19-common-sign.tiktokcdn.com', 'jpeg')], 'p19-common-sign.tiktokcdn.com'),
            ([photo('p16-common-sign.tiktokcdn.com', 'webp')], None), ([photo('p16.elsewhere.test', 'jpeg')], None),
        ):
            item = slideshow(2, music='')
            item['imagePost']['images'][1]['imageURL'] = {'urlList': urls}
            with self.subTest(urls=urls), adapter(slideshow_site(item)) as (extract, folder):
                info = extract(SLIDES)
                self.assertEqual(metadata(folder)['omitted'], 0 if chosen else 1)
                self.assertEqual([entry['formats'][0]['url'].split('/')[2] for entry in info['entries'][1:]], [chosen] if chosen else [])

    def test_slide_is_recognized_by_its_picture_not_its_place(self):
        before = slideshow(3, music='')
        after = slideshow(3, music='')
        del after['imagePost']['images'][0]
        with adapter(slideshow_site(after), 'download', f'{POST}-{key(2)}') as (extract, folder):
            _, listed, _ = self.slides(before)
            self.assertIn(f'{POST}-{key(2)}', [entry['id'] for entry in listed['entries']])
        with adapter(slideshow_site(after), 'download', f'{POST}-{key(2)}') as (extract, folder):
            (folder / 'selection.json').write_text(json.dumps({'id': f'{POST}-{key(2)}', 'budget_bytes': 1024, 'format': {
                'format_id': 'photo', 'vcodec': 'mjpeg', 'acodec': 'none', 'width': 1290, 'height': 824}}))
            self.assertIn(f'/{key(2)}~', extract(SLIDES)['formats'][0]['url'])

    def test_same_picture_twice_gives_two_items(self):
        item = slideshow(2, music='')
        item['imagePost']['images'][1] = dict(item['imagePost']['images'][0])
        _, result, _ = self.slides(item)
        self.assertEqual(len({entry['id'] for entry in result['entries']}), 2)

    def test_blank_texts_still_give_a_name(self):
        for desc, title, expected in (('   \n ', '', 'Foto de fixture'), ('A trip', '  ', 'A trip')):
            item = slideshow(2, desc=desc)
            item['imagePost']['title'] = title
            with self.subTest(desc=desc):
                _, result, _ = self.slides(item)
                self.assertEqual([entry['title'] for entry in result['entries']], [expected + ' #1', expected + ' #2', expected + ' (som)'])

    def test_clip_without_a_caption_is_named_after_its_author(self):
        for desc, expected in (('  \n', 'Vídeo de fixture'), ('A trip', 'A trip')):
            clip = {**slideshow(desc=desc), 'imagePost': None, 'video': {'duration': 6, 'width': 576, 'height': 1024, 'playAddr': 'https://v16.tiktokcdn.com/clip.mp4'}}
            with self.subTest(desc=desc):
                _, result, _ = self.slides(clip, SLIDES.replace('/photo/', '/video/'))
                self.assertEqual([entry['title'] for entry in result['entries']], [expected])

    def test_mixed_carousel_keeps_photos_and_video_in_order(self):
        _, info, result, thumbs = self.instagram({'carousel_media': [instagram_photo(1), instagram_video(2), instagram_photo(3)]})
        self.assertEqual([entry['formats'][0]['format_id'] == 'photo' for entry in result['entries']], [True, False, True])
        self.assertEqual([entry['title'] for entry in result['entries']], ['Foto de fixture #1', 'Vídeo de fixture', 'Foto de fixture #3'])
        self.assertEqual({key: result['entries'][0]['formats'][0][key] for key in ('width', 'height', 'vcodec', 'acodec')},
                         {'width': 1440, 'height': 1800, 'vcodec': 'mjpeg', 'acodec': 'none'})
        self.assertIn('size=full', info['entries'][0]['formats'][0]['url'])
        self.assertEqual(result['entries'][1]['duration'], 8.5)
        self.assertEqual(thumbs, {'0': b'photo1', '1': b'photo2', '2': b'photo3'})

    def test_carousel_preview_is_the_smallest_useful_size(self):
        offline, *_ = self.instagram({'carousel_media': [instagram_photo(1), instagram_photo(2)]})
        self.assertTrue(all('size=240' in target for _, target, _ in offline.sent), offline.sent)

    def test_unknown_length_does_not_refuse_the_post(self):
        _, _, result, _ = self.instagram({'carousel_media': [instagram_photo(1), {**instagram_video(2), 'video_duration': 0.0}]})
        self.assertEqual([entry['duration'] for entry in result['entries']], [None, None])

    def test_empty_instagram_answer_is_reported_as_blocked(self):
        empty = transport.ExtractorError('Instagram sent an empty media response. Check if this post is accessible', expected=True)
        with adapter(Site({})) as (extract, _), patch.object(transport.InstagramIE, '_real_extract', side_effect=empty), \
                patch.object(transport.InstagramIE, '_real_initialize'), \
                self.assertRaisesRegex(Exception, 'DWNL_ACCESS_RESTRICTED'):
            extract(INSTAGRAM)

    def test_single_instagram_photo(self):
        _, info, result, thumbs = self.instagram(instagram_photo(1))
        self.assertEqual([(entry['title'], entry['formats'][0]['ext']) for entry in result['entries']], [('Foto de fixture', 'jpg')])
        self.assertEqual(thumbs, {'0': b'photo1'})
        self.assertEqual(info['id'], result['entries'][0]['id'])

    def test_unreadable_item_is_left_out_counted_and_not_returned(self):
        broken = {**instagram_photo(2), 'image_versions2': {}}
        _, info, result, _ = self.instagram({'carousel_media': [instagram_photo(1), broken, instagram_photo(3)]})
        self.assertEqual(result['omitted'], 1)
        # yt-dlp fails the whole run for an entry without formats.
        self.assertEqual([entry['id'] for entry in info['entries']], [entry['id'] for entry in result['entries']])
        self.assertEqual(len(result['entries']), 2)

    def test_post_with_nothing_readable_has_no_media(self):
        with self.assertRaisesRegex(Exception, 'DWNL_NO_MEDIA'):
            self.instagram({'carousel_media': [{**instagram_photo(1), 'image_versions2': {}}]})

    def test_long_repeated_title_keeps_its_number(self):
        items = [{'title': 'a' * 300}, {'title': 'a' * 300}, {'title': 'other'}, {'title': None}]
        transport._number_titles(items)
        self.assertEqual([item['title'] for item in items], ['a' * 100 + ' #1', 'a' * 100 + ' #2', 'other', None])

    def test_photo_selection_is_checked_like_a_video(self):
        item = {'id': 'p', 'formats': [{'format_id': 'photo', 'vcodec': 'mjpeg', 'acodec': 'none', 'width': 1290, 'height': 824}]}
        guard = {'id': 'p', 'format': dict(item['formats'][0]), 'budget_bytes': 1024}
        self.assertEqual(transport.validate_selection(item, guard)['format_id'], 'photo')
        guard['format']['width'] = 640
        with self.assertRaisesRegex(Exception, 'DWNL_INVALID_SELECTION'):
            transport.validate_selection(item, guard)

    def test_downloading_one_slide_asks_for_no_preview(self):
        offline = slideshow_site(slideshow(3))
        with adapter(offline, 'download', f'{POST}-{key(2)}') as (extract, folder):
            (folder / 'selection.json').write_text(json.dumps({'id': f'{POST}-{key(2)}', 'budget_bytes': 1024, 'format': {
                'format_id': 'photo', 'vcodec': 'mjpeg', 'acodec': 'none', 'width': 1290, 'height': 824}}))
            self.assertIn(f'/{key(2)}~', extract(SLIDES)['formats'][0]['url'])
            self.assertEqual([key for key, _, _ in offline.sent], [SLIDES_PAGE])
            self.assertFalse((folder / 'thumbs').exists())


class PreviewTests(unittest.TestCase):
    def test_x_previews_use_the_small_size(self):
        offline = x_site(tweet(media('photo', 1), media('video', 2)))
        with adapter(offline) as (extract, folder):
            extract(X_POST)
            self.assertEqual(sorted(path.name for path in folder.glob('thumbs/*')), ['0', '1'])
        self.assertEqual({target for key, target, _ in offline.sent if 'pbs.' in key}, {'/media/fixture1.jpg?name=small', '/media/fixture2.jpg?name=small'})

    def test_missing_or_oversized_preview_only_loses_that_preview(self):
        item = slideshow(3, music='')
        offline = slideshow_site(item, **{
            'GET p16-common-sign.tiktokcdn.com/' + key(1) + '~tplv-photomode-image.jpeg': lambda: wire(b'', '404 Not Found'),
            'GET p16-common-sign.tiktokcdn.com/' + key(2) + '~tplv-photomode-image.jpeg': lambda: wire(b'x' * (2 * 1024 * 1024 + 1))})
        with adapter(offline) as (extract, folder):
            extract(SLIDES)
            self.assertEqual(len(metadata(folder)['entries']), 3)
            self.assertEqual([path.name for path in folder.glob('thumbs/*')], ['2'])

    def test_refusal_ends_the_previews_and_keeps_the_items(self):
        for status in ('401 Unauthorized', '403 Forbidden', '429 Too Many Requests'):
            refusal = lambda: wire(b'', status)
            offline = slideshow_site(slideshow(20, music=''), **{
                f'GET p16-common-sign.tiktokcdn.com/{key(n)}~tplv-photomode-image.jpeg': refusal for n in range(1, 21)})
            with self.subTest(status=status), patch.object(transport, 'PREVIEW_THREADS', 1), adapter(offline) as (extract, folder):
                extract(SLIDES)
                self.assertEqual(len(metadata(folder)['entries']), 20)
                self.assertEqual(len([key for key, _, _ in offline.sent if 'tiktokcdn' in key]), 1)

    def test_local_failure_of_previews_does_not_fail_the_search(self):
        for name, target, error in (('disk', 'os.mkdir', OSError(28, 'No space left on device')),
                                    ('thread', 'threading.Thread.start', RuntimeError("can't start new thread"))):
            with self.subTest(name), adapter(slideshow_site(slideshow(3))) as (extract, folder), patch(target, side_effect=error):
                self.assertEqual(len(extract(SLIDES)['entries']), 4)

    def test_stuck_preview_does_not_hold_the_search(self):
        release = threading.Event()
        self.addCleanup(release.set)
        stuck = lambda: (release.wait(10), wire(b'late'))[1]
        offline = slideshow_site(slideshow(3, music=''), **{'GET p16-common-sign.tiktokcdn.com/' + key(1) + '~tplv-photomode-image.jpeg': stuck})
        with patch.object(transport, 'PREVIEW_SECONDS', .5), adapter(offline) as (extract, folder):
            started = time.monotonic()
            extract(SLIDES)
            self.assertLess(time.monotonic() - started, 5)
            self.assertEqual(sorted(path.name for path in folder.glob('thumbs/*')), ['1', '2'])
            release.set()


if __name__ == '__main__':
    unittest.main()

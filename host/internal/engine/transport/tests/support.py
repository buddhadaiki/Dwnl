"""An offline site for whole-adapter tests: routes in, sent requests out."""
import contextlib
import http.client
import io
import json
import pathlib
import tempfile
import threading
from unittest.mock import MagicMock, patch
from yt_dlp import YoutubeDL

# Reuse the adapter instance that owns the global request-handler registry.
from test_transport import transport


def wire(body=b'', status='200 OK', headers=''):
    if not isinstance(body, bytes):
        body = json.dumps(body).encode()

    class Socket:
        def makefile(self, *args, **kwargs):
            return io.BytesIO(f'HTTP/1.1 {status}\r\nContent-Length: {len(body)}\r\n{headers}\r\n'.encode() + body)
    response = http.client.HTTPResponse(Socket())
    response.begin()
    return response


class Site:
    """`routes` maps 'METHOD host/path' to a callable that builds the answer."""

    def __init__(self, routes):
        self.routes, self.sent, self.lock = routes, [], threading.Lock()

    def connect(self, host, port, timeout, secure):
        connection = MagicMock()

        def request(method, target, body=None, headers=None):
            key = f'{method} {host}{target.split("?")[0]}'
            with self.lock:
                self.sent.append((key, target, {name.lower(): value for name, value in headers.items()}))
            if key not in self.routes:
                raise AssertionError('unexpected request: ' + key)
            connection.getresponse.side_effect = self.routes[key]
        connection.request.side_effect = request
        return connection

    def headers(self, key):
        return [headers for sent, _, headers in self.sent if sent == key]


@contextlib.contextmanager
def adapter(site, mode='analyze', item=''):
    """Yields (extract, folder); every connection goes to `site`."""
    arguments = {'dwnl': {'mode': [mode], 'item': [item]}, 'twitter': {'api': ['graphql']}}
    state = {'platform': None, 'mode': 'analyze', 'bytes': 0, 'requests': 0, 'byte_limit': None}
    with tempfile.TemporaryDirectory() as folder, contextlib.chdir(folder), \
            patch.dict(transport.STATE, state, clear=True), \
            patch.object(transport, '_PinnedConnection', side_effect=site.connect), \
            contextlib.redirect_stderr(io.StringIO()), \
            YoutubeDL({'quiet': True, 'no_warnings': True, 'js_runtimes': {}, 'extractor_args': arguments}, auto_init=False) as downloader:
        yield transport.DwnlIE(downloader)._extract_owned, pathlib.Path(folder)


def metadata(folder):
    return json.loads((folder / 'metadata.json').read_text(encoding='utf-8'))

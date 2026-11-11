"""Online search, bounded media fetching, auth and no persistence."""
import io
import socket
import sys
from types import SimpleNamespace

import pytest
from PIL import Image

import meme_search as M

pytest_plugins = ['test_creation_attachments']


def image_bytes():
    stream = io.BytesIO()
    Image.new('RGB', (3, 2), 'red').save(stream, 'JPEG')
    return stream.getvalue()


def test_real_routes_search_without_mutating_records_or_creating_files(attachment_client, monkeypatch):
    client, notes, todos, directory, *_ = attachment_client
    before = notes.read_bytes(), todos.read_bytes()
    captured = []
    def search(q, kind, page, proxy):
        captured.append((q, kind, page))
        return [{'title': 'Кот', 'image': 'https://example.org/cat.gif', 'thumbnail': 'https://example.org/thumb.jpg',
                 'url': 'https://example.org/cats'}]
    monkeypatch.setattr(M, 'search_web', search)
    response = client.get('/api/memes/online/search?q=кот&kind=gif&page=2')
    assert response.status_code == 200 and response.headers['cache-control'] == 'no-store, private'
    item = response.json()['items'][0]
    assert captured == [('кот', 'gif', 2)] and item['kind'] == 'gif'
    assert M.verify(item['token'], 111)['url'] == 'https://example.org/cat.gif'
    assert before == (notes.read_bytes(), todos.read_bytes()) and not directory.exists()
    assert client.get('/api/memes/online/search', headers={'X-Telegram-Init-Data': 'invalid'}).status_code == 403


@pytest.mark.parametrize('query', ['kind=bad', 'page=0', 'page=11', 'q=' + 'x' * 161])
def test_search_inputs_are_bounded(attachment_client, query):
    client, *_ = attachment_client
    assert client.get('/api/memes/online/search?' + query).status_code == 422


def test_provider_failure_is_explicit_without_exposing_details(attachment_client, monkeypatch):
    client, *_ = attachment_client
    monkeypatch.setattr(M, 'search_web', lambda *args: (_ for _ in ()).throw(RuntimeError('proxy-secret')))
    response = client.get('/api/memes/online/search')
    assert response.status_code == 503 and response.json()['ok'] is False
    assert 'proxy-secret' not in response.text and response.headers['cache-control'].startswith('no-store')


@pytest.mark.parametrize('kind', ['image', 'gif', 'video'])
def test_search_uses_russian_region_pagination_and_correct_provider(kind, monkeypatch):
    monkeypatch.setattr(M, 'bing_video_search', lambda query, page: [])
    calls = []
    class Search:
        def __init__(self, **options):
            calls.append(options)
        def __enter__(self):
            return self
        def __exit__(self, *args):
            pass
        def images(self, query, **options):
            calls.append(('images', query, options))
            return []
        def videos(self, query, **options):
            calls.append(('videos', query, options))
            return []
    monkeypatch.setitem(sys.modules, 'ddgs', SimpleNamespace(DDGS=Search))
    assert M.search_web('кот', kind, 2, 'socks5://proxy:1080') == []
    options = calls[1][2]
    assert calls[1][0] == ('videos' if kind == 'video' else 'images')
    assert calls[1][1] == ('кот мем gif' if kind == 'gif' else 'кот мем') and options['region'] == 'ru-ru' and options['page'] == 2
    assert options['max_results'] == 24 and options['safesearch'] == 'off'
    if kind != 'video':
        assert options['type_image'] == ('gif' if kind == 'gif' else None)


def test_results_normalization_deduplicates_limits_and_rejects_unsafe_urls():
    valid = {'image': 'https://example.org/cat.png', 'thumbnail': 'https://example.org/thumb.png'}
    rows = [valid, valid, {'image': 'javascript:alert(1)'}, {'image': 'file:///etc/passwd'},
            {'image': 'https://user:secret@example.org/cat.png'}]
    rows += [{'image': f'https://example.org/{i}.jpg'} for i in range(50)]
    result = M.normalize(rows, 'image', 111)
    assert len(result) == 24 and len({x['url'] for x in result}) == 24
    assert all(M.verify(x['token'], 111)['purpose'] == 'image' for x in result)


def test_media_tokens_are_owner_bound_tamper_proof_and_expire(attachment_client, monkeypatch):
    client, *_ = attachment_client
    token = M.sign(111, 'https://example.org/a.png', 'image')
    monkeypatch.setattr(M, 'fetch_remote', lambda *args: (image_bytes(), 'image/jpeg', args[0]))
    assert client.get('/api/memes/online/media', params={'token': token}, headers={'X-Telegram-Init-Data': 'uid:333'}).status_code == 422
    assert client.get('/api/memes/online/media', params={'token': token + 'x'}).status_code == 422
    monkeypatch.setattr(M.time, 'time', lambda: 10**12)
    assert client.get('/api/memes/online/media', params={'token': token}).status_code == 422


def test_image_copy_converts_actual_bytes_to_png_and_download_keeps_original(attachment_client, monkeypatch):
    client, _, _, directory, *_ = attachment_client
    raw = image_bytes()
    monkeypatch.setattr(M, 'fetch_remote', lambda *args: (raw, 'image/jpeg', args[0]))
    token = M.sign(111, 'https://example.org/a.jpg', 'image')
    copied = client.get('/api/memes/online/media', params={'token': token, 'as_png': True})
    assert copied.status_code == 200 and copied.headers['content-type'] == 'image/png'
    assert Image.open(io.BytesIO(copied.content)).format == 'PNG'
    downloaded = client.get('/api/memes/online/media', params={'token': token, 'download': True})
    assert downloaded.content == raw and downloaded.headers['content-disposition'] == 'attachment; filename="meme.jpg"'
    assert downloaded.headers['cache-control'].startswith('no-store') and not directory.exists()


@pytest.mark.parametrize('mime', ['text/html', 'image/svg+xml', 'application/javascript', 'application/octet-stream'])
def test_media_does_not_serve_html_scripts_svg_or_unknown_files(attachment_client, monkeypatch, mime):
    client, *_ = attachment_client
    monkeypatch.setattr(M, 'fetch_remote', lambda *args: (b'content', mime, args[0]))
    token = M.sign(111, 'https://example.org/file', 'image')
    assert client.get('/api/memes/online/media', params={'token': token}).status_code == 422


def test_video_is_downloaded_as_file_and_open_graph_resolves_real_media(attachment_client, monkeypatch):
    client, *_ = attachment_client
    def fetch(url, limit):
        if url.endswith('/post'):
            return b'<meta property="og:video:secure_url" content="https://example.org/movie.mp4">', 'text/html', url
        return b'video bytes', 'video/mp4', url
    monkeypatch.setattr(M, 'fetch_remote', fetch)
    token = M.sign(111, 'https://example.org/post', 'page')
    assert client.get('/api/memes/online/media', params={'token': token}).status_code == 422
    resolved = client.get('/api/memes/online/resolve', params={'token': token}).json()
    assert resolved['ok'] and resolved['url'] == 'https://example.org/movie.mp4'
    response = client.get('/api/memes/online/media', params={'token': resolved['token'], 'download': True})
    assert response.content == b'video bytes' and response.headers['content-type'] == 'video/mp4'
    assert 'meme.mp4' in response.headers['content-disposition']



def test_video_supports_browser_range_requests(attachment_client, monkeypatch):
    client, *_ = attachment_client
    raw = b'0123456789abcdef'
    monkeypatch.setattr(M, 'fetch_remote', lambda *args: (raw, 'video/mp4', args[0]))
    token = M.sign(111, 'https://example.org/movie.mp4', 'video')
    path = '/api/memes/online/media'
    response = client.get(path, params={'token': token}, headers={'Range': 'bytes=4-7'})
    assert response.status_code == 206
    assert response.content == b'4567'
    assert response.headers['content-range'] == 'bytes 4-7/16'
    assert response.headers['accept-ranges'] == 'bytes'
    assert response.headers['content-type'] == 'video/mp4'
    suffix = client.get(path, params={'token': token}, headers={'Range': 'bytes=-3'})
    assert suffix.status_code == 206 and suffix.content == b'def'
    open_end = client.get(path, params={'token': token}, headers={'Range': 'bytes=12-'})
    assert open_end.status_code == 206 and open_end.content == b'cdef'
    plain = client.get(path, params={'token': token})
    assert plain.status_code == 200 and plain.content == raw


@pytest.mark.parametrize('header', ['bytes=50-', 'bytes=4-3', 'bytes=0-1,5-9',
                                     'bytes=-0', 'invalid'])
def test_video_rejects_invalid_byte_ranges(attachment_client, monkeypatch, header):
    client, *_ = attachment_client
    monkeypatch.setattr(M, 'fetch_remote', lambda *args: (b'0123456789', 'video/mp4', args[0]))
    token = M.sign(111, 'https://example.org/movie.mp4', 'video')
    result = client.get('/api/memes/online/media', params={'token': token},
                        headers={'Range': header})
    assert result.status_code == 416
    assert result.headers['content-range'] == 'bytes */10'



def test_an_embed_page_is_not_misrepresented_as_a_downloadable_video(attachment_client, monkeypatch):
    client, *_ = attachment_client
    monkeypatch.setattr(M, 'fetch_remote', lambda *args: (b'<iframe src="video.html"></iframe>', 'text/html', args[0]))
    token = M.sign(111, 'https://example.org/post', 'page')
    response = client.get('/api/memes/online/resolve', params={'token': token})
    assert response.status_code == 422 and response.json()['ok'] is False


@pytest.mark.parametrize('url,expected', [
    ('https://youtu.be/dQw4w9WgXcQ?t=3', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?playsinline=1'),
    ('https://www.youtube.com/watch?v=dQw4w9WgXcQ&launch=secret', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?playsinline=1'),
    ('https://m.youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?playsinline=1'),
    ('https://rutube.ru/video/' + 'a' * 32 + '/', 'https://rutube.ru/play/embed/' + 'a' * 32 + '/'),
    ('https://vimeo.com/76979871', 'https://player.vimeo.com/video/76979871?playsinline=1'),
])
def test_known_video_pages_resolve_to_official_players_without_downloading_html(attachment_client, monkeypatch, url, expected):
    client, *_ = attachment_client
    monkeypatch.setattr(M, 'fetch_remote', lambda *args: pytest.fail('Player URL must not require a page fetch'))
    item = M.normalize([{'content': url, 'title': 'Видео'}], 'video', 111)[0]
    assert item['embed_url'] == expected and not item['direct']
    response = client.get('/api/memes/online/resolve', params={'token': item['token']})
    assert response.status_code == 200 and response.json() == {'ok': True, 'embed_url': expected}
    assert client.get('/api/memes/online/media', params={'token': item['token'], 'download': True}).status_code == 422


@pytest.mark.parametrize('url', [
    'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ',
    'https://example.org/embed/dQw4w9WgXcQ',
    'https://youtube.com/watch?v=javascript:alert(1)',
    'https://rutube.ru/video/not-a-video/',
    'https://vimeo.com/user1',
])
def test_unknown_hosts_and_invalid_ids_never_become_player_frames(url):
    assert M.embed_video(url) is None


def test_page_can_use_an_allowlisted_embed_but_never_arbitrary_iframe(attachment_client, monkeypatch):
    client, *_ = attachment_client
    raw = b'<iframe src="https://evil.example/player"></iframe><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ?launch=secret"></iframe>'
    monkeypatch.setattr(M, 'fetch_remote', lambda *args: (raw, 'text/html', args[0]))
    token = M.sign(111, 'https://example.org/post', 'page')
    result = client.get('/api/memes/online/resolve', params={'token': token})
    assert result.status_code == 200
    assert result.json() == {'ok': True, 'embed_url': 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?playsinline=1'}


@pytest.mark.parametrize('address', ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '::1', '::ffff:127.0.0.1'])
def test_private_and_metadata_addresses_are_rejected_before_connecting(monkeypatch, address):
    monkeypatch.setattr(M.socket, 'getaddrinfo', lambda *args, **kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, '', (address, 443))])
    with pytest.raises(ValueError, match='адрес недоступен'):
        M.public_address('example.org', 443)


def fake_network(monkeypatch, responses, addresses=None):
    connections = []
    addresses = addresses or {'example.org': '93.184.216.34'}
    monkeypatch.setattr(M.socket, 'getaddrinfo', lambda host, port, **kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, '', (addresses[host], port))])
    monkeypatch.setattr(M.socket, 'create_connection', lambda target, **kwargs:
                        connections.append(target) or SimpleNamespace(settimeout=lambda value: None))
    monkeypatch.setattr(M.ssl, 'create_default_context', lambda: SimpleNamespace(wrap_socket=lambda sock, **kwargs: sock))
    class Connection:
        def __init__(self, *args, **kwargs):
            pass
        def request(self, method, path, headers):
            assert headers['Accept-Encoding'] == 'identity'
        def getresponse(self):
            response = responses.pop(0)
            if isinstance(response, Exception):
                raise response
            status, headers, raw = response
            body = raw if hasattr(raw, 'read') else io.BytesIO(raw)
            return SimpleNamespace(status=status, getheader=lambda key, default=None: headers.get(key, default),
                                   read=body.read, isclosed=lambda: False, close=lambda: None)
        def close(self):
            pass
    monkeypatch.setattr(M.http.client, 'HTTPConnection', Connection)
    return connections


def test_fetch_pins_the_checked_public_ip_and_bounds_a_stream_without_content_length(monkeypatch):
    connections = fake_network(monkeypatch, [(200, {'Content-Type': 'image/png'}, b'abcd')])
    assert M.fetch_remote('https://example.org/a.png', 4)[:2] == (b'abcd', 'image/png')
    assert connections == [('93.184.216.34', 443)]
    fake_network(monkeypatch, [(200, {'Content-Type': 'image/png'}, b'abcde')])
    with pytest.raises(ValueError, match='слишком большой'):
        M.fetch_remote('https://example.org/a.png', 4)


def test_a_redirect_to_private_network_is_rejected_without_connecting(monkeypatch):
    connections = fake_network(monkeypatch, [(302, {'Location': 'http://internal.local/file'}, b'')],
        {'example.org': '93.184.216.34', 'internal.local': '127.0.0.1'})
    with pytest.raises(ValueError, match='адрес недоступен'):
        M.fetch_remote('https://example.org/a.png', 1024)
    assert connections == [('93.184.216.34', 443)]


@pytest.mark.parametrize('url', ['http://example.org:8080/a', 'https://example.org/\nheader', 'https://example.org\\@127.0.0.1/a', 'file:///etc/passwd'])
def test_invalid_remote_urls_are_rejected(url):
    with pytest.raises(ValueError):
        M.web_url(url)


@pytest.mark.parametrize('first', [
    (503, {}, b'unavailable'), (502, {}, b'unavailable'),
    ConnectionResetError('connection lost'), M.http.client.RemoteDisconnected('disconnected'),
])
def test_media_route_recovers_once_from_transient_source_failure(attachment_client, monkeypatch, first):
    client, *_ = attachment_client
    responses = [first, (200, {'Content-Type': 'image/png'}, b'picture')]
    connections = fake_network(monkeypatch, responses)
    monkeypatch.setattr(M.time, 'sleep', lambda _: None)
    response = client.get('/api/memes/online/media', params={
        'token': M.sign(111, 'https://example.org/a.png', 'image')})
    assert response.status_code == 200 and response.content == b'picture'
    assert response.headers['cache-control'] == 'no-store, private'
    assert len(connections) == 2 and not responses


def test_repeated_transient_failure_stops_after_two_attempts(attachment_client, monkeypatch):
    client, *_ = attachment_client
    connections = fake_network(monkeypatch, [(503, {}, b''), (503, {}, b''), (200, {}, b'unused')])
    monkeypatch.setattr(M.time, 'sleep', lambda _: None)
    response = client.get('/api/memes/online/media', params={
        'token': M.sign(111, 'https://example.org/a.png', 'image')})
    assert response.status_code == 422 and 'HTTP 503' in response.json()['detail']
    assert len(connections) == 2


def test_retry_discards_a_partial_body_before_reading_the_complete_file(monkeypatch):
    class BrokenBody:
        reads = 0
        def read(self, size):
            self.reads += 1
            if self.reads == 1:
                return b'partial'
            raise M.http.client.IncompleteRead(b'', 10)
    connections = fake_network(monkeypatch, [
        (200, {'Content-Type': 'image/png'}, BrokenBody()),
        (200, {'Content-Type': 'image/png'}, b'complete picture')])
    monkeypatch.setattr(M.time, 'sleep', lambda _: None)
    raw, mime, _ = M.fetch_remote('https://example.org/a.png', 1024)
    assert raw == b'complete picture' and mime == 'image/png'
    assert len(connections) == 2


@pytest.mark.parametrize('first_status,first_body', [(503, b'picture'), (200, b'part')])
def test_real_http_connection_close_response_survives_retry(monkeypatch, first_status, first_body):
    from http.server import BaseHTTPRequestHandler, HTTPServer
    import threading
    requests = []
    class Handler(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'
        def do_GET(self):
            requests.append(self.path)
            self.send_response(first_status if len(requests) == 1 else 200)
            self.send_header('Content-Type', 'image/png')
            self.send_header('Content-Length', '7')
            self.send_header('Connection', 'close')
            self.end_headers()
            self.wfile.write(first_body if len(requests) == 1 else b'picture')
        def log_message(self, *args):
            pass
    server = HTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=lambda: server.serve_forever(poll_interval=0.01), daemon=True)
    thread.start()
    connect = M.socket.create_connection
    # Only this transport test maps the checked address to our loopback fixture.
    monkeypatch.setattr(M, 'public_address', lambda *args: '93.184.216.34')
    monkeypatch.setattr(M.socket, 'create_connection', lambda target, **kwargs:
                        connect(server.server_address, **kwargs))
    try:
        assert M.fetch_remote('http://example.org/a.png', 100)[:2] == (b'picture', 'image/png')
        assert requests == ['/a.png', '/a.png']
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


@pytest.mark.parametrize('status', [400, 401, 403, 404, 429])
def test_permanent_http_errors_and_rate_limits_are_not_retried(monkeypatch, status):
    connections = fake_network(monkeypatch, [(status, {}, b'')])
    with pytest.raises(ValueError, match='не отдаёт файл'):
        M.fetch_remote('https://example.org/a.png', 4)
    assert len(connections) == 1


def test_retry_rechecks_dns_and_never_connects_to_a_private_address(monkeypatch):
    connections = fake_network(monkeypatch, [(503, {}, b'')])
    addresses = iter(['93.184.216.34', '127.0.0.1'])
    monkeypatch.setattr(M.socket, 'getaddrinfo', lambda host, port, **kwargs:
        [(socket.AF_INET, socket.SOCK_STREAM, 6, '', (next(addresses), port))])
    monkeypatch.setattr(M.time, 'sleep', lambda _: None)
    with pytest.raises(ValueError, match='адрес недоступен'):
        M.fetch_remote('https://example.org/a.png', 4)
    assert connections == [('93.184.216.34', 443)]


def test_retry_does_not_restart_the_total_time_budget(monkeypatch):
    clock = [100.0]
    attempts = []
    monkeypatch.setattr(M.time, 'monotonic', lambda: clock[0])
    monkeypatch.setattr(M.time, 'sleep', lambda delay: clock.__setitem__(0, clock[0] + delay))
    def fetch(url, limit, deadline):
        attempts.append(deadline)
        if len(attempts) == 1:
            clock[0] = 134.0
            raise ConnectionResetError()
        assert M.remaining_timeout(deadline) == 0.75
        clock[0] = 135.0
        M.remaining_timeout(deadline)
    monkeypatch.setattr(M, '_fetch_once', fetch)
    with pytest.raises(ValueError, match='слишком долго'):
        M.fetch_remote('https://example.org/a.png', 4)
    assert attempts == [135.0, 135.0]


def test_invalid_tokens_never_start_a_media_fetch(attachment_client, monkeypatch):
    client, *_ = attachment_client
    monkeypatch.setattr(M, 'fetch_remote', lambda *args: pytest.fail('Invalid token must not fetch'))
    assert client.get('/api/memes/online/media', params={'token': 'invalid'}).status_code == 422


def test_invalid_certificates_are_not_retried(monkeypatch):
    calls = []
    def fetch(*args):
        calls.append(args)
        raise M.ssl.SSLCertVerificationError('invalid certificate')
    monkeypatch.setattr(M, '_fetch_once', fetch)
    with pytest.raises(M.ssl.SSLCertVerificationError):
        M.fetch_remote('https://example.org/a.png', 4)
    assert len(calls) == 1


def test_fresh_feed_is_account_scoped_and_persists_between_requests(attachment_client, monkeypatch, tmp_path):
    import meme_feed

    client, *_ = attachment_client
    monkeypatch.setattr(meme_feed, 'DB_PATH', tmp_path / 'feed.sqlite3')
    monkeypatch.setattr(meme_feed.secrets, 'randbelow', lambda maximum: 0)
    calls = []

    def search(query, kind, page, proxy):
        calls.append((query, page))
        return [{'title': 'Мем', 'image': f'https://example.org/meme/{page}.jpg'}]

    monkeypatch.setattr(M, 'search_web', search)
    first = client.post('/api/memes/online/feed', json={'q': '', 'kind': 'image'})
    second = client.post('/api/memes/online/feed', json={'q': '', 'kind': 'image'})
    assert first.status_code == second.status_code == 200
    assert first.headers['cache-control'].startswith('no-store')
    assert first.json()['items'][0]['id'] != second.json()['items'][0]['id']
    assert calls[:2] == [('смешные мемы', 1), ('смешные мемы', 2)]

    other = client.post('/api/memes/online/feed', headers={'X-Telegram-Init-Data': 'uid:333'},
                        json={'q': '', 'kind': 'image'})
    assert other.status_code == 200
    assert other.json()['items'][0]['id'] == first.json()['items'][0]['id']
    assert (tmp_path / 'feed.sqlite3').exists()


def test_fresh_feed_rejects_invalid_requests_and_requires_auth(attachment_client):
    client, *_ = attachment_client
    assert client.post('/api/memes/online/feed', json={'kind': 'bad'}).status_code == 422
    assert client.post('/api/memes/online/feed', json={'seen': ['x'] * 2001}).status_code == 422
    assert client.post('/api/memes/online/feed', json={'q': 'ok'}, 
                       headers={'X-Telegram-Init-Data': 'invalid'}).status_code == 403

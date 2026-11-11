"""Online meme search. No media, search results or downloads are written to disk."""
import asyncio
import base64
import hashlib
import hmac
import http.client
import ipaddress
import json

import meme_feed
import re
import secrets
import socket
import ssl
import subprocess
import sys
import threading
import time
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qs, quote, urljoin, urlsplit

from fastapi import HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response

SECRET = secrets.token_bytes(32)
SLOTS = threading.BoundedSemaphore(3)
NO_STORE = {'Cache-Control': 'no-store, private', 'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer'}
IMAGE_LIMIT = 20 * 1024 * 1024
VIDEO_LIMIT = 50 * 1024 * 1024


def web_url(value):
    if not isinstance(value, str) or len(value) > 4096 or re.search(r'[\x00-\x20\x7f\\]', value):
        raise ValueError('Неверная ссылка на медиа')
    parsed = urlsplit(value)
    if parsed.scheme not in ('https', 'http') or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError('Неверная ссылка на медиа')
    if parsed.port not in (None, 443 if parsed.scheme == 'https' else 80):
        raise ValueError('Неверный порт медиа')
    return value


def public_address(host, port):
    addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    if not addresses:
        raise ValueError('Источник не найден')
    for entry in addresses:
        address = ipaddress.ip_address(entry[4][0])
        address = getattr(address, 'ipv4_mapped', None) or address
        if not address.is_global:
            raise ValueError('Этот адрес недоступен')
    return addresses[0][4][0]


class TemporarySourceError(ValueError):
    """A source HTTP failure for which a single GET retry is appropriate."""


def remaining_timeout(deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise ValueError('Источник отвечает слишком долго')
    return min(8, remaining)


def fetch_remote(url, limit):
    """Retry one transient failure within one budget; recheck every IP/redirect."""
    with SLOTS:
        deadline = time.monotonic() + 35
        for attempt in range(2):
            remaining_timeout(deadline)
            try:
                return _fetch_once(url, limit, deadline)
            except ssl.SSLCertVerificationError:
                raise  # An invalid certificate is not a temporary network outage.
            except (TemporarySourceError, OSError, http.client.HTTPException):
                if attempt or deadline - time.monotonic() <= 0.25:
                    raise
                time.sleep(0.25)


def _fetch_once(url, limit, deadline):
    for _ in range(4):
        parsed = urlsplit(web_url(url))
        host = parsed.hostname.encode('idna').decode('ascii')
        port = 443 if parsed.scheme == 'https' else 80
        address = public_address(host, port)
        timeout = remaining_timeout(deadline)
        connection = http.client.HTTPConnection(host, port, timeout=timeout)
        response = None
        try:
            connection.sock = socket.create_connection((address, port), timeout=timeout)
            if parsed.scheme == 'https':
                connection.sock = ssl.create_default_context().wrap_socket(connection.sock, server_hostname=host)
            # getresponse() can detach connection.sock for Connection: close.
            # The response's file object still owns this socket until it closes.
            transport = connection.sock
            transport.settimeout(remaining_timeout(deadline))
            target = quote(parsed.path or '/', safe='/%:@!$&\'()*+,;=-_~')
            if parsed.query:
                target += '?' + quote(parsed.query, safe='/%?:@!$&\'()*+,;=-_~')
            connection.request('GET', target, headers={'User-Agent': 'NPCore-MiniApp/1.0',
                'Accept': 'image/*,video/*,text/html;q=0.5', 'Accept-Encoding': 'identity'})
            transport.settimeout(remaining_timeout(deadline))
            response = connection.getresponse()
            if response.status in (301, 302, 303, 307, 308):
                location = response.getheader('Location')
                if not location:
                    raise ValueError('Источник вернул пустую ссылку')
                url = urljoin(url, location)
                continue
            if response.status in (408, 500, 502, 503, 504):
                raise TemporarySourceError(f'Источник временно недоступен (HTTP {response.status}). Открыть оригинал')
            if response.status != 200:
                raise ValueError('Источник не отдаёт файл. Открыть оригинал')
            length = response.getheader('Content-Length', '')
            if length.isdigit() and int(length) > limit:
                raise ValueError('Файл слишком большой. Скачать у источника')
            chunks, total = [], 0
            while not response.isclosed():
                transport.settimeout(remaining_timeout(deadline))
                chunk = response.read(min(65536, limit - total + 1))
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    raise ValueError('Файл слишком большой. Скачать у источника')
                chunks.append(chunk)
            if length.isdigit() and total != int(length):
                raise http.client.IncompleteRead(b'', int(length) - total)
            if not total:
                raise ValueError('Источник вернул пустой файл')
            return b''.join(chunks), response.getheader('Content-Type', '').split(';')[0].lower(), url
        finally:
            if response is not None:
                response.close()
            connection.close()
    raise ValueError('Слишком много перенаправлений у источника')


def sign(uid, url, purpose):
    web_url(url)
    data = json.dumps({'uid': uid, 'url': url, 'purpose': purpose, 'until': int(time.time()) + 3600},
                      separators=(',', ':')).encode()
    encoded = base64.urlsafe_b64encode(data).rstrip(b'=').decode()
    signature = hmac.new(SECRET, encoded.encode(), hashlib.sha256).hexdigest()
    return encoded + '.' + signature


def verify(token, uid):
    try:
        if not isinstance(token, str) or len(token) > 6500:
            raise ValueError()
        encoded, signature = token.rsplit('.', 1)
        expected = hmac.new(SECRET, encoded.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(signature, expected):
            raise ValueError()
        data = json.loads(base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)))
        if data['uid'] != uid or data['until'] < time.time() or data['purpose'] not in ('image', 'video', 'preview', 'page'):
            raise ValueError()
        web_url(data['url'])
        return data
    except (ValueError, KeyError, TypeError, UnicodeError):
        raise ValueError('Обновить поиск: ссылка устарела или недоступна') from None


def direct_video(url):
    return bool(re.search(r'\.(mp4|webm|mov)(?:$|\?)', url, re.IGNORECASE))


def embed_video(url):
    """Construct only official player URLs; never embed arbitrary result HTML."""
    parsed = urlsplit(web_url(url))
    host, path = parsed.hostname.lower(), parsed.path
    ident = None
    if host in ('youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'):
        if path == '/watch':
            ident = parse_qs(parsed.query).get('v', [''])[0]
        else:
            match = re.fullmatch(r'/(?:shorts|embed|live)/([A-Za-z0-9_-]{11})/?', path)
            ident = match[1] if match else None
    elif host == 'youtu.be':
        ident = path.strip('/')
    if ident and re.fullmatch(r'[A-Za-z0-9_-]{11}', ident):
        return f'https://www.youtube-nocookie.com/embed/{ident}?playsinline=1'
    if host in ('rutube.ru', 'www.rutube.ru'):
        match = re.fullmatch(r'/(?:video|shorts|play/embed)/([a-fA-F0-9]{32})/?', path)
        if match:
            return f'https://rutube.ru/play/embed/{match[1]}/'
    if host in ('vimeo.com', 'www.vimeo.com', 'player.vimeo.com'):
        match = re.fullmatch(r'/(?:video/)?([0-9]{1,12})/?', path)
        if match:
            return f'https://player.vimeo.com/video/{match[1]}?playsinline=1'
    return None


def bing_video_search(query, page):
    #НП: Резервный поиск видеомемов через доступную HTML-выдачу Bing.
    import json
    import requests
    from html.parser import HTMLParser

    class Parser(HTMLParser):
        def __init__(self):
            super().__init__()
            self.items = []
            self.seen = set()

        def handle_starttag(self, tag, attrs):
            data = dict(attrs)
            if 'mmeta' not in data:
                return
            try:
                meta = json.loads(data['mmeta'])
                media = meta.get('murl', '')
                page_url = meta.get('pgurl', '')
                thumb = meta.get('turl', '')
                if not isinstance(media, str) or not media:
                    return
                content = media if direct_video(media) else (page_url or media)
                content = web_url(content)
                if content in self.seen:
                    return
                self.seen.add(content)
                self.items.append({
                    'content': content,
                    'title': 'Видео: ' + query[:100],
                    'images': {'small': thumb},
                })
            except (ValueError, TypeError, AttributeError):
                return

    response = requests.get(
        'https://www.bing.com/videos/search',
        params={'q': query, 'first': (page - 1) * 20 + 1},
        headers={'User-Agent': 'Mozilla/5.0'},
        timeout=12,
    )
    response.raise_for_status()
    parser = Parser()
    parser.feed(response.text)
    return parser.items[:24]


def search_web(query, kind, page, proxy=None):
    from ddgs import DDGS
    words = query.strip() or 'смешные мемы'
    if not re.search(r'мем|meme', words, re.IGNORECASE):
        words += ' мем'
    #НП: Для GIF уточняем запрос, поскольку один фильтр DDGS возвращает обычные JPG.
    if kind == 'gif' and not re.search(r'\bgif\b|гиф', words, re.IGNORECASE):
        words += ' gif'
    with SLOTS, DDGS(proxy=proxy, timeout=10) as search:
        options = {'region': 'ru-ru', 'safesearch': 'off', 'page': page, 'max_results': 24}
        if kind == 'video':
            #НП: Видео часто отсутствуют в DDGS videos. Ищем страницы
            # с разрешёнными встроенными плеерами как резервный источник.
            rows = []
            try:
                rows = list(search.videos(words, duration='short', **options))
            except Exception:
                pass
            if rows:
                return rows
            try:
                hits = list(search.text(words + ' видео site:youtube.com/watch',
                                        region='ru-ru', safesearch='off', max_results=24))
                for hit in hits:
                    if not isinstance(hit, dict):
                        continue
                    url = hit.get('href') or hit.get('url')
                    try:
                        if not embed_video(url):
                            continue
                        rows.append({'content': web_url(url),
                                     'title': str(hit.get('title') or 'Видео-мем')[:300],
                                     'images': {}})
                    except (TypeError, ValueError):
                        continue
            except Exception:
                pass
            if rows:
                return rows
            return bing_video_search(words, page)
        rows = list(search.images(words, type_image='gif' if kind == 'gif' else None, **options))
        if kind == 'gif':
            #НП: Не выдаём статические изображения за анимированные GIF.
            rows = [row for row in rows if isinstance(row, dict)
                    and isinstance(row.get('image'), str)
                    and re.search(r'\.gif(?:[?#]|$)', row['image'], re.IGNORECASE)]
        return rows


def normalize(rows, kind, uid):
    items, seen = [], set()
    for row in rows[:48]:
        if not isinstance(row, dict):
            continue
        try:
            original = web_url(row.get('content') if kind == 'video' else row.get('image'))
            if original in seen:
                continue
            source = web_url(row.get('content') if kind == 'video' else row.get('url') or original)
            thumb = (row.get('images') or {}).get('small') if kind == 'video' else row.get('thumbnail')
            if not thumb:
                thumb = (row.get('images') or {}).get('large') if kind == 'video' else original
            ident = hashlib.sha256(original.encode()).hexdigest()[:16]
            token = sign(uid, original, 'video' if kind == 'video' and direct_video(original) else 'page' if kind == 'video' else 'image')
            item = {'id': ident, 'title': str(row.get('title') or 'Мем')[:300], 'kind': kind,
                    'source': source, 'url': original, 'token': token, 'direct': kind != 'video' or direct_video(original)}
            if kind == 'video' and (embed := embed_video(original)):
                item['embed_url'] = embed
            if thumb:
                try:
                    item['preview_token'] = sign(uid, web_url(thumb), 'preview')
                except ValueError:
                    pass
            items.append(item)
            seen.add(original)
        except (ValueError, TypeError, AttributeError):
            continue
        if len(items) == 24:
            break
    return items


class VideoMetadata(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.urls = []
        self.frames = []

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == 'meta' and (values.get('property') or values.get('name')) in (
                'og:video:secure_url', 'og:video:url', 'og:video', 'twitter:player:stream'):
            self.urls.append(values.get('content', ''))
        if tag in ('video', 'source') and values.get('src'):
            self.urls.append(values['src'])
        if tag == 'iframe' and values.get('src'):
            self.frames.append(values['src'])


def resolve_video(data, uid):
    if data['purpose'] == 'video':
        return {'ok': True, 'url': data['url'], 'token': sign(uid, data['url'], 'video')}
    if data['purpose'] != 'page':
        raise ValueError('Это не видео')
    if embed := embed_video(data['url']):
        return {'ok': True, 'embed_url': embed}
    raw, mime, final = fetch_remote(data['url'], 2 * 1024 * 1024)
    if mime.startswith('video/'):
        return {'ok': True, 'url': final, 'token': sign(uid, final, 'video')}
    if mime not in ('text/html', 'application/xhtml+xml'):
        raise ValueError('Источник не отдаёт видеофайлом. Открыть оригинал')
    metadata = VideoMetadata()
    metadata.feed(raw.decode('utf-8', errors='replace'))
    for candidate in metadata.urls:
        url = urljoin(final, candidate)
        if direct_video(url):
            web_url(url)
            return {'ok': True, 'url': url, 'token': sign(uid, url, 'video')}
    for candidate in metadata.urls + metadata.frames:
        try:
            if embed := embed_video(urljoin(final, candidate)):
                return {'ok': True, 'embed_url': embed}
        except ValueError:
            continue
    raise ValueError('Источник не отдаёт видеофайлом. Открыть оригинал')


def png(raw):
    result = subprocess.run([sys.executable, str(Path(__file__).resolve()), '--png'], input=raw,
                            capture_output=True, timeout=15, check=False)
    if result.returncode or not result.stdout or len(result.stdout) > IMAGE_LIMIT:
        raise ValueError('Не удалось подготовить картинку для копирования')
    return result.stdout


def media(data, as_png=False):
    if data['purpose'] == 'page' or as_png and data['purpose'] == 'video':
        raise ValueError('Сначала открыть видео')
    raw, mime, _ = fetch_remote(data['url'], VIDEO_LIMIT if data['purpose'] == 'video' else IMAGE_LIMIT)
    allowed = ('image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif',
               'video/mp4', 'video/webm', 'video/quicktime')
    if mime not in allowed or data['purpose'] != 'video' and not mime.startswith('image/'):
        raise ValueError('Источник вернул неподдерживаемый файл')
    if as_png:
        raw, mime = png(raw), 'image/png'
    return raw, mime



def video_byte_range(value, length):
    """Return a bounded single byte range; reject multipart and malformed ranges."""
    if not value or not isinstance(value, str) or len(value) > 100:
        raise ValueError('Неверный диапазон видео')
    match = re.fullmatch(r'bytes=(\d*)-(\d*)', value.strip())
    if not match or not any(match.groups()) or length <= 0:
        raise ValueError('Неверный диапазон видео')
    first, last = match.groups()
    if first:
        start = int(first)
        end = int(last) if last else length - 1
    else:
        count = int(last)
        if count == 0:
            raise ValueError('Пустой диапазон видео')
        start, end = max(0, length - count), length - 1
    if start >= length or end < start:
        raise ValueError('Диапазон за пределами файла')
    return start, min(end, length - 1)


def register(app, env):
    def uid(request):
        return int(request.state.uid)

    @app.post('/api/memes/online/feed')
    async def online_feed(body: dict, request: Request):
        #НП: Сервер, а не Telegram WebView, помнит показанные мемы.
        query = body.get('q', '')
        kind = body.get('kind', 'image')
        seen = body.get('seen', [])
        if (not isinstance(query, str) or len(query) > 160
                or kind not in ('image', 'gif', 'video')
                or not isinstance(seen, list) or len(seen) > 2000):
            return JSONResponse({'ok': False, 'error': 'Неверные параметры поиска'}, status_code=422, headers=NO_STORE)
        try:
            payload = await asyncio.to_thread(
                meme_feed.next_batch, uid(request), query, kind, env['_groq_proxy_url'](),
                search_web, normalize, seed_ids=seen,
            )
            return JSONResponse(payload, headers=NO_STORE)
        except Exception:
            return JSONResponse(
                {'ok': False, 'error': 'Не удалось получить свежие мемы. Повторить поиск'},
                status_code=503, headers=NO_STORE,
            )

    @app.get('/api/memes/online/search')
    async def online_search(request: Request, q: str = Query('', max_length=160),
                            kind: str = Query('image', pattern='^(image|gif|video)$'),
                            page: int = Query(1, ge=1, le=10)):
        try:
            rows = await asyncio.to_thread(search_web, q, kind, page, env['_groq_proxy_url']())
            return JSONResponse({'ok': True, 'items': normalize(rows, kind, uid(request)), 'page': page}, headers=NO_STORE)
        except Exception:  # noqa: BLE001 -- search providers have different failures; never expose proxy credentials
            return JSONResponse({'ok': False, 'error': 'Поиск сейчас недоступен. Повторить или открыть поиск в браузере'},
                                status_code=503, headers=NO_STORE)

    @app.get('/api/memes/online/resolve')
    async def online_resolve(request: Request, token: str = Query(..., max_length=6500)):
        try:
            result = await asyncio.to_thread(resolve_video, verify(token, uid(request)), uid(request))
            return JSONResponse(result, headers=NO_STORE)
        except (ValueError, OSError, http.client.HTTPException):
            return JSONResponse({'ok': False, 'error': 'Источник не отдаёт видеофайлом. Открыть оригинал'},
                                status_code=422, headers=NO_STORE)

    @app.get('/api/memes/online/media')
    async def online_media(request: Request, token: str = Query(..., max_length=6500),
                           as_png: bool = False, download: bool = False):
        try:
            data = verify(token, uid(request))
            raw, mime = await asyncio.to_thread(media, data, as_png)
            headers = dict(NO_STORE)
            if mime.startswith('video/'):
                headers['Accept-Ranges'] = 'bytes'
                range_header = request.headers.get('range')
                if range_header and not download:
                    try:
                        start, end = video_byte_range(range_header, len(raw))
                    except ValueError:
                        return Response(status_code=416, headers={
                            **headers, 'Content-Range': f'bytes */{len(raw)}'
                        })
                    headers['Content-Range'] = f'bytes {start}-{end}/{len(raw)}'
                    return Response(raw[start:end + 1], status_code=206,
                                    media_type=mime, headers=headers)
            if download:
                ext = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
                       'image/avif': 'avif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov'}[mime]
                headers['Content-Disposition'] = f'attachment; filename="meme.{ext}"'
            return Response(raw, media_type=mime, headers=headers)
        except (ValueError, OSError, http.client.HTTPException, subprocess.SubprocessError) as error:
            raise HTTPException(422, str(error) if isinstance(error, ValueError) else 'Источник недоступен. Открыть оригинал', headers=NO_STORE) from None


if __name__ == '__main__' and '--png' in sys.argv:
    import io
    import resource

    from PIL import Image, ImageOps
    resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024, 512 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_CPU, (10, 10))
    with Image.open(io.BytesIO(sys.stdin.buffer.read(IMAGE_LIMIT + 1))) as image:
        if image.width * image.height > 20_000_000:
            raise ValueError('Изображение слишком большое')
        # GIF clipboard copy is a still frame; downloading preserves the animation.
        image = ImageOps.exif_transpose(image).convert('RGBA')
        image.save(sys.stdout.buffer, format='PNG')

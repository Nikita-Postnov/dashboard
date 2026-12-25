"""Real SQLite transactions and installed HTTP routes; all storage is temporary."""
import ast
import concurrent.futures
import contextvars
import importlib.util
import math
import os
import sys
import types
from pathlib import Path

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

import android_app_api
import browser_watch as B


@pytest.fixture
def W(tmp_path):
    root = Path(__file__).resolve().parent.parent
    configured = os.environ.get("NPCORE_BOT_DIR")
    dirs = [Path(configured)] if configured else [
        root / "telegram_bot", root / "telegram-bot", Path("/root/telegram_bot")
    ]
    path = None
    for directory in dirs:
        candidate = directory / "watch_core.py"
        try:
            if candidate.is_file():
                path = candidate
                break
        except PermissionError:
            if configured:
                raise
    assert path, 'watch_core.py is required alongside dashboard'
    spec = importlib.util.spec_from_file_location('browser_test_core', path)
    core = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(core)
    core.DB_PATH = tmp_path / 'watch.db'
    core.init_db(); B.init(core)
    return core


def device(W, uid=1, now=None):
    code = B.issue(W, uid, now)['code']
    return B.pair(W, code, lambda u: u in (1, 2), now)['token']


def observation(W, token, price=2874, now=None, wid=None, **extra):
    items = B.feed(W, token, lambda u: u in (1, 2), now)['items']
    w = next(w for w in items if wid is None or w['id'] == wid)
    body = {k: w[k] for k in ('id', 'product_id', 'price_kind', 'last_check', 'browser_requested_at')}
    body.update(price=price, title='Мой товар', **extra)
    return body


URL = 'https://www.ozon.ru/product/my-product-1658345589/'


@pytest.mark.parametrize('url', ['https://ozon.ru/product/1658345589/', URL + '?from=share#x'])
def test_product_url_normalizes_share_data(url):
    cleaned, pid = B.product_url(url)
    assert pid == '1658345589' and '?' not in cleaned and '#' not in cleaned


@pytest.mark.parametrize('url', ['http://ozon.ru/product/1234/', 'https://ozon.ru.evil.test/product/1234/',
                               'https://evil.test/product/1234/', 'https://a@ozon.ru/product/1234/',
                               'https://www.ozon.ru:444/product/1234/', 'https://ozon.ru/search/',
                               'https://ozon.ru/product/%2e%2e/1234/', None, 'x' * 4097])
def test_non_product_urls_are_rejected(url):
    with pytest.raises(ValueError): B.product_url(url)


def test_schema_upgrade_preserves_http_data_and_is_repeatable(W):
    with W._connect() as c:
        c.execute('ALTER TABLE watchers DROP COLUMN provider')
        c.execute('ALTER TABLE watchers DROP COLUMN price_kind')
        c.execute('ALTER TABLE watchers DROP COLUMN browser_requested_at')
        c.execute("INSERT INTO watchers(uid,url,title,mode,created_at) VALUES(1,'https://shop.test/x','Old','page',1)")
    W.init_db(); W.init_db()
    row = W.get(1, 1)
    assert row['title'] == 'Old' and row['provider'] == 'http'
    assert W.due(now=100000) == [{'id': 1, 'uid': 1}]


def test_pairing_is_single_use_replaced_scoped_and_hashed(W):
    first = B.issue(W, 1, 1000)['code']
    second = B.issue(W, 1, 1001)['code']
    with pytest.raises(HTTPException): B.pair(W, first, lambda u: True, 1002)
    token = B.pair(W, second, lambda u: True, 1002)['token']
    with pytest.raises(HTTPException): B.pair(W, second, lambda u: True, 1003)
    with W._connect() as c:
        raw = str([dict(r) for r in c.execute('SELECT * FROM watch_browsers')])
        assert token not in raw and B.digest(token) in raw
    new = device(W, now=1004)
    with pytest.raises(HTTPException): B.feed(W, token, lambda u: True, 1005)
    assert B.feed(W, new, lambda u: True, 1005)['items'] == []


def test_parallel_pairing_consumes_code_exactly_once(W):
    code = B.issue(W, 1)['code']
    def consume(_):
        try: return B.pair(W, code, lambda u: True)['token']
        except HTTPException: return None
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        assert len([r for r in pool.map(consume, range(8)) if r]) == 1


def test_expiry_gate_and_revoke_are_checked_for_every_observation(W):
    code = B.issue(W, 1, 1)['code']
    with pytest.raises(HTTPException): B.pair(W, code, lambda u: True, 602)
    token = device(W, now=1000)
    with pytest.raises(HTTPException): B.feed(W, token, lambda u: False, 1001)
    with pytest.raises(HTTPException): B.feed(W, token, lambda u: True, 1000 + B.TOKEN_TTL)
    wid = B.create(W, 1, URL, 'regular')
    body = observation(W, token, now=1001)
    B.revoke(W, 1)
    with pytest.raises(HTTPException): B.observe(W, token, body, lambda u: True, 1002)
    assert W.get(1, wid)['last_num'] is None


def test_prices_are_separate_deduplicated_and_never_fetched_by_bot(W, monkeypatch):
    regular = B.create(W, 1, URL, 'regular')
    card = B.create(W, 1, URL, 'card')
    with pytest.raises(ValueError): B.create(W, 1, 'https://ozon.ru/product/1658345589/', 'regular')
    monkeypatch.setattr(W, 'fetch', lambda *_: pytest.fail('Browser observations must not fetch from VPS'))
    assert W.due(now=1e10) == []
    assert W.check(regular)['queued']
    token = device(W)
    assert B.feed(W, token, lambda u: True)['items'][0]['due']
    B.observe(W, token, observation(W, token, wid=regular), lambda u: True)
    B.observe(W, token, observation(W, token, 2589, wid=card), lambda u: True)
    assert W.get(1, regular)['last_num'] == 2874
    assert W.get(1, card)['last_num'] == 2589


def test_initial_history_threshold_changes_and_duplicate_retry(W):
    wid = B.create(W, 1, URL, 'regular', '<', 2800, 30)
    token = device(W)
    body = observation(W, token)
    assert not B.observe(W, token, body, lambda u: True)['changed']
    assert W.take_events() == []
    with pytest.raises(HTTPException) as e: B.observe(W, token, body, lambda u: True)
    assert e.value.status_code == 409
    body = observation(W, token, 2700)
    assert B.observe(W, token, body, lambda u: True)['changed']
    events = W.take_events()
    assert len(events) == 1 and '2 700' in events[0]['text'] and 'с другими банками' in events[0]['text']
    B.observe(W, token, observation(W, token, 2700), lambda u: True)
    assert W.take_events() == []
    assert W.list_for(1)[0]['history'] == [2874, 2700]
    assert W.get(1, wid)['fail_count'] == 0


def test_already_met_target_sends_once_on_first_price(W):
    B.create(W, 1, URL, 'card', '<', 3000)
    token = device(W)
    B.observe(W, token, observation(W, token, 2589), lambda u: True)
    assert len(W.take_events()) == 1


def test_scope_pause_delete_and_stale_manual_request(W):
    wid = B.create(W, 1, URL, 'regular')
    one, other = device(W, 1), device(W, 2)
    body = observation(W, one)
    assert B.feed(W, other, lambda u: True)['items'] == []
    with pytest.raises(HTTPException) as e: B.observe(W, other, body, lambda u: True)
    assert e.value.status_code == 404
    W.check(wid)
    with pytest.raises(HTTPException) as e: B.observe(W, one, body, lambda u: True)
    assert e.value.status_code == 409
    body = observation(W, one)
    W.update(1, wid, status='paused')
    assert B.feed(W, one, lambda u: True)['items'] == []
    with pytest.raises(HTTPException): B.observe(W, one, body, lambda u: True)
    W.delete(1, wid)
    with pytest.raises(HTTPException): B.observe(W, one, body, lambda u: True)


@pytest.mark.parametrize('change', [{'price': True}, {'price': 0}, {'price': -1}, {'price': math.inf},
                                  {'price': math.nan}, {'price': '2589'}, {'price': 0.001},
                                  {'product_id': '1234'}, {'price_kind': 'card'}, {'last_check': True},
                                  {'title': 'x' * 501}, {'error': ''}])
def test_invalid_observation_leaves_price_unchanged(W, change):
    wid = B.create(W, 1, URL, 'regular'); token = device(W)
    body = observation(W, token); body.update(change)
    with pytest.raises(HTTPException): B.observe(W, token, body, lambda u: True)
    assert W.get(1, wid)['last_num'] is None and W.take_events() == []


def test_error_keeps_price_recovers_and_auto_pauses(W):
    wid = B.create(W, 1, URL, 'regular'); token = device(W)
    B.observe(W, token, observation(W, token), lambda u: True)
    for _ in range(3):
        B.observe(W, token, observation(W, token, error='Не нашёл цену'), lambda u: True)
    assert len(W.take_events()) == 1 and W.get(1, wid)['last_num'] == 2874
    B.observe(W, token, observation(W, token), lambda u: True)
    assert W.get(1, wid)['fail_count'] == 0 and not W.get(1, wid)['last_error']
    for _ in range(10):
        B.observe(W, token, observation(W, token, error='Нет доступа'), lambda u: True)
    assert W.get(1, wid)['status'] == 'paused'
    assert len(W.take_events()) == 2 and W.list_for(1)[0]['history'] == [2874]


def client(W, monkeypatch):
    # Run actual production auth middleware and watch handlers, with temporary core and test signatures.
    app = FastAPI()
    widget = types.SimpleNamespace(native_route=lambda *_: False)
    monkeypatch.setitem(sys.modules, 'android_widget', widget)
    ns = {'app': app, 'android_app_api': android_app_api, 'browser_watch': B, 'Request': Request, 'HTTPException': HTTPException,
          '_watch': lambda: W, '_ADMIN_USER_ID': 1, '_VK_ADMIN_ID': 10,
          '_REQ_UID': contextvars.ContextVar('test_browser_uid'), '_OWNER_ONLY_PREFIXES': ('/api/system',),
          '_verify_init_data': lambda s: {'owner': 1, 'guest': 2}.get(s),
          '_gate_uid_ok': lambda u: u in (1, 2), '_verify_vk_sign': lambda s: None}
    import asyncio
    ns['asyncio'] = asyncio
    source = ast.parse((Path(__file__).parent / 'dashboard.py').read_text())
    names = {'_admin_gate', '_watch_uid', '_watch_pub', 'api_watch_list', 'api_watch_create', 'api_watch_check'}
    nodes = [n for n in source.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name in names]
    exec(compile(ast.Module(body=nodes, type_ignores=[]), 'dashboard.py', 'exec'), ns)
    B.install(app, lambda: W, ns['_watch_uid'], lambda uid: uid == 1, 1)
    return TestClient(app)


def test_http_auth_whitelist_pairing_and_full_observation(W, monkeypatch):
    c = client(W, monkeypatch)
    assert c.post('/api/watch/browser/code').status_code == 403
    assert c.post('/api/watch/browser/code', headers={'X-Telegram-Init-Data': 'guest'}).status_code == 403
    signed = {'X-Telegram-Init-Data': 'owner'}
    code = c.post('/api/watch/browser/code', headers=signed).json()['code']
    paired = c.post('/api/watch/browser/pair', json={'code': code})
    assert paired.status_code == 200
    token = paired.json()['token']; auth = {'Authorization': 'Bearer ' + token}
    assert c.get('/api/watch/browser/feed', headers=auth).json()['items'] == []
    assert c.get('/api/watch/browser/feed').status_code == 403
    assert c.get('/api/watch', headers=auth).status_code == 403
    assert c.get('/api/watch/browser/status', headers=auth).status_code == 403
    assert c.get('/api/watch/browser/pair').status_code == 403
    assert c.get('/api/watch/browser/feed/extra', headers=auth).status_code == 403
    result = c.post('/api/watch', json={'url': URL, 'price_kind': 'card', 'cond': 'ниже 3000'}, headers=signed)
    assert result.status_code == 200 and result.json()['ok']
    w = c.get('/api/watch/browser/feed', headers=auth).json()['items'][0]
    body = {k: w[k] for k in ('id', 'product_id', 'price_kind', 'last_check', 'browser_requested_at')}
    body.update(price=2589, title='Мой товар')
    assert c.post('/api/watch/browser/observe', headers=auth, json=body).json()['ok']
    assert len(W.take_events()) == 1
    rows = c.get('/api/watch', headers=signed).json()
    assert rows['browser_status']['connected'] and rows['items'][0]['provider'] == 'browser'
    assert c.post('/api/watch/browser/revoke', headers=signed).json()['ok']
    assert c.get('/api/watch/browser/feed', headers=auth).status_code == 403


def test_download_is_public_through_api_proxy_and_only_exact_get_is_open(W, monkeypatch):
    c = client(W, monkeypatch)
    response = c.get(B.EXTENSION_DOWNLOAD)
    assert response.status_code == 200
    assert response.headers['content-type'] == 'application/zip'
    assert response.headers['content-disposition'] == 'attachment; filename="npcore-ozon-extension.zip"'
    assert response.headers['cache-control'] == 'no-store'
    assert response.content == B.extension_zip()
    assert B.EXTENSION_DOWNLOAD.startswith('/api/')
    for path in (B.EXTENSION_DOWNLOAD + '/extra', B.EXTENSION_DOWNLOAD + '.bak',
                 '/api/watch/browser/options.js', '/api/watch/browser/status'):
        assert c.get(path).status_code == 403
    for method in ('POST', 'PUT', 'DELETE', 'HEAD'):
        assert c.request(method, B.EXTENSION_DOWNLOAD).status_code == 403


def test_download_is_deterministic_contains_only_extension_files():
    import io, zipfile
    data = B.extension_zip()
    assert data == B.extension_zip()
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        assert len(z.namelist()) == 7
        assert all(n.startswith('NPCore-Ozon/') for n in z.namelist())
        assert 'code' not in z.read('NPCore-Ozon/manifest.json').decode()

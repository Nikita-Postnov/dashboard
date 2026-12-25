"""Two accounts with identical checklist names must never affect each other."""
import concurrent.futures
import json
import sqlite3
import time
import threading

import pytest

import dashboard as D
from fastapi.testclient import TestClient
from test_isolation_audit import env, O, X, SECRET  # noqa: F401


@pytest.fixture
def checks(env, monkeypatch):
    paths = {'_CHECKS_PATH': 'checks.json', '_CHECKS_KIND_PATH': 'checks_kind.json'}
    for key, name in paths.items():
        monkeypatch.setattr(D, key, str(env.tmp / name))
    (env.tmp / 'checks.json').write_text(json.dumps({
        str(O): {'Same': [{'t': SECRET}], 'Owner only': []},
        str(X): {'Same': [{'t': 'mine'}]}}))
    # Flat legacy metadata is the owner's; numeric names must not become UIDs.
    (env.tmp / 'checks_kind.json').write_text(json.dumps({'Same': 'general', str(X): 'general'}))
    (env.tmp / 'tpl.json').write_text(json.dumps({'rem': [1], 'check': ['Same']}))
    return env


def item(call, uid):
    status, rows = call(uid, 'GET', '/api/checks')
    assert status == 200
    return next(row for row in rows if row['name'] == 'Same')


def test_same_name_kind_is_private_and_survives_reload(checks):
    assert item(checks, O)['kind'] == 'general'
    assert item(checks, X)['kind'] == 'sport'
    assert checks(X, 'POST', '/api/checks/set_kind', {'name': 'Same', 'kind': 'general', 'uid': O})[1]['ok']
    assert checks(O, 'POST', '/api/checks/set_kind', {'name': 'Same', 'kind': 'sport'})[1]['ok']
    assert item(checks, X)['kind'] == 'general'
    assert item(checks, O)['kind'] == 'sport'
    saved = json.loads((checks.tmp / 'checks_kind.json').read_text())
    assert saved['_version'] == 2
    assert saved['users'][str(O)][str(X)] == 'general'
    assert saved['users'][str(X)] == {'Same': 'general'}


@pytest.mark.parametrize('route,body', [
    ('/api/checks/set_kind', {'name': 'Owner only', 'kind': 'general'}),
    ('/api/template/toggle', {'type': 'check', 'key': 'Owner only'}),
])
def test_metadata_writes_require_own_list(checks, route, body):
    before = {name: (checks.tmp / name).read_bytes() for name in ('checks_kind.json', 'tpl.json')}
    assert checks(X, 'POST', route, body)[1]['ok'] is False
    assert before == {name: (checks.tmp / name).read_bytes() for name in before}


def test_same_name_templates_are_private_preserving_owner_legacy(checks):
    assert item(checks, O)['tpl'] is True
    assert item(checks, X)['tpl'] is False
    assert checks(X, 'POST', '/api/template/toggle', {'type': 'check', 'key': 'Same'})[1]['tpl'] is True
    assert checks(O, 'POST', '/api/template/toggle', {'type': 'check', 'key': 'Same'})[1]['tpl'] is False
    assert item(checks, X)['tpl'] is True
    assert item(checks, O)['tpl'] is False
    assert checks(X, 'POST', '/api/template/toggle', {'type': 'rem', 'key': 1})[1]['ok'] is False
    assert json.loads((checks.tmp / 'tpl.json').read_text())['rem'] == [1]


def test_rename_changes_only_own_reminder_references(checks):
    with sqlite3.connect(checks.db) as connection:
        connection.execute('UPDATE reminders SET checklist=?', (json.dumps({'cl_ref': 'Same'}),))
        connection.execute('INSERT INTO reminders(chat_id,user_id,text,kind,next_run_utc_ts,created_at_utc_ts,checklist) '
                           'VALUES(?,?,?,?,?,?,?)', (X, X, 'mine', 'once', int(time.time()) + 1000,
                           int(time.time()), json.dumps({'cl_ref': 'Same'})))
    assert checks(X, 'POST', '/api/checks/rename', {'old': 'Same', 'new': 'Renamed', 'user_id': O})[1]['ok']
    with sqlite3.connect(checks.db) as connection:
        rows = {uid: json.loads(cl)['cl_ref'] for uid, cl in connection.execute('SELECT user_id,checklist FROM reminders')}
    assert rows == {O: 'Same', X: 'Renamed'}
    saved = json.loads((checks.tmp / 'checks.json').read_text())
    assert 'Same' in saved[str(O)] and 'Renamed' not in saved[str(O)]


def test_corrupt_metadata_does_not_overwrite_existing_file(checks):
    path = checks.tmp / 'checks_kind.json'
    path.write_bytes(b'{broken')
    status, result = checks(X, 'POST', '/api/checks/set_kind', {'name': 'Same', 'kind': 'general'})
    assert status == 503 and result['ok'] is False
    assert path.read_bytes() == b'{broken'


@pytest.mark.parametrize('path,route,body,writer', [
    ('checks.json', '/api/checks/add', {'name': 'Same', 'text': 'new item'}, '_write_checks'),
    ('tpl.json', '/api/template/toggle', {'type': 'check', 'key': 'Same'}, '_tpl_save'),
    ('orders.json', '/api/orders/add', {'name': 'New', 'text': 'new item'}, '_write_orders'),
])
def test_simultaneous_writes_cannot_erase_other_account(checks, monkeypatch, path, route, body, writer):
    barrier = threading.Barrier(2, timeout=10)
    original = getattr(D, writer)
    def commit(*args):
        barrier.wait()
        return original(*args)
    monkeypatch.setattr(D, writer, commit)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda uid: (uid, checks(uid, 'POST', route, body)), (O, X)))
    assert sorted(result[0] for _, result in results) == [200, 409]
    # The rejected writer recomputes its snapshot on retry instead of overwriting.
    monkeypatch.setattr(D, writer, original)
    uid = next(uid for uid, result in results if result[0] == 409)
    assert checks(uid, 'POST', route, body)[1]['ok']
    data = json.loads((checks.tmp / path).read_text())
    if path == 'tpl.json':
        assert data['check'] == [] and data['_users'][str(X)]['check'] == ['Same']
    else:
        assert str(O) in data and str(X) in data
        if path == 'checks.json':
            assert data[str(O)]['Same'][0]['t'] == SECRET
            assert data[str(X)]['Same'][0]['t'] == 'mine'
        for uid in (O, X):
            assert any(row['t'] == 'new item' for row in data[str(uid)][body['name']])


@pytest.mark.parametrize('name,route,body', [
    ('checks.json', '/api/checks/add', {'name': 'Same', 'text': 'new'}),
    ('orders.json', '/api/orders/add', {'name': 'New', 'text': 'new'}),
    ('tpl.json', '/api/template/toggle', {'type': 'check', 'key': 'Same'}),
])
def test_unreadable_shared_file_is_not_replaced(checks, name, route, body):
    path = checks.tmp / name
    path.write_bytes(b'{broken')
    assert checks(X, 'POST', route, body)[0] == 503
    assert path.read_bytes() == b'{broken'


def test_parallel_requests_keep_user_context(checks):
    def read(uid):
        return uid, checks(uid, 'GET', '/api/notes')[1]
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(read, [O, X] * 15))
    for uid, rows in results:
        text = json.dumps(rows, ensure_ascii=False)
        assert (SECRET in text) == (uid == O)


@pytest.mark.parametrize('method,path', [
    ('GET', '/api/vault/meta'), ('GET', '/api/vault/items'),
    ('POST', '/api/vault/item'), ('GET', '/api/storage/list'),
    ('GET', '/api/storage/raw?path=secret.txt'), ('POST', '/api/storage/upload'),
    ('DELETE', '/api/storage/delete?path=secret.txt'), ('GET', '/api/storage/yandex/status'),
])
def test_private_storage_and_vault_reject_other_registered_account(checks, method, path):
    assert checks(X, method, path, {} if method == 'POST' else None)[0] == 403


def test_all_private_api_routes_reject_unsigned_requests(checks):
    # НП: Заставка мемов — общедоступный статический ресурс без данных пользователя.
    public = ('/api/health', '/api/demo/shop', '/api/achievements', '/api/leaderboard', '/api/nprunner/')
    import android_widget
    import browser_watch
    import desk_link
    import android_app_api
    for route in D.app.routes:
        if (not route.path.startswith('/api/') or route.path.startswith(public)
                or route.path == '/api/memes/intro-image'):
            continue
        path = route.path
        for parameter in getattr(route, 'param_convertors', {}):
            path = path.replace('{' + parameter + '}', '1')
        for method in route.methods:
            if (android_widget.native_route(method, path) or browser_watch.native_route(method, path)
                    or desk_link.native_route(method, path) or android_app_api.native_route(method, path)):
                continue  # These routes have scoped-token authentication tests.
            with TestClient(D.app) as client:
                assert client.request(method, path, json={}).status_code == 403, (method, path)

"""Production routes and auth middleware against a temporary shared SQLite DB."""
import ast
import asyncio
import contextvars
import importlib.util
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient


@pytest.fixture
def api(tmp_path, monkeypatch):
    bot_dir = os.environ.get('NPCORE_BOT_DIR')
    candidates = ([Path(bot_dir) / 'shared_core.py'] if bot_dir else [
        Path(__file__).parent.parent / 'telegram-bot/shared_core.py',
        Path(__file__).with_name('qa_bot_snapshot') / 'shared_core.py',
    ])
    path = next((p for p in candidates if p.is_file()), None)
    assert path, 'shared_core.py is required alongside dashboard'
    spec = importlib.util.spec_from_file_location('personal_reminder_api_core', path)
    core = importlib.util.module_from_spec(spec); spec.loader.exec_module(core)
    core.DB_PATH, core.USERS_PATH = tmp_path / 'db.sqlite', tmp_path / 'users.json'
    core.USERS_PATH.write_text(json.dumps({str(u): {'name': str(u)} for u in (1, 2, 3, 4)}))
    core._now = lambda: 1000.
    core.init_db()
    lid = core.create_list(1, 'Продукты')
    core.invite(lid, 1, 2); core.respond_invite(lid, 2, True)
    core.invite(lid, 1, 4)
    item, done = core.add_items(lid, 1, ['Хлеб', 'Чай'])
    core.set_done(done, 1, True)
    app = FastAPI()
    monkeypatch.setitem(sys.modules, 'android_widget', SimpleNamespace(native_route=lambda *_: False))
    import android_app_api
    ns = {'android_app_api': android_app_api, 'app': app, 'Request': Request, 'HTTPException': HTTPException, 'JSONResponse': JSONResponse,
          'asyncio': asyncio, '_shared': lambda: core,
          'browser_watch': SimpleNamespace(native_route=lambda *_: False),
          '_ADMIN_USER_ID': 1, '_VK_ADMIN_ID': 10, '_REQ_UID': contextvars.ContextVar('reminder_uid'),
          '_OWNER_ONLY_PREFIXES': ('/api/system',), '_verify_init_data': lambda s: {'one': 1, 'two': 2, 'three': 3, 'four': 4}.get(s),
          '_gate_uid_ok': lambda u: u in (1, 2, 3, 4), '_verify_vk_sign': lambda _: None}
    names = {'_admin_gate', '_shared_uid', '_shared_call', 'api_shared_personal_reminders',
             'api_shared_personal_reminder_update', 'api_shared_personal_reminder_create', 'api_shared_personal_reminder_cancel', 'api_shared_remind_all'}
    tree = ast.parse((Path(__file__).parent / 'dashboard.py').read_text())
    nodes = [n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name in names]
    exec(compile(ast.Module(body=nodes, type_ignores=[]), 'dashboard.py', 'exec'), ns)
    with TestClient(app) as client:
        yield client, core, lid, item


def signed(user):
    return {'X-Telegram-Init-Data': user}


def payload(**kw):
    return dict(due_at=1100, request_id='a'*32, text='Напомнить мне', **kw)


def test_personal_routes_use_verified_identity_and_hide_other_members(api):
    client, core, lid, item = api
    url = f'/api/shared/{lid}/reminders'
    rev = core.list_rev(lid, 1)
    body = payload(uid=1, to_uid=1, item_id=item)
    r = client.post(url, json=body, headers=signed('two')).json()
    assert r['ok'] and r['changed']
    own = client.get(url, headers=signed('two'))
    assert own.headers['cache-control'] == 'no-store'
    assert [x['id'] for x in own.json()['reminders']] == [r['id']]
    assert [x['id'] for x in own.json()['items']] == [item]
    assert client.get(url, headers=signed('one')).json()['reminders'] == []
    assert not client.delete(url + '/' + str(r['id']), headers=signed('one')).json()['ok']
    assert client.post(url, json=body, headers=signed('two')).json() == dict(r, changed=False)
    assert core.list_rev(lid, 1) == rev
    assert 'reminders' not in core.list_detail(lid, 1)
    result = client.delete(url + '/' + str(r['id']), headers=signed('two')).json()
    assert result == {'ok': True, 'changed': True}
    assert client.delete(url + '/' + str(r['id']), headers=signed('two')).json() == {'ok': True, 'changed': False}


@pytest.mark.parametrize('headers', [{}, {'Authorization': 'Bearer widget-token'}, signed('three'), signed('four'), signed('invalid')])
def test_unsigned_stranger_and_unaccepted_members_cannot_access(api, headers):
    client, core, lid, item = api
    url = f'/api/shared/{lid}/reminders'
    assert client.get(url, headers=headers).status_code == 403
    assert client.post(url, headers=headers, json=payload()).status_code == 403
    assert client.delete(url + '/1', headers=headers).status_code == 403
    assert core.personal_reminders(lid, 1) == []


@pytest.mark.parametrize('body', [{}, {'due_at': False, 'request_id': 'a'*32},
                                {'due_at': 999, 'request_id': 'a'*32},
                                {'due_at': 1100, 'request_id': 'short'},
                                {'due_at': 1100, 'request_id': 'a'*32, 'item_id': 999}])
def test_invalid_payload_cannot_create_reminder(api, body):
    client, core, lid, item = api
    response = client.post(f'/api/shared/{lid}/reminders', json=body, headers=signed('two'))
    assert response.status_code == 200 and not response.json()['ok']
    assert core.personal_reminders(lid, 2) == []


def test_nonce_conflict_and_wrong_list_cancel_do_not_change_record(api):
    client, core, lid, item = api
    url = f'/api/shared/{lid}/reminders'
    r = client.post(url, json=payload(), headers=signed('two')).json()
    body = payload(); body['due_at'] = 1200
    assert client.post(url, json=body, headers=signed('two')).json()['conflict']
    other = core.create_list(2, 'Другой')
    assert not client.delete(f'/api/shared/{other}/reminders/{r["id"]}', headers=signed('two')).json()['ok']
    assert len(core.personal_reminders(lid, 2)) == 1


def test_all_reminder_uses_signed_author_and_server_recipient_set(api):
    client, core, lid, item = api
    url = f'/api/shared/{lid}/remind-all'
    body = {'request_id': 'b'*32, 'uid': 1, 'recipients': [3, 4]}
    result = client.post(url, json=body, headers=signed('two')).json()
    assert result == {'ok': True, 'recipients': 2, 'changed': True}
    assert client.post(url, json=body, headers=signed('two')).json() == dict(result, changed=False)
    with core._connect() as db:
        assert db.execute('SELECT uid FROM shared_broadcasts').fetchone()[0] == 2
        assert {r[0] for r in db.execute("SELECT to_uid FROM shared_deliveries WHERE kind='broadcast'")} == {1, 2}
    assert not client.post(url, json={'request_id':'c'*32}, headers=signed('one')).json()['ok']


@pytest.mark.parametrize('headers', [{}, {'Authorization': 'Bearer widget-token'}, signed('three'), signed('four')])
def test_only_signed_active_members_can_remind_all(api, headers):
    client, core, lid, item = api
    response = client.post(f'/api/shared/{lid}/remind-all', json={'request_id':'b'*32}, headers=headers)
    assert response.status_code == 403
    with core._connect() as db: assert db.execute('SELECT count(*) FROM shared_broadcasts').fetchone()[0] == 0


def test_update_uses_author_and_checks_original_values(api):
    client, core, lid, item = api
    url = f'/api/shared/{lid}/reminders'
    rid = client.post(url, json=payload(item_id=item), headers=signed('two')).json()['id']
    body = dict(due_at=1200, text='Правка', item_id=None,
                expected={'due_at':1100,'text':'Напомнить мне','item_id':item})
    assert client.patch(f'{url}/{rid}', json=body, headers=signed('one')).json()['ok'] is False
    result = client.patch(f'{url}/{rid}', json=body, headers=signed('two')).json()
    assert result['ok'] and result['changed']
    assert client.patch(f'{url}/{rid}', json=body, headers=signed('two')).json()['changed'] is False
    body['text'] = 'Устаревшая правка'
    assert client.patch(f'{url}/{rid}', json=body, headers=signed('two')).json()['conflict']
    own = core.lists_for(2)['lists'][0]['personal_reminder_summary']
    assert own[0]['text'] == 'Правка'
    assert core.lists_for(1)['lists'][0]['personal_reminder_summary'] == []
    client.delete(f'{url}/{rid}', headers=signed('two'))
    assert core.list_detail(lid, 2)['personal_reminder_summary'] == []

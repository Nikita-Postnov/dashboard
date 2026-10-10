# ruff: noqa: F811
"""Transactional invalidations from either writer; no real FCM credentials/network."""
import json
import sqlite3
import time
from types import SimpleNamespace

import pytest

import dashboard as D
import widget_push as P
from test_android_widget import (
    connect,
    tg,
    widget,  # noqa: F401 -- registers the shared pytest fixture
)

TOKEN = 'fixture-fcm-registration-token-123456'


class FakeSender:
    def __init__(self, action=None):
        self.calls = []
        self.action = action
    def configured(self):
        return True
    def send(self, token, device, revision):
        self.calls.append((token, device, revision))
        if self.action:
            self.action()


def setup(widget, sender=None):
    client, core, first, second = widget
    auth, device, _ = connect(client, first)
    reply = client.post('/api/widget/push', headers=auth, json={'token': TOKEN})
    assert reply.status_code == 200, reply.text
    assert reply.json()['device_id'] == device['device_id']
    worker = P.Dispatcher(lambda: core, lambda uid: D._gate_uid_ok(uid), sender or FakeSender())
    return client, core, first, second, auth, device, worker


def queue(core):
    with core._connect() as db:
        return [dict(r) for r in db.execute('SELECT * FROM widget_push_outbox')]


def test_registration_is_scoped_and_exact(widget):
    client, core, _first, second, auth, device, worker = setup(widget)
    assert not client.post('/api/widget/push', headers=auth, json={'token': TOKEN}).json()['push_available']
    for path in ('/api/widget/push/extra', '/api/widget/push.bak'):
        assert client.post(path, headers=auth, json={'token': TOKEN}).status_code == 403
    assert client.get('/api/widget/push', headers=auth).status_code == 403
    assert client.post('/api/widget/push', json={'token': TOKEN}).status_code == 401
    for value in (None, '', '!invalid'*10, 123, [], {}, 'x'*4097):
        assert client.post('/api/widget/push', headers=auth, json={'token': value}).status_code == 422
    assert client.post('/api/widget/push', headers=auth,
                       json={'token': TOKEN, 'device_id': 'other', 'list_id': second}).status_code == 200
    with core._connect() as db:
        assert db.execute('SELECT device,token FROM widget_push_tokens').fetchall()[0]['device'] == device['device_id']
    assert worker.step() and not queue(core)
    assert len(worker.sender.calls) == 1


@pytest.mark.parametrize('configured', [False, True])
def test_registration_reports_configuration_without_background_delivery(widget, tmp_path, monkeypatch, configured):
    client, core, first, _ = widget
    path = tmp_path / 'synthetic-firebase.json'
    if configured:
        path.write_text('{}')
    sender = P.Sender(path)
    monkeypatch.setattr(D.app.state.widget_push, 'sender', sender)
    calls = []
    monkeypatch.setattr(sender, 'send', lambda *args: calls.append(args))
    auth, _, _ = connect(client, first)
    reply = client.post('/api/widget/push', headers=auth, json={'token': TOKEN})
    assert reply.status_code == 200
    assert reply.json()['push_available'] is configured
    assert D.app.state.widget_push.thread is None
    assert len(queue(core)) == 1
    assert calls == []


def test_changes_from_api_and_independent_bot_transaction_coalesce(widget):
    client, core, first, second, auth, device, worker = setup(widget)
    worker.step()
    item = client.get('/api/widget/list', headers=auth).json()['items'][0]
    assert client.post(f"/api/widget/items/{item['id']}", headers=auth,
                       json={'done': True, 'version': item['version']}).status_code == 200
    assert len(queue(core)) == 1
    core.add_items(second, 111, ['Other change'])
    previous = queue(core)[0]['revision']
    with sqlite3.connect(core.DB_PATH) as db:
        # Independent connection, as used by telegram-bot. Trigger is persisted in SQLite.
        db.execute('UPDATE shared_lists SET rev=rev+1 WHERE id=?', (first,))
    assert queue(core)[0]['revision'] == previous + 1
    try:
        with sqlite3.connect(core.DB_PATH) as db:
            db.execute('UPDATE shared_lists SET rev=rev+1 WHERE id=?', (first,))
            raise RuntimeError('rollback')
    except RuntimeError:
        pass
    assert queue(core)[0]['revision'] == previous + 1
    restarted = P.Dispatcher(lambda: core, lambda uid: True, FakeSender())
    assert restarted.step()
    assert restarted.sender.calls == [(TOKEN, device['device_id'], previous+1)]
    assert not queue(core)


def test_all_item_changes_and_title_are_captured(widget):
    _, core, first, _, _, _, worker = setup(widget)
    worker.step()
    core.add_items(first, 111, ['Новое'])
    item = core.list_detail(first, 111)['items'][0]
    core.edit_item(item['id'], 111, 'Изменено', item['version'])
    core.delete_item(item['id'], 111)
    revision = queue(core)[0]['revision']
    assert worker.step() and worker.sender.calls[-1][-1] == revision


def test_change_during_delivery_is_not_erased(widget):
    _, core, first, _, _, _, worker = setup(widget)
    old = queue(core)[0]['revision']
    worker.sender.action = lambda: core.add_items(first, 111, ['While sending'])
    assert worker.step()
    assert queue(core)[0]['revision'] > old
    worker.sender.action = None
    assert worker.step() and not queue(core)
    assert len(worker.sender.calls) == 2


def test_token_rotation_during_delivery_preserves_new_channel(widget):
    client, core, _, _, auth, _, worker = setup(widget)
    replacement = TOKEN + '-rotated'
    worker.sender.action = lambda: client.post('/api/widget/push', headers=auth, json={'token': replacement})
    assert worker.step() and len(queue(core)) == 1
    worker.sender.action = None
    assert worker.step() and worker.sender.calls[-1][0] == replacement
    assert not queue(core)


def test_retry_backoff_and_expired_fcm_keeps_manual_access(widget, caplog):
    client, core, _, _, auth, _, worker = setup(widget)
    def fail():
        raise RuntimeError(TOKEN)
    worker.sender.action = fail
    assert worker.step()
    row = queue(core)[0]
    assert row['attempts'] == 1 and row['next_try'] > time.time() + 10
    assert not worker.step() and TOKEN not in caplog.text
    with core._connect() as db:
        db.execute('UPDATE widget_push_outbox SET next_try=0')
    def unregistered():
        raise P.FCMError('UNREGISTERED')
    worker.sender.action = unregistered
    assert worker.step() and not queue(core)
    with core._connect() as db:
        assert not db.execute('SELECT * FROM widget_push_tokens').fetchall()
    assert client.get('/api/widget/list', headers=auth).status_code == 200


@pytest.mark.parametrize('reason', ['revoke', 'expire', 'gate', 'archive', 'kick'])
def test_access_removed_before_delivery_never_sends(widget, monkeypatch, reason):
    client, core, first, _, _auth, device, worker = setup(widget)
    if reason == 'revoke':
        client.delete('/api/widget/devices/'+device['device_id'], headers=tg())
    elif reason == 'expire':
        with core._connect() as db:
            db.execute('UPDATE widget_devices SET expires=0')
    elif reason == 'gate':
        monkeypatch.setattr(D, '_gate_uid_ok', lambda uid: False)
    elif reason == 'archive':
        core.archive_list(first, 111)
    else:
        core.invite(first, 111, 222); core.respond_invite(first, 222, True)
        member, _, _ = connect(client, first, 222)
        client.post('/api/widget/push', headers=member, json={'token': TOKEN+'member'})
        worker.step()  # Drain owner's event, which remains valid.
        worker.sender.calls.clear()
        core.remove_member(first, 111, 222)
        # Owner also got membership event; remove it so we exercise only kicked member.
        with core._connect() as db:
            db.execute('DELETE FROM widget_push_outbox WHERE device=?', (device['device_id'],))
    assert worker.step() and not worker.sender.calls and not queue(core)


def test_fcm_payload_is_only_invalidation_and_handles_401(tmp_path, monkeypatch):
    import requests
    path = tmp_path/'private.json'; path.write_text('{}')
    sender = P.Sender(path)
    stat = path.stat(); sender.stamp = (stat.st_ino, stat.st_mtime_ns)
    sender.credentials = SimpleNamespace(valid=True, token='fixture-oauth')
    calls = []
    def post(url, **kwargs):
        calls.append((url, kwargs))
        return SimpleNamespace(status_code=200)
    monkeypatch.setattr(requests, 'post', post)
    sender.send(TOKEN, 'device-id', 8)
    url, request = calls[0]
    assert url == 'https://fcm.googleapis.com/v1/projects/npcore-f72cf/messages:send'
    message = request['json']['message']
    assert message['data'] == {'event': 'list_changed', 'device': 'device-id', 'revision': '8'}
    assert message['android']['priority'] == 'NORMAL'
    assert 'notification' not in message
    assert request['timeout'] == (5, 15)
    monkeypatch.setattr(requests, 'post', lambda *a, **kw: SimpleNamespace(status_code=401, json=dict))
    with pytest.raises(P.FCMError): sender.send(TOKEN, 'device-id', 8)
    assert sender.credentials is None


@pytest.mark.parametrize('info', [ {'project_id':'other'}, {'project_id':P.PROJECT, 'type':'service_account',
                                  'token_uri':'https://evil.invalid/token'} ])
def test_wrong_server_configuration_never_sends(tmp_path, info):
    path = tmp_path/'private.json'; path.write_text(json.dumps(info))
    with pytest.raises(ValueError): P.Sender(path).send(TOKEN, 'device', 1)


def test_unconfigured_sender_leaves_durable_queue(widget, tmp_path):
    _, core, _, _, _, _, worker = setup(widget)
    worker.sender = P.Sender(tmp_path/'missing.json')
    assert not worker.step() and len(queue(core)) == 1

"""Task order uses real authenticated requests and preserves record data."""
import copy
import json

import pytest
import dashboard as D
from test_creation_attachments import attachment_client  # noqa: F401


@pytest.fixture
def tasks(attachment_client):  # noqa: F811
    client, _, path, *_ = attachment_client
    data = {'111': {'default': [
        {'id': 1, 'text': 'Позвонить папе', 'done': False, 'priority': 'high',
         'attachments': [{'name': 'file.png'}], 'deadline_at': 1800000000},
        {'id': 2, 'text': 'Готовая', 'done': True}],
        'Работа': [{'id': 3, 'text': 'Отчет', 'done': False}]},
        '333': {'default': [{'id': 1, 'text': 'Чужая', 'position': 70}]}}
    path.write_text(json.dumps(data, ensure_ascii=False))
    return client, path, data


def snapshot(client):
    return D._todo_order_snapshot(client.get('/api/todos').json())


def move(client, ids, expected=None):
    return client.put('/api/todos/order', json={'ids': ids, 'expected': expected if expected is not None else snapshot(client)})


def test_order_survives_reload_and_edit_without_changing_lists_or_content(tasks):
    client, path, before = tasks
    assert move(client, [1, 3, 2]).json() == {'ok': True}
    saved = json.loads(path.read_text())
    assert saved['333'] == before['333']
    for name, values in before['111'].items():
        for old, current in zip(values, saved['111'][name]):
            assert {k: v for k, v in current.items() if k != 'position'} == old
    assert {x['id']: x['position'] for x in client.get('/api/todos').json()} == {1: 0, 3: 1, 2: 2}
    expected = snapshot(client)
    assert client.put('/api/todos/1', json={'text': 'Позвонить сегодня', 'list': 'default'}).json()['ok']
    # A concurrent text edit is harmless; order changes preserve its new text.
    assert move(client, [3, 1, 2], expected).status_code == 200
    assert client.get('/api/todos').json()[0]['text'] == 'Позвонить сегодня'
    assert move(client, [1, 3, 2], expected).status_code == 409


@pytest.mark.parametrize('ids', [[], [1, 1, 2], [1, 2], [1, 3, 2, 99], [True, 3, 2], ['1', 3, 2], [2, 1, 3]])
def test_invalid_or_incomplete_order_never_writes(tasks, ids):
    client, path, _ = tasks
    before = path.read_bytes()
    assert move(client, ids).status_code in (409, 422)
    assert path.read_bytes() == before


@pytest.mark.parametrize('change', ['done', 'list', 'add', 'delete', 'duplicate'])
def test_stale_snapshot_or_ambiguous_ids_are_rejected(tasks, change):
    client, path, data = tasks
    expected = snapshot(client)
    if change == 'done': data['111']['default'][0]['done'] = True
    elif change == 'list': data['111']['Работа'].append(data['111']['default'].pop(0))
    elif change == 'add': data['111']['default'].append({'id': 4, 'text': 'Новая'})
    elif change == 'delete': data['111']['default'].pop(0)
    else: data['111']['default'].append(copy.deepcopy(data['111']['default'][0]))
    path.write_text(json.dumps(data));before = path.read_bytes()
    assert move(client, [1, 3, 2], expected).status_code == 409
    assert path.read_bytes() == before


def test_identity_and_authentication_do_not_leak_or_modify_another_user(tasks):
    client, path, _ = tasks
    expected = snapshot(client);before = path.read_bytes()
    client.headers['X-Telegram-Init-Data'] = 'uid:333'
    assert move(client, [1, 3, 2], expected).status_code == 409
    assert path.read_bytes() == before
    assert move(client, [1]).status_code == 200
    client.headers.clear();before = path.read_bytes()
    assert client.put('/api/todos/order', json={'ids': [1], 'expected': []}).status_code == 403
    assert path.read_bytes() == before


def test_legacy_list_migration_preserves_all_data(tasks):
    client, path, _ = tasks
    path.write_text(json.dumps({'default': [{'id': 9, 'text': 'Старая'}],
                               '333': {'default': [{'id': 1, 'text': 'Чужая'}]}}))
    client.headers['X-Telegram-Init-Data'] = f'uid:{D._ADMIN_USER_ID}'
    assert move(client, [9]).status_code == 200
    saved = json.loads(path.read_text())
    assert saved[str(D._ADMIN_USER_ID)]['default'][0]['position'] == 0
    assert saved['333']['default'][0]['text'] == 'Чужая'

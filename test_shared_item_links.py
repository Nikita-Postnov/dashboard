"""НП: Сквозные связи личных записей и пунктов общих списков."""
import json
import sqlite3
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

import dashboard as D
from test_creation_attachments import attachment_client  # noqa: F401


@pytest.fixture
def linked(attachment_client, monkeypatch, tmp_path):
    client, notes, todos, _files, database, _wakeups = attachment_client
    #НП: Базовая фикстура вложений создаёт упрощённую таблицу напоминаний.
    #НП: Добавляем поля, обязательные для API создания обычного напоминания.
    with sqlite3.connect(database) as connection:
        connection.execute('ALTER TABLE reminders ADD COLUMN interval_seconds INTEGER')
        connection.execute('ALTER TABLE reminders ADD COLUMN weekday_time_hhmm TEXT')
    #НП: Изолируем общие списки и имена участников в тестовой БД.
    monkeypatch.setattr(D, '_shared_mod', None)
    users = tmp_path / 'users.json'
    users.write_text(json.dumps({'111': {'name': 'Владелец'}, '333': {'name': 'Гость'}}), encoding='utf-8')
    shared = D._shared()
    shared.USERS_PATH = users
    list_result = client.post('/api/shared', json={'title': 'Общий список теста'}).json()
    assert list_result['ok'], list_result
    list_id = list_result['id']
    item_result = client.post(f'/api/shared/{list_id}/items', json={'text': 'Купить молоко'}).json()
    assert item_result['ok'], item_result
    item_id = item_result['ids'][0]
    note_result = client.post('/api/notes', json={'text': 'Проверить покупку'}).json()
    assert note_result['ok'], note_result
    yield client, list_id, item_id, note_result['id'], database
    monkeypatch.setattr(D, '_shared_mod', None)


def test_shared_item_candidates_link_both_ways_and_survive_text_edits(linked):
    client, lid, iid, nid, _ = linked
    items = client.get('/api/records/candidates').json()['items']
    entry = next(x for x in items if x['type'] == 'shared_item' and x['id'] == iid)
    assert entry['list_id'] == lid and entry['list_title'] == 'Общий список теста'
    assert client.post(f'/api/records/note/{nid}/links',
                       json={'type': 'shared_item', 'id': iid}).json()['ok']
    linked_note = client.get(f'/api/records/shared_item/{iid}/links').json()['items']
    assert [(i['type'], i['id']) for i in linked_note] == [('note', nid)]
    source = client.get(f'/api/records/note/{nid}/links').json()['items']
    assert source[0]['list_id'] == lid
    summary = client.get('/api/records/link-summary').json()['items']
    assert summary[f'shared_item:{iid}']['count'] == 1
    detail = client.get(f'/api/shared/{lid}').json()['items'][0]
    changed = client.patch(f'/api/shared/items/{iid}',
                           json={'text': 'Молоко 2 л', 'version': detail['version']}).json()
    assert changed['ok']
    assert client.get(f'/api/records/note/{nid}/links').json()['items'][0]['text'] == 'Молоко 2 л'
    assert client.request('DELETE', f'/api/records/note/{nid}/links',
                          json={'type': 'shared_item', 'id': iid}).json()['ok']
    assert client.get(f'/api/records/shared_item/{iid}/links').json()['items'] == []


def test_shared_item_access_is_scoped_to_active_members_and_private_links(linked):
    client, lid, iid, nid, _ = linked
    key = client.post(f'/api/records/shared_item/{iid}/prepare-link').json()['key']
    assert client.post(f'/api/records/note/{nid}/links',
                       json={'type': 'shared_item', 'id': iid, 'key': key}).json()['ok']
    client.headers['X-Telegram-Init-Data'] = 'uid:333'
    assert client.get(f'/api/records/shared_item/{iid}').status_code == 404
    assert client.post(f'/api/records/shared_item/{iid}/prepare-link').status_code == 404
    assert all(x['type'] != 'shared_item' for x in client.get('/api/records/candidates').json()['items'])
    client.headers['X-Telegram-Init-Data'] = 'uid:111'
    assert client.post(f'/api/shared/{lid}/invite', json={'uid': 333}).json()['ok']
    client.headers['X-Telegram-Init-Data'] = 'uid:333'
    assert client.get(f'/api/records/shared_item/{iid}').status_code == 404
    assert client.post(f'/api/shared/{lid}/respond', json={'accept': True}).json()['ok']
    assert client.get(f'/api/records/shared_item/{iid}').json()['ok']
    assert client.get(f'/api/records/shared_item/{iid}/links').json()['items'] == []
    #НП: Чужие личные связи не раскрываются даже участникам общего списка.
    client.headers['X-Telegram-Init-Data'] = 'uid:111'
    assert client.get(f'/api/records/shared_item/{iid}/links').json()['items'][0]['id'] == nid


def test_reminder_linked_to_shared_item_and_deleted_item_never_reused(linked):
    client, lid, iid, _nid, database = linked
    key = client.post(f'/api/records/shared_item/{iid}/prepare-link').json()['key']
    when = (datetime.now(ZoneInfo('Europe/Moscow')) + timedelta(hours=1)).strftime('%Y-%m-%dT%H:%M')
    result = client.post('/api/reminders', json={
        'text': 'Купить молоко', 'datetime': when,
        'link_to': {'type': 'shared_item', 'id': iid, 'key': key},
    }).json()
    assert result['ok'], result
    linked = client.get(f'/api/records/shared_item/{iid}/links').json()['items']
    assert [(x['type'], x['id']) for x in linked] == [('reminder', result['id'])]
    assert client.delete(f'/api/shared/items/{iid}').json()['ok']
    assert client.get(f'/api/records/shared_item/{iid}').status_code == 404
    assert client.get(f'/api/records/reminder/{result["id"]}/links').json()['items'] == []
    added = client.post(f'/api/shared/{lid}/items', json={'text': 'Новая покупка'}).json()
    assert added['ids'][0] != iid
    #НП: Удалённый источник возвращает HTTP 404 с detail, а не JSON ok=false.
    invalid = client.post('/api/reminders', json={
        'text': 'Несуществующая покупка', 'datetime': when,
        'link_to': {'type': 'shared_item', 'id': iid, 'key': key},
    })
    assert invalid.status_code == 404
    assert invalid.json()['detail'] == 'Запись удалена или недоступна'
    #НП: Отказ создать связь не должен создавать второе напоминание.
    with sqlite3.connect(database) as connection:
        assert connection.execute('SELECT count(*) FROM reminders').fetchone()[0] == 1

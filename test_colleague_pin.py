"""Pin/unpin colleagues without changing unrelated data or identities."""
import sqlite3
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

import colleagues


@pytest.fixture
def contacts(tmp_path):
    app = FastAPI()
    def identity(request):
        user = request.headers.get('x-test-user')
        if user not in ('1', '2'):
            raise HTTPException(403, 'Нет пользователя')
        return int(user)
    colleagues.register(app, lambda: str(tmp_path / 'db.sqlite'), identity)
    with TestClient(app) as client:
        yield client


OWNER = {'x-test-user': '1'}
OTHER = {'x-test-user': '2'}


def _add(client, name, *, headers=OWNER):
    result = client.post('/api/colleagues', json={'name': name}, headers=headers)
    assert result.status_code == 200
    return result.json()['id']


def _list(client, *, headers=OWNER):
    response = client.get('/api/colleagues', headers=headers)
    assert response.status_code == 200
    assert response.headers['cache-control'] == 'no-store'
    return response.json()['items']


def test_pinned_contacts_sort_first_and_persist_across_reads(contacts):
    client = contacts
    anna, vera, zoe = (_add(client, name) for name in ('Анна', 'Вера', 'Яна'))
    assert [(row['id'], row['pinned']) for row in _list(client)] == [
        (anna, False), (vera, False), (zoe, False)]
    response = client.patch(f'/api/colleagues/{zoe}/pin',
                            json={'version': 1, 'pinned': True}, headers=OWNER)
    assert response.status_code == 200
    assert response.json() == {'ok': True, 'pinned': True, 'version': 2}
    assert [(row['name'], row['pinned']) for row in _list(client)] == [
        ('Яна', True), ('Анна', False), ('Вера', False)]
    assert _list(client)[0]['version'] == 2

    # Ordinary edits preserve pin status.
    change = client.put(f'/api/colleagues/{zoe}',
                        json={'version': 2, 'name': 'Яна А.',
                              'position': 'QA', 'contact': '', 'notes': ''},
                        headers=OWNER)
    assert change.status_code == 200
    assert _list(client)[0]['name'] == 'Яна А.'
    assert _list(client)[0]['pinned'] is True

    unpin = client.patch(f'/api/colleagues/{zoe}/pin',
                         json={'version': 3, 'pinned': False}, headers=OWNER)
    assert unpin.status_code == 200
    assert [(row['name'], row['pinned']) for row in _list(client)] == [
        ('Анна', False), ('Вера', False), ('Яна А.', False)]


def test_pin_scoped_to_owner_and_stale_versions_rejected(contacts):
    client = contacts
    rid = _add(client, 'Коллега 1')
    url = f'/api/colleagues/{rid}/pin'
    assert client.patch(url, json={'version': 1, 'pinned': True}, headers=OTHER).status_code == 404
    assert client.patch(url, json={'version': 1, 'pinned': True}).status_code == 403
    assert _list(client, headers=OTHER) == []
    assert client.patch(url, json={'version': 1, 'pinned': True}, headers=OWNER).status_code == 200
    assert client.patch(url, json={'version': 1, 'pinned': False}, headers=OWNER).status_code == 409
    assert _list(client)[0]['pinned'] is True
    assert _list(client)[0]['version'] == 2


@pytest.mark.parametrize('payload', [
    {}, {'pinned': True}, {'version': 1}, {'version': True, 'pinned': True},
    {'version': 1, 'pinned': 1}, {'version': 1, 'pinned': 'true'},
    {'version': 0, 'pinned': True}, {'version': -1, 'pinned': True},
])
def test_invalid_pin_payload_does_not_mutate(contacts, payload):
    client = contacts
    rid = _add(client, 'QA')
    response = client.patch(f'/api/colleagues/{rid}/pin', json=payload, headers=OWNER)
    assert response.status_code == 422
    assert _list(client)[0]['pinned'] is False
    assert _list(client)[0]['version'] == 1


def test_legacy_contacts_migrated_in_place_and_idempotent(tmp_path):
    from colleagues import connect
    path = str(tmp_path / 'legacy.sqlite')
    with sqlite3.connect(path) as db:
        db.execute('CREATE TABLE colleague_contacts ('
                   'id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, '
                   'name TEXT NOT NULL, position TEXT NOT NULL, contact TEXT NOT NULL, '
                   'notes TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1)')
        db.execute('INSERT INTO colleague_contacts '
                   '(uid,name,position,contact,notes,version) '
                   "VALUES (1,'Существующий','QA','@user','важная заметка',9)")
    for _ in range(2):
        with connect(path) as db:
            row = db.execute('SELECT id,uid,name,position,contact,notes,version,pinned '
                             'FROM colleague_contacts').fetchone()
            assert dict(row) == {'id': 1, 'uid': 1, 'name': 'Существующий',
                                 'position': 'QA', 'contact': '@user',
                                 'notes': 'важная заметка', 'version': 9,
                                 'pinned': 0}


def test_concurrent_migration_does_not_drop_or_duplicate_contacts(tmp_path):
    from colleagues import connect
    path = str(tmp_path / 'concurrent.sqlite')
    with sqlite3.connect(path) as db:
        db.execute('CREATE TABLE colleague_contacts ('
                   'id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, '
                   'name TEXT NOT NULL, position TEXT NOT NULL, contact TEXT NOT NULL, '
                   'notes TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1)')
        db.execute("INSERT INTO colleague_contacts "
                   "(uid,name,position,contact,notes,version) "
                   "VALUES (1,'Существующий','','','',4)")
    def read(_):
        with connect(path) as db:
            return [(r['id'], r['version'], r['pinned']) for r in
                    db.execute('SELECT * FROM colleague_contacts')]
    with ThreadPoolExecutor(max_workers=4) as executor:
        results = list(executor.map(read, range(8)))
    assert results == [[(1, 4, 0)]] * 8


def test_manual_pin_order_persists_and_rejects_stale_or_foreign_cards(contacts):
    client = contacts
    a, b, c = (_add(client, name) for name in ('Анна', 'Борис', 'Вера'))
    foreign = _add(client, 'Чужой', headers=OTHER)
    for rid in (a, b):
        assert client.patch(f'/api/colleagues/{rid}/pin', json={'version': 1, 'pinned': True}, headers=OWNER).status_code == 200
    url = '/api/colleagues/pinned/order'
    order = [{'id': b, 'version': 2}, {'id': a, 'version': 2}]
    assert client.put(url, json={'items': order}, headers=OWNER).status_code == 200
    assert [row['id'] for row in _list(client)] == [b, a, c]
    assert client.put(url, json={'items': order}, headers=OWNER).status_code == 409
    assert client.put(url, json={'items': [{'id': foreign, 'version': 1}]}, headers=OWNER).status_code == 409
    assert [row['id'] for row in _list(client, headers=OTHER)] == [foreign]
    assert client.put(url, json={'items': [order[0], order[0]]}, headers=OWNER).status_code == 422
    assert [row['id'] for row in _list(client)] == [b, a, c]
    ver = _list(client)[0]['version']
    assert client.patch(f'/api/colleagues/{b}/pin', json={'version': ver, 'pinned': False}, headers=OWNER).status_code == 200
    assert [row['id'] for row in _list(client)] == [a, b, c]

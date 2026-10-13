"""The personal meme collection shares durable files, ownership and undo with records."""
import json

import pytest

from test_creation_attachments import attachment_client, create  # noqa: F401
from test_workspace_api import create as create_text


def test_memes_are_separate_and_owner_isolated_without_notes_limit(attachment_client):
    client, path, *_ = attachment_client
    records = [{'id': i, 'user_id': 111, 'text': f'Мем {i}', 'collection': 'memes'} for i in range(1, 81)]
    records += [{'id': 90, 'user_id': 333, 'text': 'Чужой мем', 'collection': 'memes'},
                {'id': 91, 'user_id': 111, 'text': 'Обычная заметка'}]
    path.write_text(json.dumps(records))
    mine = client.get('/api/memes').json()
    assert len(mine) == 80 and mine[0]['id'] == 80 and mine[-1]['id'] == 1
    assert [n['id'] for n in client.get('/api/notes').json()] == [91]
    other = client.get('/api/memes', headers={'X-Telegram-Init-Data': 'uid:333'}).json()
    assert [n['id'] for n in other] == [90]
    assert client.get('/api/memes', headers={'X-Telegram-Init-Data': 'invalid'}).status_code == 403
    counts = client.get('/api/counts').json()
    assert counts['notes'] == 1 and counts['memes'] == 80


def test_attachment_only_meme_is_durable_downloadable_and_retry_safe(attachment_client):
    client, path, _, directory, *_ = attachment_client
    first = create(client, collection='memes')
    assert first.status_code == 200 and first.json()['ok']
    snapshot = path.read_bytes()
    retry = create(client, collection='memes')
    assert retry.json()['id'] == first.json()['id'] and path.read_bytes() == snapshot
    item = client.get('/api/memes').json()[0]
    assert item['text'] == '' and item['collection'] == 'memes' and len(item['attachments']) == 2
    assert client.get('/api/notes').json() == []
    for att in item['attachments']:
        url = f"/api/notes/{item['id']}/attach/{att['id']}"
        assert client.get(url).status_code == 200
        assert client.get(url, headers={'X-Telegram-Init-Data': 'uid:333'}).status_code == 404
    assert list(directory.rglob('*'))


def test_plain_text_meme_and_workspace_retry_preserve_collection(attachment_client):
    client, path, *_ = attachment_client
    first = create_text(client, body={'text': 'Мой мем', 'collection': 'memes'})
    assert first.status_code == 200 and first.json()['ok']
    assert create_text(client, body={'text': 'Мой мем', 'collection': 'memes'}).json() == first.json()
    assert client.get('/api/memes').json()[0]['collection'] == 'memes'
    assert len(json.loads(path.read_text())) == 2
    assert create_text(client, body={'text': 'Мой мем'}).status_code == 409


def test_edit_duplicate_delete_and_undo_keep_meme_collection(attachment_client):
    client, path, *_ = attachment_client
    created = create(client, collection='memes').json()
    ident = created['id']
    assert client.put(f'/api/notes/{ident}', json={'text': 'Новая подпись', 'tags': []}).json()['ok']
    assert client.get('/api/memes').json()[0]['text'] == 'Новая подпись'
    copied = client.post(f'/api/notes/{ident}/duplicate').json()
    assert copied['ok']
    assert len(client.get('/api/memes').json()) == 2 and client.get('/api/notes').json() == []
    assert client.delete(f'/api/note/{ident}', headers={'X-Telegram-Init-Data': 'uid:333'}).json()['ok'] is False
    assert client.delete(f'/api/note/{ident}').json()['ok']
    assert len(client.get('/api/memes').json()) == 1
    assert client.post('/api/undo').json()['ok']
    item = next(n for n in client.get('/api/memes').json() if n['id'] == ident)
    assert item['collection'] == 'memes' and item['attachments']
    for att in item['attachments']:
        assert client.get(f"/api/notes/{ident}/attach/{att['id']}").status_code == 200


@pytest.mark.parametrize('collection', ['other', {}, 42])
def test_invalid_collection_cannot_create_a_record(attachment_client, collection):
    client, path, *_ = attachment_client
    snapshot = path.read_bytes()
    response = create(client, collection=collection)
    assert response.status_code in (200, 422) and not response.json()['ok'] and path.read_bytes() == snapshot

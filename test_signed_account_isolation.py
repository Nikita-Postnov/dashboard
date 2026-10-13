"""Real signed launches: identity comes from HMAC, never a caller's UID field."""
import json

from fastapi.testclient import TestClient
import pytest

import dashboard as D
from test_auth_signatures import keys, telegram  # noqa: F401

OWNER, OTHER = D._ADMIN_USER_ID, 333444


@pytest.fixture
def signed_accounts(monkeypatch, tmp_path):
    users = tmp_path / 'users.json'
    users.write_text(json.dumps({str(OWNER): {'role': 'owner'}, str(OTHER): {'role': 'admin'}}))
    notes = tmp_path / 'notes.json'
    notes.write_text(json.dumps([{'id': 1, 'text': 'owner secret'},
                                {'id': 2, 'text': 'other secret', 'user_id': OTHER}]))
    monkeypatch.setattr(D, '_USERS_JSON_PATH', str(users))
    monkeypatch.setattr(D, '_NOTES_PATH', str(notes))
    monkeypatch.setattr(D, '_wake_bot', lambda: None)
    def proof(uid):
        return telegram(user=json.dumps({'id': uid}))
    return TestClient(D.app), users, notes, proof


def test_signed_identity_controls_reads_and_writes_even_with_spoofed_uid(signed_accounts):
    client, _, notes, proof = signed_accounts
    headers = {'X-Telegram-Init-Data': proof(OTHER)}
    response = client.get('/api/notes?uid=' + str(OWNER), headers=headers)
    assert response.status_code == 200 and [row['text'] for row in response.json()] == ['other secret']
    response = client.post('/api/notes', headers=headers,
                           json={'text': 'new other note', 'uid': OWNER, 'user_id': OWNER})
    assert response.status_code == 200 and response.json()['ok']
    added = next(row for row in json.loads(notes.read_text()) if row['text'] == 'new other note')
    assert added['user_id'] == OTHER
    before = notes.read_bytes()
    response = client.delete('/api/notes/1', headers=headers)
    assert response.status_code in (200, 404) and not response.json().get('ok')
    assert notes.read_bytes() == before


def test_tampered_identity_and_revoked_registry_entry_cannot_reuse_launch(signed_accounts):
    client, users, notes, proof = signed_accounts
    data = proof(OTHER)
    before = notes.read_bytes()
    forged = data.replace(str(OTHER), str(OWNER))
    assert client.get('/api/notes', headers={'X-Telegram-Init-Data': forged}).status_code == 403
    assert client.get('/api/notes', headers={'X-Telegram-Init-Data': data}).status_code == 200
    users.write_text(json.dumps({str(OWNER): {'role': 'owner'}}))
    for method, route, body in [('GET', '/api/notes', None), ('POST', '/api/notes', {'text': 'forbidden'})]:
        response = client.request(method, route, headers={'X-Telegram-Init-Data': data}, json=body)
        assert response.status_code == 403 and response.headers['X-NPCore-Auth'] == 'reopen'
    assert notes.read_bytes() == before
    assert client.get('/api/notes', headers={'X-Telegram-Init-Data': proof(OWNER)}).status_code == 200


@pytest.mark.parametrize('invalid', [b'{broken', b'null', b'[]',
    json.dumps([str(OTHER)]).encode(), json.dumps({str(OTHER): None}).encode()])
def test_unreadable_registry_denies_nonowner_without_locking_out_owner(signed_accounts, invalid):
    client, users, _, proof = signed_accounts
    users.write_bytes(invalid)
    assert client.get('/api/notes', headers={'X-Telegram-Init-Data': proof(OTHER)}).status_code == 403
    assert client.get('/api/notes', headers={'X-Telegram-Init-Data': proof(OWNER)}).status_code == 200

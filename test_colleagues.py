import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
import colleagues


@pytest.fixture
def contacts(tmp_path):
    app = FastAPI()
    def identity(request):
        uid = request.headers.get('x-test-user')
        if uid not in ('1', '2'):
            raise HTTPException(403, 'Нет пользователя')
        return int(uid)
    colleagues.register(app, lambda: str(tmp_path / 'db.sqlite'), identity)
    with TestClient(app) as client:
        yield client


def test_crud_is_private_and_stale_edit_keeps_data(contacts):
    client = contacts
    one, two = {'x-test-user':'1'}, {'x-test-user':'2'}
    body = dict(name='Иван', position='Тестировщик', contact='@ivan', notes='Рабочий контакт')
    rid = client.post('/api/colleagues', json=body, headers=one).json()['id']
    assert client.get('/api/colleagues', headers=two).json()['items'] == []
    assert client.get('/api/colleagues').status_code == 403
    assert client.get('/api/colleagues', headers=one).headers['cache-control'] == 'no-store'
    url = f'/api/colleagues/{rid}'
    changed = dict(body, name='Иван Сергеевич', version=1)
    assert client.put(url, json=changed, headers=two).status_code == 404
    assert client.delete(url, headers=two).status_code == 404
    assert client.put(url, json=changed, headers=one).json()['ok']
    assert client.put(url, json=dict(body, version=1), headers=one).status_code == 409
    row = client.get('/api/colleagues', headers=one).json()['items'][0]
    assert row['name'] == 'Иван Сергеевич' and row['version'] == 2
    assert row['contact'] == '@ivan' and row['notes'] == body['notes']
    assert client.delete(url, headers=one).json()['ok']
    assert client.get('/api/colleagues', headers=one).json()['items'] == []


@pytest.mark.parametrize('body', [{}, {'name':' '}, {'name':False}, {'name':'x'*151}, {'name':'Иван','contact':[]}, {'name':'Иван','notes':'x'*2001}])
def test_invalid_contact_does_not_write(contacts, body):
    assert contacts.post('/api/colleagues', json=body, headers={'x-test-user':'1'}).status_code == 422
    assert contacts.get('/api/colleagues', headers={'x-test-user':'1'}).json()['items'] == []


from test_signed_account_isolation import signed_accounts, OWNER, OTHER
from test_auth_signatures import keys


def test_real_auth_ignores_caller_identity(signed_accounts, tmp_path, monkeypatch):
    import dashboard as D
    monkeypatch.setattr(D, 'DB_PATH', str(tmp_path / 'signed.sqlite'))
    client, _, _, proof = signed_accounts
    owner = {'X-Telegram-Init-Data': proof(OWNER)}
    other = {'X-Telegram-Init-Data': proof(OTHER)}
    rid = client.post('/api/colleagues', json={'name':'Коллега','uid':OWNER}, headers=other).json()['id']
    assert client.get('/api/colleagues?uid=' + str(OTHER), headers=owner).json()['items'] == []
    assert client.get('/api/colleagues', headers=other).json()['items'][0]['id'] == rid
    assert client.get('/api/counts', headers=owner).json()['colleagues'] == 0
    assert client.get('/api/counts?uid=' + str(OWNER), headers=other).json()['colleagues'] == 1
    assert client.delete(f'/api/colleagues/{rid}', headers=owner).status_code == 404
    assert client.get('/api/colleagues').status_code == 403

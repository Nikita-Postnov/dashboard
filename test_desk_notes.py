import importlib.util
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient


def test_desktop_note_create_scoped_to_authenticated_user(tmp_path):
    spec = importlib.util.spec_from_file_location('desk_reminders_test_notes', Path(__file__).with_name('desk_reminders.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    app = FastAPI()
    saved = []

    @app.middleware('http')
    async def fake_telegram_auth(request, call_next):
        uid = request.headers.get('X-Test-Uid')
        if uid and uid.isdecimal():
            request.state.uid = int(uid)
        return await call_next(request)

    async def done_handler(rid, request):
        return {'ok': True}

    async def create_handler(body, request):
        saved.append((request.state.uid, body))
        return {'ok': True, 'id': len(saved)}

    module.install(app, store_path=tmp_path / 'devices.db',
                   reminders_path=tmp_path / 'reminders.db', done_handler=done_handler)
    app.state.desk_note_create_handler = create_handler

    assert module.native_route('POST', '/api/desk/notes')
    assert not module.native_route('GET', '/api/desk/notes')
    with TestClient(app) as client:
        assert client.post('/api/desk/notes', json={'text': 'test'}).status_code == 401
        assert client.post('/api/desk/notes', headers={'Authorization': 'Bearer ' + 'x' * 43},
                           json={'text': 'test'}).status_code == 401

        code = client.post('/api/desk/code', headers={'X-Test-Uid': '123'}).json()['code']
        token = client.post('/api/desk/pair', json={'code': code, 'name': 'PC'}).json()['token']
        h = {'Authorization': 'Bearer ' + token}
        assert client.post('/api/desk/notes', headers=h, json={'text': ''}).status_code == 422
        assert client.post('/api/desk/notes', headers=h, json={'text': ['bad']}).status_code == 422
        assert client.post('/api/desk/notes', headers=h, json={'text': 'X' * 20001}).status_code == 413
        assert not saved

        response = client.post('/api/desk/notes', headers=h, json={'text': 'Из Николаса'})
        assert response.status_code == 200, response.text
        assert response.json() == {'ok': True, 'id': 1}
        assert saved == [(123, {'text': 'Из Николаса'})]

        del app.state.desk_note_create_handler
        assert client.post('/api/desk/notes', headers=h, json={'text': 'Не сохранять'}).status_code == 503
        assert len(saved) == 1
        app.state.desk_note_create_handler = create_handler

        assert client.post('/api/desk/revoke', headers={'X-Test-Uid': '123'}, json={'id': None}).status_code == 200
        assert client.post('/api/desk/notes', headers=h, json={'text': 'После отзыва'}).status_code == 401
        assert len(saved) == 1

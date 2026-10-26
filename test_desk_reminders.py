import sqlite3
import time
from types import SimpleNamespace

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

import desk_reminders


def test_scoped_pair_reminders_and_revoke(tmp_path):
    path = tmp_path / 'reminders.db'
    with sqlite3.connect(path) as db:
        db.execute('CREATE TABLE reminders(id INTEGER, user_id INTEGER, enabled INTEGER, next_run_utc_ts INTEGER, text TEXT)')
        now = int(time.time())
        db.executemany('INSERT INTO reminders VALUES(?,?,?,?,?)', [
            (1, 10, 1, now + 60, 'Моё'),
            (2, 11, 1, now + 60, 'Чужое'),
            (3, 10, 0, now + 60, 'Выключено')])
    app = FastAPI()

    @app.middleware('http')
    async def auth(req: Request, call_next):
        if not desk_reminders.native_route(req.method, req.url.path):
            if req.headers.get('X-Test-Uid'):
                req.state.uid = int(req.headers['X-Test-Uid'])
        return await call_next(req)

    calls = []
    async def done(rid, request):
        calls.append((rid, request.state.uid))
        return {'ok': True}
    desk_reminders.install(app, store_path=tmp_path/'links.db', reminders_path=path, done_handler=done)
    c = TestClient(app)
    owner = {'X-Test-Uid':'10'}
    assert c.post('/api/desk/code').status_code == 403
    code = c.post('/api/desk/code',headers=owner).json()['code']
    assert len(code) == 24
    assert c.post('/api/desk/pair',json={'code':'x'*24}).status_code == 403
    token = c.post('/api/desk/pair',json={'code':code,'name':'PC'}).json()['token']
    assert c.post('/api/desk/pair',json={'code':code}).status_code == 403
    bearer = {'Authorization':'Bearer '+token}
    assert c.get('/api/desk/reminders').status_code == 401
    assert [x['id'] for x in c.get('/api/desk/reminders',headers=bearer).json()['items']] == [1]
    assert c.post('/api/desk/reminders/1/done',headers=bearer,json={}).json()['ok']
    assert calls == [(1,10)]
    assert any(
        pc['name'] == 'PC'
        for pc in c.get('/api/desk/status', headers=owner).json()['devices']
    )
    assert c.post('/api/desk/revoke',headers=owner).json()['ok']
    assert c.get('/api/desk/reminders',headers=bearer).status_code == 401
    assert not desk_reminders.native_route('GET','/api/desk/status')
    assert not desk_reminders.native_route('GET','/api/desk/reminders/1/done')

"""Exercise production multipart handlers without importing Dashboard or real data."""
import ast
import asyncio
import base64
import json
import os
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
import workspace_api

PNG = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII='
)

@pytest.fixture
def isolated(tmp_path):
    db = tmp_path / 'reminders.db'
    with sqlite3.connect(db) as c:
        c.execute('CREATE TABLE reminders (id INTEGER PRIMARY KEY, chat_id INTEGER, '
                  'user_id INTEGER, thread_id INTEGER, text TEXT NOT NULL, kind TEXT, '
                  'next_run_utc_ts INTEGER, enabled INTEGER, created_at_utc_ts INTEGER, '
                  'source TEXT, attachments TEXT)')
    app = FastAPI()
    wakeups = []
    @app.middleware('http')
    async def synthetic_identity(request, call_next):
        request.state.uid = 111
        return await call_next(request)

    env = dict(app=app, Request=Request, JSONResponse=JSONResponse, _json=json,
               os=os, sqlite3=sqlite3, asyncio=asyncio, datetime=datetime,
               MSK=timezone(timedelta(hours=3)), DB_PATH=str(db),
               _ATTACH_DIR=str(tmp_path/'attachments'), _NOTES_PATH=str(tmp_path/'notes.json'),
               _shared_uid=lambda request: request.state.uid,
               _record_features=SimpleNamespace(validate_source=lambda uid, link: None),
               _user_chat_thread=lambda uid: (uid, None),
               _wake_bot=lambda: wakeups.append(True))
    source = ast.parse(Path(__file__).with_name('dashboard.py').read_text(encoding='utf-8'))
    names = {'api_record_with_attachments', '_safe_filename'}
    nodes = [n for n in source.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
             and n.name in names]
    assert len(nodes) == 2
    exec(compile(ast.Module(body=nodes, type_ignores=[]), '<attachment-route>', 'exec'), env)
    workspace_api.register(app, env)
    with TestClient(app) as client:
        yield client, db, tmp_path, wakeups

@pytest.mark.parametrize('path', ['/api/records/with-attachments', '/api/workspace/attachments'])
def test_photo_only_real_multipart_path(isolated, path):
    client, db, root, wakeups = isolated
    record = dict(type='reminder', text='', request_id='synthetic-photo-only-01',
                  datetime='', at_ts=int(time.time())+3600)
    def send():
        return client.post(path, data={'record': json.dumps(record)},
                           files=[('files', ('photo.png', PNG, 'image/png'))])
    first = send()
    assert first.status_code == 200 and first.json()['ok'], (first.status_code, first.text)
    result = first.json()
    retry = send()
    assert retry.status_code == 200 and retry.json()['id'] == result['id']
    with sqlite3.connect(db) as c:
        rows = c.execute('SELECT id,user_id,text,attachments FROM reminders').fetchall()
    assert len(rows) == 1
    assert rows[0][:3] == (result['id'], 111, '')
    assert len(json.loads(rows[0][3])) == 1
    files = [p for p in (root/'attachments').rglob('*') if p.is_file()]
    assert len(files) == 1 and files[0].read_bytes() == PNG
    assert len(wakeups) == 1

@pytest.mark.parametrize('path', ['/api/records/with-attachments', '/api/workspace/attachments'])
def test_empty_without_files_rejected(isolated, path):
    client, db, root, wakeups = isolated
    record = dict(type='reminder', text='', request_id='synthetic-empty-reminder',
                  datetime='', at_ts=int(time.time())+3600)
    response = client.post(path, data={'record': json.dumps(record)})
    assert response.json()['ok'] is False
    with sqlite3.connect(db) as c:
        assert c.execute('SELECT COUNT(*) FROM reminders').fetchone()[0] == 0
    assert not wakeups

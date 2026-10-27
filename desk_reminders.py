"""Минимальный API привязки настольного Николаса к напоминаниям NPCore."""
import hashlib
from contextlib import contextmanager
import secrets
import sqlite3
import time
from pathlib import Path
from types import SimpleNamespace

from fastapi import HTTPException, Request


NATIVE = {('POST', '/api/desk/pair'), ('GET', '/api/desk/reminders'), ('POST', '/api/desk/notes'),
          ('POST', '/api/desk/disconnect')}


def native_route(method, path):
    return (method, path) in NATIVE or (
        method == 'POST' and path.startswith('/api/desk/reminders/') and
        path.endswith('/done') and path[len('/api/desk/reminders/'):-len('/done')].strip('/').isdigit()
    )


def install(app, *, store_path, reminders_path, done_handler):
    store_path = str(store_path)
    reminders_path = str(reminders_path)

    @contextmanager
    def connect():
        Path(store_path).parent.mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(store_path, timeout=8)
        con.execute('PRAGMA busy_timeout=8000')
        con.execute('CREATE TABLE IF NOT EXISTS pending (uid INTEGER PRIMARY KEY, digest TEXT NOT NULL, expires INTEGER NOT NULL)')
        con.execute('CREATE TABLE IF NOT EXISTS devices (uid INTEGER NOT NULL, digest TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created INTEGER NOT NULL)')
        # Legacy v1 had one device per uid. Rebuild only when that old key exists.
        keys = con.execute('PRAGMA table_info(devices)').fetchall()
        if any(col[1] == 'uid' and col[5] for col in keys):
            con.execute('CREATE TABLE devices_v2 (uid INTEGER NOT NULL, digest TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created INTEGER NOT NULL)')
            con.execute('INSERT INTO devices_v2 SELECT uid,digest,name,created FROM devices')
            con.execute('DROP TABLE devices')
            con.execute('ALTER TABLE devices_v2 RENAME TO devices')
        con.execute('CREATE INDEX IF NOT EXISTS idx_desk_devices_uid ON devices(uid)')
        con.commit()
        try:
            with con:
                yield con
        finally:
            con.close()

    def digest(value):
        return hashlib.sha256(value.encode('ascii')).hexdigest()

    def owner(request):
        uid = getattr(request.state, 'uid', None)
        if type(uid) is not int or uid <= 0:
            raise HTTPException(403, 'Требуется вход через Telegram')
        return uid

    def authorized(request):
        auth = request.headers.get('Authorization', '')
        if not auth.startswith('Bearer '):
            raise HTTPException(401, 'Компьютер не подключён')
        token = auth[7:]
        if len(token) != 43 or not token.isascii():
            raise HTTPException(401, 'Неверный ключ')
        with connect() as con:
            row = con.execute('SELECT uid FROM devices WHERE digest=?', (digest(token),)).fetchone()
        if not row:
            raise HTTPException(401, 'Доступ отозван')
        return row[0], digest(token)

    @app.post('/api/desk/code')
    async def issue_code(request: Request):
        uid = owner(request)
        code = secrets.token_urlsafe(18)
        with connect() as con:
            con.execute('REPLACE INTO pending(uid, digest, expires) VALUES(?,?,?)',
                        (uid, digest(code), int(time.time()) + 600))
        return {'ok': True, 'code': code, 'expires': 600}

    @app.get('/api/desk/status')
    async def status(request: Request):
        uid = owner(request)
        with connect() as con:
            rows = con.execute('SELECT substr(digest,1,12), name, created FROM devices WHERE uid=? ORDER BY created, digest', (uid,)).fetchall()
        return {'ok': True, 'connected': bool(rows), 'devices': [
            {'id': r[0], 'name': r[1], 'created': r[2]} for r in rows]}

    @app.post('/api/desk/revoke')
    async def revoke(request: Request):
        uid = owner(request)
        # Optional device id: revokes only that computer; absent id revokes all.
        body = await request.json() if request.headers.get('content-type', '').startswith('application/json') else {}
        device_id = body.get('id') if isinstance(body, dict) else None
        with connect() as con:
            if device_id is None:
                con.execute('DELETE FROM devices WHERE uid=?', (uid,))
                con.execute('DELETE FROM pending WHERE uid=?', (uid,))
            elif isinstance(device_id, str) and len(device_id) == 12 and all(c in '0123456789abcdef' for c in device_id):
                con.execute('DELETE FROM devices WHERE uid=? AND substr(digest,1,12)=?', (uid, device_id))
            else:
                raise HTTPException(400, 'Некорректный идентификатор устройства')
        return {'ok': True}

    @app.post('/api/desk/pair')
    async def pair(body: dict):
        code = body.get('code')
        if not isinstance(code, str) or len(code) != 24 or not code.isascii():
            raise HTTPException(403, 'Код недействителен')
        name = body.get('name')
        name = (name.strip()[:40] if isinstance(name, str) else '') or 'Компьютер'
        now = int(time.time())
        with connect() as con:
            con.execute('BEGIN IMMEDIATE')
            row = con.execute('SELECT uid FROM pending WHERE digest=? AND expires>=?',
                              (digest(code), now)).fetchone()
            if not row:
                raise HTTPException(403, 'Код неверный или истёк')
            uid = int(row[0])
            token = secrets.token_urlsafe(32)
            con.execute('DELETE FROM pending WHERE uid=?', (uid,))
            con.execute('INSERT INTO devices(uid, digest, name, created) VALUES(?,?,?,?)',
                        (uid, digest(token), name, now))
        return {'ok': True, 'token': token}

    @app.get('/api/desk/reminders')
    async def reminders(request: Request):
        uid, _ = authorized(request)
        now = int(time.time())
        con = sqlite3.connect(reminders_path, timeout=8)
        try:
            rows = con.execute(
                'SELECT id, next_run_utc_ts, text FROM reminders '
                'WHERE user_id=? AND enabled=1 AND next_run_utc_ts BETWEEN ? AND ? '
                'ORDER BY next_run_utc_ts LIMIT 200', (uid, now - 120, now + 7 * 86400)
            ).fetchall()
        finally:
            con.close()
        return {'ok': True, 'now': now, 'items': [
            {'id': r[0], 'ts': r[1], 'text': r[2]} for r in rows]}

    @app.post('/api/desk/reminders/{rid}/done')
    async def done(rid: int, request: Request):
        uid, token_digest = authorized(request)
        if rid <= 0:
            raise HTTPException(404, 'Не найдено')
        # Используется тот же обработчик, что и в MiniApp, включая повторения.
        result = await done_handler(rid, SimpleNamespace(state=SimpleNamespace(uid=uid)))
        # При отзыве во время выполнения не выдаём успешный ответ старому клиенту.
        with connect() as con:
            active = con.execute('SELECT 1 FROM devices WHERE uid=? AND digest=?',
                                 (uid, token_digest)).fetchone()
        if not active:
            raise HTTPException(401, 'Доступ отозван')
        return result

    @app.post('/api/desk/notes')
    async def desktop_note_create(body: dict, request: Request):
        uid, token_digest = authorized(request)
        note_text = body.get('text')
        if not isinstance(note_text, str) or not note_text.strip():
            raise HTTPException(422, 'Текст заметки обязателен')
        if len(note_text) > 20000:
            raise HTTPException(413, 'Слишком длинная заметка')
        handler = getattr(app.state, 'desk_note_create_handler', None)
        if handler is None:
            raise HTTPException(503, 'Создание заметок временно недоступно')
        with connect() as con:
            active = con.execute('SELECT 1 FROM devices WHERE uid=? AND digest=?',
                                 (uid, token_digest)).fetchone()
        if not active:
            raise HTTPException(401, 'Доступ отозван')
        return await handler({'text': note_text}, SimpleNamespace(state=SimpleNamespace(uid=uid)))

    @app.post('/api/desk/disconnect')
    async def disconnect(request: Request):
        uid, token_digest = authorized(request)
        with connect() as con:
            con.execute('DELETE FROM devices WHERE uid=? AND digest=?', (uid, token_digest))
        return {'ok': True}

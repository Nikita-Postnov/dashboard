"""Account-scoped colleague contacts stored in the existing backed-up SQLite DB."""
from contextlib import closing
import sqlite3
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

FIELDS = {'name': 150, 'position': 200, 'contact': 500, 'notes': 2000}


def connect(path):
    db = sqlite3.connect(path, timeout=15)
    db.row_factory = sqlite3.Row
    db.execute('CREATE TABLE IF NOT EXISTS colleague_contacts ('
               'id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, '
               'name TEXT NOT NULL, position TEXT NOT NULL, contact TEXT NOT NULL, '
               'notes TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1)')
    db.execute('CREATE INDEX IF NOT EXISTS colleague_contacts_owner ON colleague_contacts(uid,id)')
    db.commit()
    return db


def validate(body):
    values = {}
    for field, limit in FIELDS.items():
        value = body.get(field, '')
        if not isinstance(value, str) or len(value) > limit:
            raise HTTPException(422, f'Поле {field}: до {limit} символов')
        values[field] = value.strip()
    if not values['name']:
        raise HTTPException(422, 'Указать имя коллеги')
    return values


def register(app, path, identity):
    @app.get('/api/colleagues')
    async def list_contacts(request: Request):
        uid = identity(request)
        with closing(connect(path())) as db:
            rows = db.execute('SELECT id,name,position,contact,notes,version FROM colleague_contacts '
                              'WHERE uid=? ORDER BY name COLLATE NOCASE,id', (uid,)).fetchall()
        return JSONResponse({'ok': True, 'items': [dict(row) for row in rows]},
                            headers={'Cache-Control': 'no-store'})

    @app.post('/api/colleagues')
    async def create_contact(body: dict, request: Request):
        uid = identity(request)
        values = validate(body)
        with closing(connect(path())) as db, db:
            rid = db.execute('INSERT INTO colleague_contacts(uid,name,position,contact,notes) VALUES(?,?,?,?,?)',
                             (uid, *values.values())).lastrowid
        return {'ok': True, 'id': rid}

    @app.put('/api/colleagues/{rid}')
    async def edit_contact(rid: int, body: dict, request: Request):
        uid = identity(request)
        values = validate(body)
        version = body.get('version')
        if type(version) is not int or version < 1:
            raise HTTPException(422, 'Обновить карточку перед редактированием')
        with closing(connect(path())) as db, db:
            changed = db.execute('UPDATE colleague_contacts SET name=?,position=?,contact=?,notes=?,version=version+1 '
                                 'WHERE id=? AND uid=? AND version=?', (*values.values(), rid, uid, version)).rowcount
            if not changed:
                if not db.execute('SELECT 1 FROM colleague_contacts WHERE id=? AND uid=?', (rid, uid)).fetchone():
                    raise HTTPException(404, 'Коллега не найден')
                raise HTTPException(409, 'Карточка изменена на другом устройстве. Обновить список')
        return {'ok': True}

    @app.delete('/api/colleagues/{rid}')
    async def delete_contact(rid: int, request: Request):
        uid = identity(request)
        with closing(connect(path())) as db, db:
            if not db.execute('DELETE FROM colleague_contacts WHERE id=? AND uid=?', (rid, uid)).rowcount:
                raise HTTPException(404, 'Коллега не найден')
        return {'ok': True}

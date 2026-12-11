"""Account-scoped colleague contacts stored in the existing backed-up SQLite DB."""
from contextlib import closing
import sqlite3
import record_trash
import re
import hashlib
import json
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
    # Idempotent first-use migration. A lock is needed only on old schemas,
    # not on every read. Recheck inside the lock to avoid concurrent ALTERs.
    columns = {row['name'] for row in db.execute('PRAGMA table_info(colleague_contacts)')}
    if 'pinned' not in columns:
        db.execute('BEGIN IMMEDIATE')
        columns = {row['name'] for row in db.execute('PRAGMA table_info(colleague_contacts)')}
        if 'pinned' not in columns:
            db.execute('ALTER TABLE colleague_contacts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1))')
        db.commit()
    if 'record_uid' not in {row['name'] for row in db.execute('PRAGMA table_info(colleague_contacts)')}:
        db.execute('BEGIN IMMEDIATE')
        if 'record_uid' not in {row['name'] for row in db.execute('PRAGMA table_info(colleague_contacts)')}:
            db.execute('ALTER TABLE colleague_contacts ADD COLUMN record_uid TEXT')
        db.commit()
    if 'pin_rank' not in {row['name'] for row in db.execute('PRAGMA table_info(colleague_contacts)')}:
        db.execute('BEGIN IMMEDIATE')
        if 'pin_rank' not in {row['name'] for row in db.execute('PRAGMA table_info(colleague_contacts)')}:
            db.execute('ALTER TABLE colleague_contacts ADD COLUMN pin_rank INTEGER')
        db.commit()
    db.execute('CREATE INDEX IF NOT EXISTS colleague_contacts_owner ON colleague_contacts(uid,id)')
    db.execute('CREATE TABLE IF NOT EXISTS colleague_delete_receipts (uid INTEGER NOT NULL, request_id TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(uid,request_id))')
    db.execute('CREATE TABLE IF NOT EXISTS colleague_create_receipts (uid INTEGER NOT NULL, request_id TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(uid,request_id))')
    db.commit()
    return db


def count_contacts(path, uid):
    with closing(connect(path)) as db:
        return db.execute('SELECT COUNT(*) FROM colleague_contacts WHERE uid=?', (uid,)).fetchone()[0]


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


def identity_key(value):
    return ' '.join(value.split()).casefold().replace('ё', 'е')


def contact_key(value):
    value = ' '.join(value.split()).casefold()
    if re.fullmatch(r'[+0-9() .-]+', value) and len(re.sub(r'\D', '', value)) >= 7:
        return re.sub(r'\D', '', value)
    return value


def matching_contacts(value, rows):
    name, contact = identity_key(value['name']), contact_key(value['contact'])
    return [row for row in rows if identity_key(row['name']) == name or contact and contact_key(row['contact']) == contact]


def register(app, path, identity):
    @app.get('/api/colleagues')
    async def list_contacts(request: Request):
        uid = identity(request)
        with closing(connect(path())) as db:
            rows = db.execute('SELECT id,name,position,contact,notes,version,pinned FROM colleague_contacts '
                              'WHERE uid=? ORDER BY pinned DESC,pin_rank IS NULL,pin_rank,name COLLATE NOCASE,id', (uid,)).fetchall()
        return JSONResponse({'ok': True, 'items': [dict(row, pinned=bool(row['pinned'])) for row in rows]},
                            headers={'Cache-Control': 'no-store'})

    @app.post('/api/colleagues')
    async def create_contact(body: dict, request: Request):
        uid = identity(request)
        values = validate(body)
        token = body.get('request_id')
        if token is not None and (not isinstance(token, str) or not re.fullmatch('[a-f0-9]{32}',token)):
            raise HTTPException(422, 'Обновить окно добавления коллеги')
        digest = hashlib.sha256(json.dumps(values,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
        with closing(connect(path())) as db, db:
            db.execute('BEGIN IMMEDIATE')
            if token:
                previous = db.execute('SELECT digest,result FROM colleague_create_receipts WHERE uid=? AND request_id=?',(uid,token)).fetchone()
                if previous:
                    if previous['digest'] != digest:
                        raise HTTPException(409, 'Эта попытка уже сохранена с другими данными')
                    return json.loads(previous['result'])
            own = [dict(row) for row in db.execute('SELECT id,name,position,contact,notes,version FROM colleague_contacts WHERE uid=? ORDER BY id',(uid,))]
            matches = matching_contacts(values, own)
            confirmation = [{'id':row['id'],'version':row['version']} for row in matches]
            if matches and (body.get('allow_duplicate') is not True or body.get('duplicate_matches') != confirmation):
                return JSONResponse({'ok':False,'duplicate':True,'matches':matches,'detail':'Есть совпадение по ФИО или контакту. Проверить существующие карточки.'},status_code=409,headers={'Cache-Control':'no-store'})
            rid = db.execute('INSERT INTO colleague_contacts(uid,name,position,contact,notes) VALUES(?,?,?,?,?)',
                             (uid, *values.values())).lastrowid
            result = {'ok':True,'id':rid}
            if token:
                db.execute('INSERT INTO colleague_create_receipts VALUES(?,?,?,?)',(uid,token,digest,json.dumps(result)))
        return result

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

    @app.patch('/api/colleagues/{rid}/pin')
    async def pin_contact(rid: int, body: dict, request: Request):
        uid = identity(request)
        version, pinned = body.get('version'), body.get('pinned')
        if type(version) is not int or version < 1 or type(pinned) is not bool:
            raise HTTPException(422, 'Обновить список коллег перед закреплением')
        with closing(connect(path())) as db, db:
            changed = db.execute(
                'UPDATE colleague_contacts SET pinned=?,pin_rank=NULL,version=version+1 '
                'WHERE id=? AND uid=? AND version=?',
                (int(pinned), rid, uid, version),
            ).rowcount
            if not changed:
                if not db.execute('SELECT 1 FROM colleague_contacts WHERE id=? AND uid=?', (rid, uid)).fetchone():
                    raise HTTPException(404, 'Коллега не найден')
                raise HTTPException(409, 'Карточка изменена на другом устройстве. Обновить список')
        return {'ok': True, 'pinned': pinned, 'version': version + 1}

    @app.put('/api/colleagues/pinned/order')
    async def reorder_pinned(body: dict, request: Request):
        uid = identity(request)
        items = body.get('items')
        if not isinstance(items, list) or not 1 <= len(items) <= 10000:
            raise HTTPException(422, 'Обновить список закреплённых коллег')
        if any(not isinstance(row, dict) or type(row.get('id')) is not int or row['id'] < 1
               or type(row.get('version')) is not int or row['version'] < 1 for row in items):
            raise HTTPException(422, 'Неверный порядок коллег')
        expected = {row['id']: row['version'] for row in items}
        if len(expected) != len(items):
            raise HTTPException(422, 'Карточки повторяются')
        with closing(connect(path())) as db, db:
            db.execute('BEGIN IMMEDIATE')
            rows = db.execute(
                'SELECT id,version,pin_rank FROM colleague_contacts WHERE uid=? AND pinned=1',
                (uid,),
            ).fetchall()
            current = {row['id']: row['version'] for row in rows}
            if current != expected:
                raise HTTPException(409, 'Закреплённые коллеги изменились. Обновить список')
            ranks = {row['id']: row['pin_rank'] for row in rows}
            for rank, item in enumerate(items):
                rid = item['id']
                if ranks[rid] != rank:
                    db.execute('UPDATE colleague_contacts SET pin_rank=?,version=version+1 '
                               'WHERE uid=? AND id=? AND pinned=1', (rank, uid, rid))
        return {'ok': True}

    @app.post('/api/colleagues/bulk-delete')
    async def delete_contacts(body: dict, request: Request):
        uid = identity(request)
        token, items = body.get('request_id'), body.get('items')
        if not isinstance(token, str) or not re.fullmatch('[a-f0-9]{32}', token):
            raise HTTPException(422, 'Обновить окно удаления')
        if not isinstance(items, list) or not 1 <= len(items) <= 10000:
            raise HTTPException(422, 'Выбрать от одной до 10000 карточек')
        if any(not isinstance(row, dict) or type(row.get('id')) is not int or row['id'] < 1
               or type(row.get('version')) is not int or row['version'] < 1 for row in items):
            raise HTTPException(422, 'Обновить список коллег')
        rows = sorted((row['id'], row['version']) for row in items)
        if len({rid for rid, _ in rows}) != len(rows):
            raise HTTPException(422, 'Карточки повторяются')
        digest = hashlib.sha256(json.dumps(rows).encode()).hexdigest()
        with closing(connect(path())) as db, db:
            db.execute('BEGIN IMMEDIATE')
            previous = db.execute('SELECT digest,result FROM colleague_delete_receipts WHERE uid=? AND request_id=?', (uid,token)).fetchone()
            if previous:
                if previous['digest'] != digest:
                    raise HTTPException(409, 'Повторить прежнее удаление перед новым действием')
                return json.loads(previous['result'])
            for rid, version in rows:
                row = db.execute('SELECT version FROM colleague_contacts WHERE id=? AND uid=?', (rid,uid)).fetchone()
                if row is None:
                    raise HTTPException(404, 'Карточка удалена или недоступна. Обновить список')
                if row['version'] != version:
                    raise HTTPException(409, 'Карточка изменилась. Обновить список и повторить выбор')
            for rid, _ in rows:
                if not record_trash.delete_sql(db, uid, 'colleague', rid):
                    raise HTTPException(409, 'Карточка изменилась')
            result = {'ok':True,'deleted':len(rows)}
            db.execute('INSERT INTO colleague_delete_receipts VALUES(?,?,?,?)', (uid,token,digest,json.dumps(result)))
        return result

    @app.delete('/api/colleagues/{rid}')
    async def delete_contact(rid: int, request: Request):
        uid = identity(request)
        with closing(connect(path())) as db, db:
            db.execute('BEGIN IMMEDIATE')
            if not record_trash.delete_sql(db, uid, 'colleague', rid):
                raise HTTPException(404, 'Коллега не найден')
        return {'ok': True}

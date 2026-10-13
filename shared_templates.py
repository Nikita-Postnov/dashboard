"""Private snapshots of shared-list structure; atomic, replay-safe list creation."""
import asyncio
import hashlib
import json
import re
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse


def title(value):
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > 60:
        raise HTTPException(422, 'Название: от 1 до 60 символов')
    return value.strip()


def execute(core, uid, action, rid=None, body=None):
    body = body or {}
    with core._lock, core._connect() as db:
        db.execute('CREATE TABLE IF NOT EXISTS shared_list_templates (id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, title TEXT NOT NULL, payload TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, created REAL NOT NULL)')
        db.execute('CREATE INDEX IF NOT EXISTS shared_list_templates_owner ON shared_list_templates(uid,id)')
        db.execute('CREATE TABLE IF NOT EXISTS shared_template_receipts (uid INTEGER NOT NULL, token TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(uid,token))')
        if action == 'list':
            result = []
            for row in db.execute('SELECT * FROM shared_list_templates WHERE uid=? ORDER BY title COLLATE NOCASE,id', (uid,)):
                data = json.loads(row['payload'])
                result.append({'id': row['id'], 'title': row['title'], 'version': row['version'], 'kind': data['kind'], 'groups': data['groups'], 'items': data['items']})
            return {'ok': True, 'templates': result}
        db.execute('BEGIN IMMEDIATE')
        if action in ('capture', 'use'):
            token = body.get('request_id')
            if not isinstance(token, str) or not re.fullmatch('[a-f0-9]{32}', token):
                raise HTTPException(422, 'Обновить окно шаблона')
            digest = hashlib.sha256(json.dumps([action, rid, body], sort_keys=True, ensure_ascii=False).encode()).hexdigest()
            previous = db.execute('SELECT digest,result FROM shared_template_receipts WHERE uid=? AND token=?', (uid, token)).fetchone()
            if previous:
                if previous['digest'] != digest:
                    raise HTTPException(409, 'Эта попытка уже сохранена с другими данными')
                return json.loads(previous['result'])
        if action == 'capture':
            core._require(db, rid, uid)
            source = db.execute('SELECT title,kind,rev FROM shared_lists WHERE id=?', (rid,)).fetchone()
            if type(body.get('expected_rev')) is not int or body['expected_rev'] != source['rev']:
                raise HTTPException(409, 'Список изменился. Обновить перед сохранением шаблона')
            if db.execute('SELECT count(*) FROM shared_list_templates WHERE uid=?', (uid,)).fetchone()[0] >= core.MAX_LISTS_PER_USER:
                raise HTTPException(422, 'Достигнут лимит шаблонов. Удалить ненужный шаблон')
            groups = db.execute('SELECT id,title FROM shared_item_groups WHERE list_id=? ORDER BY id', (rid,)).fetchall()
            indices = {g['id']: i for i, g in enumerate(groups)}
            items = db.execute('SELECT text,group_id,quantity,unit FROM shared_items WHERE list_id=? ORDER BY sort_order,created_at,id', (rid,)).fetchall()
            payload = {'kind': source['kind'], 'groups': [{'title': g['title']} for g in groups], 'items': [{'text': i['text'], 'group': indices.get(i['group_id']), 'quantity': i['quantity'], 'unit': i['unit']} for i in items]}
            tid = db.execute('INSERT INTO shared_list_templates(uid,title,payload,created) VALUES(?,?,?,?)', (uid, title(body.get('title')), json.dumps(payload, ensure_ascii=False), core._now())).lastrowid
            result = {'ok': True, 'id': tid}
        else:
            template = db.execute('SELECT * FROM shared_list_templates WHERE id=? AND uid=?', (rid, uid)).fetchone()
            if not template:
                raise HTTPException(404, 'Шаблон не найден')
            if type(body.get('version')) is not int or body['version'] != template['version']:
                raise HTTPException(409, 'Шаблон изменился. Открыть список шаблонов заново')
            if action == 'rename':
                db.execute('UPDATE shared_list_templates SET title=?,version=version+1 WHERE id=? AND uid=?', (title(body.get('title')), rid, uid))
                return {'ok': True}
            if action == 'delete':
                db.execute('DELETE FROM shared_list_templates WHERE id=? AND uid=?', (rid, uid))
                return {'ok': True}
            count = db.execute("SELECT count(*) FROM shared_members m JOIN shared_lists l ON l.id=m.list_id WHERE m.uid=? AND m.role='owner' AND l.archived=0", (uid,)).fetchone()[0]
            if count >= core.MAX_LISTS_PER_USER:
                raise HTTPException(422, 'Достигнут лимит общих списков')
            data = json.loads(template['payload']); now = core._now(); name = title(body.get('title'))
            lid = db.execute('INSERT INTO shared_lists(owner_uid,title,kind,created_at) VALUES(?,?,?,?)', (uid, name, data['kind'], now)).lastrowid
            db.execute("INSERT INTO shared_members(list_id,uid,role,status,joined_at) VALUES(?,?,'owner','active',?)", (lid, uid, now))
            groups = [db.execute('INSERT INTO shared_item_groups(list_id,title) VALUES(?,?)', (lid, g['title'])).lastrowid for g in data['groups']]
            for rank, item in enumerate(data['items']):
                gid = None if item['group'] is None else groups[item['group']]
                db.execute('INSERT INTO shared_items(list_id,text,added_by,created_at,updated_at,sort_order,group_id,quantity,unit) VALUES(?,?,?,?,?,?,?,?,?)', (lid, item['text'], uid, now, now, rank, gid, item.get('quantity','1'), item.get('unit','шт')))
            core._history(db, lid, uid, 'create', name)
            core._bump(db, lid)
            result = {'ok': True, 'id': lid}
        db.execute('INSERT INTO shared_template_receipts VALUES(?,?,?,?)', (uid, token, digest, json.dumps(result)))
        return result


def register(app, env):
    async def run(request, action, rid=None, body=None):
        uid = env['_shared_uid'](request); core = env['_shared']()
        try:
            result = await asyncio.to_thread(execute, core, uid, action, rid, body)
        except core.AccessDenied as error:
            raise HTTPException(403, str(error)) from None
        except core.NotFound as error:
            raise HTTPException(404, str(error)) from None
        return JSONResponse(result, headers={'Cache-Control': 'no-store'})

    @app.get('/api/shared/templates')
    async def listing(request: Request):
        return await run(request, 'list')

    @app.post('/api/shared/{list_id}/template')
    async def capture(list_id: int, body: dict, request: Request):
        return await run(request, 'capture', list_id, body)

    @app.post('/api/shared/templates/{tid}/create')
    async def instantiate(tid: int, body: dict, request: Request):
        return await run(request, 'use', tid, body)

    @app.put('/api/shared/templates/{tid}')
    async def rename(tid: int, body: dict, request: Request):
        return await run(request, 'rename', tid, body)

    @app.delete('/api/shared/templates/{tid}')
    async def remove(tid: int, body: dict, request: Request):
        return await run(request, 'delete', tid, body)

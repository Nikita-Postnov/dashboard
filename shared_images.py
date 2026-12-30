"""Private attachments on shared-list items, stored with backed-up shared SQLite data."""
import asyncio
import base64
from contextlib import closing
import hashlib
import io
import json
import re
import secrets
from urllib.parse import quote
import time
import threading
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse, Response
from PIL import Image, ImageOps, UnidentifiedImageError

MAX_BYTES = 10 * 1024 * 1024
MAX_IMAGES = 4
MAX_FILES = 4
MAX_LIST_FILE_BYTES = 200 * 1024 * 1024
FILE_EXTENSIONS = frozenset("pdf doc docx xls xlsx ppt pptx odt ods odp rtf txt csv tsv json zip rar 7z mp3 m4a ogg wav flac mp4 mov webm".split())
DOWNLOAD_TTL = 180
DECODE_LOCK = threading.Lock()

def schema(db):
    db.execute('CREATE TABLE IF NOT EXISTS shared_item_images (id TEXT PRIMARY KEY, list_id INTEGER NOT NULL, item_id INTEGER NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, digest TEXT NOT NULL, data BLOB NOT NULL, thumbnail BLOB NOT NULL, created REAL NOT NULL)')
    db.execute('CREATE INDEX IF NOT EXISTS shared_item_images_item ON shared_item_images(list_id,item_id)')
    db.execute('CREATE TRIGGER IF NOT EXISTS shared_images_item_delete AFTER DELETE ON shared_items BEGIN DELETE FROM shared_item_images WHERE item_id=OLD.id; END')
    db.execute('CREATE TRIGGER IF NOT EXISTS shared_images_list_delete AFTER DELETE ON shared_lists BEGIN DELETE FROM shared_item_images WHERE list_id=OLD.id; END')
    # Separate documents from legacy photo rows so rollback and old clients still render photos.
    db.execute('CREATE TABLE IF NOT EXISTS shared_item_files (id TEXT PRIMARY KEY, list_id INTEGER NOT NULL, item_id INTEGER NOT NULL, name TEXT NOT NULL, digest TEXT NOT NULL, data BLOB NOT NULL, created REAL NOT NULL)')
    db.execute('CREATE INDEX IF NOT EXISTS shared_item_files_item ON shared_item_files(list_id,item_id)')
    db.execute('CREATE TRIGGER IF NOT EXISTS shared_files_item_delete AFTER DELETE ON shared_items BEGIN DELETE FROM shared_item_files WHERE item_id=OLD.id; END')
    db.execute('CREATE TRIGGER IF NOT EXISTS shared_files_list_delete AFTER DELETE ON shared_lists BEGIN DELETE FROM shared_item_files WHERE list_id=OLD.id; END')

def encode(raw):
    with DECODE_LOCK:
        return _encode(raw)

def _encode(raw):
    try:
        with Image.open(io.BytesIO(raw)) as source:
            if source.width*source.height > 30000000 or source.format not in ('JPEG','PNG','WEBP','GIF'):
                raise ValueError('Выбрать JPG, PNG, WEBP или GIF до 30 мегапикселей')
            source.seek(0)
            mime={'JPEG':'image/jpeg','PNG':'image/png','WEBP':'image/webp','GIF':'image/gif'}[source.format]
            # Shrink before EXIF transposition so large phone photos do not require a second full-size copy.
            source.draft('RGB',(640,480))
            source.thumbnail((160,160))
            oriented=ImageOps.exif_transpose(source)
            oriented.thumbnail((160,120))
            image=Image.new('RGB',oriented.size,'white')
            if 'A' in oriented.getbands():image.paste(oriented,mask=oriented.getchannel('A'))
            else:image.paste(oriented.convert('RGB'))
            thumb=io.BytesIO();image.save(thumb,'JPEG',quality=60)
            return raw,thumb.getvalue(),mime
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise ValueError('Не удалось прочитать изображение') from None

def access(s,db,lid,iid,uid):
    s._require(db,lid,uid)
    if not db.execute('SELECT 1 FROM shared_items WHERE id=? AND list_id=?',(iid,lid)).fetchone():
        raise HTTPException(404,'Пункт общего списка не найден')

def widget_previews(db,lid,items):
    # Old databases and old APKs remain compatible. Keep the snapshot below Api's 512 KiB limit.
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shared_item_images'").fetchone():return items
    budget=min(240000,max(0,450000-len(json.dumps(items,ensure_ascii=False).encode())))
    for item in items:
        row=db.execute('SELECT thumbnail FROM shared_item_images WHERE list_id=? AND item_id=? ORDER BY created,id LIMIT 1',(lid,item['id'])).fetchone()
        if row:
            encoded=base64.b64encode(row['thumbnail']).decode()
            if len(encoded)+32<=budget:item['image_preview']=encoded;budget-=len(encoded)+32
    return items

def register(app,env):
    async def run(fn):
        def work():
            s=env['_shared']()
            try:
                with s._lock,closing(s._connect()) as db,db:
                    schema(db)
                    return fn(s,db)
            except s.AccessDenied:raise HTTPException(403,'Нет доступа к общему списку') from None
            except s.NotFound:raise HTTPException(404,'Общий список не найден') from None
        return await asyncio.to_thread(work)

    def list_files(db,lid):
        items={}
        for row in db.execute('SELECT id,item_id,name,digest,length(data) AS size FROM shared_item_files WHERE list_id=? ORDER BY created,id',(lid,)):
            items.setdefault(str(row['item_id']),[]).append({k:row[k] for k in ('id','name','digest','size')})
        return items

    @app.get('/api/shared/{lid}/images')
    async def images(lid:int,request:Request):
        uid=env['_shared_uid'](request)
        def read(s,db):
            s._require(db,lid,uid)
            items={}
            for row in db.execute('SELECT id,item_id,name,digest FROM shared_item_images WHERE list_id=? ORDER BY created,id',(lid,)):
                items.setdefault(str(row['item_id']),[]).append({'id':row['id'],'name':row['name'],'digest':row['digest']})
            return {'ok':True,'items':items,'files':list_files(db,lid)}
        return JSONResponse(await run(read),headers={'Cache-Control':'private, no-store'})

    @app.post('/api/shared/{lid}/items/{iid}/images')
    async def upload(lid:int,iid:int,request:Request):
        uid=env['_shared_uid'](request)
        await run(lambda s,db:access(s,db,lid,iid,uid))
        token=request.headers.get('X-NPCore-Image-Request','')
        if not re.fullmatch('[a-f0-9]{32}',token):raise HTTPException(422,'Обновить окно загрузки')
        async with request.form(max_files=1,max_fields=0) as form:
            file=form.get('file')
            if file is None or not hasattr(file,'read'):raise HTTPException(422,'Выбрать изображение')
            raw=await file.read(MAX_BYTES+1)
            name=str(file.filename or 'Изображение').replace('\\','/').split('/')[-1][:150]
        if not raw or len(raw)>MAX_BYTES:raise HTTPException(413,'Изображение до 10 МБ')
        digest=hashlib.sha256(raw).hexdigest()
        try:full,thumb,mime=await asyncio.to_thread(encode,raw)
        except ValueError as error:raise HTTPException(422,str(error)) from None
        def save(s,db):
            db.execute('BEGIN IMMEDIATE');access(s,db,lid,iid,uid)
            previous=db.execute('SELECT digest,list_id,item_id FROM shared_item_images WHERE id=?',(token,)).fetchone()
            if previous:
                if previous['digest']!=digest or previous['list_id']!=lid or previous['item_id']!=iid:raise HTTPException(409,'Эта попытка относится к другому изображению')
                return {'ok':True,'id':token}
            if db.execute('SELECT COUNT(*) FROM shared_item_images WHERE item_id=?',(iid,)).fetchone()[0]>=MAX_IMAGES:raise HTTPException(422,'К пункту можно прикрепить до четырёх изображений')
            db.execute('INSERT INTO shared_item_images VALUES(?,?,?,?,?,?,?,?,?)',(token,lid,iid,name,mime,digest,full,thumb,time.time()))
            db.execute('UPDATE shared_items SET version=version+1,updated_at=? WHERE id=?',(int(time.time()),iid))
            s._bump(db,lid)
            s._event(db,lid,uid,'edit','📷 '+name)
            return {'ok':True,'id':token}
        return await run(save)

    @app.put('/api/shared/{lid}/items/{iid}/images/{aid}')
    async def replace(lid:int,iid:int,aid:str,request:Request):
        #НП: Замена файла с сохранением id изображения и атомарным обновлением SQLite.
        uid=env['_shared_uid'](request)
        expected=request.headers.get('X-NPCore-Image-Expected-Digest','')
        if not re.fullmatch('[a-f0-9]{64}',expected):
            raise HTTPException(422,'Обновить изображения перед заменой')
        await run(lambda s,db:access(s,db,lid,iid,uid))
        async with request.form(max_files=1,max_fields=0) as form:
            file=form.get('file')
            if file is None or not hasattr(file,'read'):
                raise HTTPException(422,'Выбрать изображение')
            raw=await file.read(MAX_BYTES+1)
            name=str(file.filename or 'Изображение').replace('\\','/').split('/')[-1][:150]
        if not raw or len(raw)>MAX_BYTES:
            raise HTTPException(413,'Изображение до 10 МБ')
        digest=hashlib.sha256(raw).hexdigest()
        try:
            full,thumb,mime=await asyncio.to_thread(encode,raw)
        except ValueError as error:
            raise HTTPException(422,str(error)) from None
        def save(s,db):
            db.execute('BEGIN IMMEDIATE')
            access(s,db,lid,iid,uid)
            row=db.execute(
                'SELECT digest,name FROM shared_item_images WHERE id=? AND list_id=? AND item_id=?',
                (aid,lid,iid)
            ).fetchone()
            if not row:
                raise HTTPException(404,'Изображение не найдено')
            if row['digest']==digest and row['name']==name:
                return {'ok':True,'id':aid,'digest':digest,'unchanged':True}
            if row['digest']!=expected:
                raise HTTPException(409,'Изображение изменилось на другом устройстве')
            db.execute(
                'UPDATE shared_item_images SET name=?,mime=?,digest=?,data=?,thumbnail=? '
                'WHERE id=? AND list_id=? AND item_id=?',
                (name,mime,digest,full,thumb,aid,lid,iid)
            )
            db.execute('UPDATE shared_items SET version=version+1,updated_at=? WHERE id=?',
                       (int(time.time()),iid))
            s._bump(db,lid)
            s._event(db,lid,uid,'edit','📷 Изображение заменено')
            return {'ok':True,'id':aid,'digest':digest}
        return await run(save)

    @app.get('/api/shared/{lid}/items/{iid}/images/{aid}')
    async def image(lid:int,iid:int,aid:str,request:Request,thumb:bool=False):
        uid=env['_shared_uid'](request)
        def read(s,db):
            access(s,db,lid,iid,uid)
            row=db.execute('SELECT data,thumbnail,mime FROM shared_item_images WHERE id=? AND list_id=? AND item_id=?',(aid,lid,iid)).fetchone()
            if not row:raise HTTPException(404,'Изображение не найдено')
            return bytes(row['thumbnail' if thumb else 'data']), 'image/jpeg' if thumb else row['mime']
        data,mime=await run(read)
        return Response(data,media_type=mime,headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'})

    @app.delete('/api/shared/{lid}/items/{iid}/images/{aid}')
    async def delete(lid:int,iid:int,aid:str,request:Request):
        uid=env['_shared_uid'](request)
        def remove(s,db):
            db.execute('BEGIN IMMEDIATE');access(s,db,lid,iid,uid)
            changed=db.execute('DELETE FROM shared_item_images WHERE id=? AND list_id=? AND item_id=?',(aid,lid,iid)).rowcount
            if changed:
                db.execute('UPDATE shared_items SET version=version+1,updated_at=? WHERE id=?',(int(time.time()),iid))
                s._bump(db,lid)
                s._event(db,lid,uid,'edit','📷 Изображение удалено')
            return {'ok':True}
        return await run(remove)

    # Tickets are opaque, per-process, bounded and short lived. Native Telegram
    # download requests cannot carry the normal signed fetch header. Recheck
    # active membership and the exact file identity on every ticket redemption.
    tickets = {}
    ticket_lock = threading.Lock()

    def file_row(s, db, lid, iid, uid, aid, *, content=False):
        access(s, db, lid, iid, uid)
        cols = 'name,digest,data' if content else 'name,digest'
        row = db.execute(f'SELECT {cols} FROM shared_item_files WHERE id=? AND list_id=? AND item_id=?', (aid,lid,iid)).fetchone()
        if not row:
            raise HTTPException(404,'Файл не найден')
        return row

    def file_response(row):
        name = row['name']
        extension = name.rsplit('.',1)[-1].lower()
        disposition = f"attachment; filename=file.{extension}; filename*=UTF-8''{quote(name,safe='')}"
        return Response(bytes(row['data']),media_type='application/octet-stream',headers={
            'Content-Disposition':disposition,'Cache-Control':'private, no-store',
            'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
            'Content-Security-Policy':"default-src 'none'; sandbox"})

    @app.get('/api/shared/{lid}/files')
    async def files(lid:int,request:Request):
        uid=env['_shared_uid'](request)
        def read(s,db):
            s._require(db,lid,uid)
            return {'ok':True,'items':list_files(db,lid)}
        return JSONResponse(await run(read),headers={'Cache-Control':'private, no-store'})

    @app.post('/api/shared/{lid}/items/{iid}/files')
    async def upload_file(lid:int,iid:int,request:Request):
        uid=env['_shared_uid'](request)
        await run(lambda s,db:access(s,db,lid,iid,uid))
        token=request.headers.get('X-NPCore-File-Request','')
        if not re.fullmatch('[a-f0-9]{32}',token):
            raise HTTPException(422,'Обновить окно загрузки')
        # Enforce the body limit even if the client omits or lies about length.
        limit=MAX_BYTES+65536
        try: length=int(request.headers.get('content-length','0'))
        except ValueError: raise HTTPException(422,'Неверный размер файла') from None
        if length<0 or length>limit:
            raise HTTPException(413,'Файл до 10 МБ')
        remaining=limit
        async def bounded_receive():
            nonlocal remaining
            message=await request.receive()
            remaining-=len(message.get('body',b''))
            if remaining<0:raise HTTPException(413,'Файл до 10 МБ')
            return message
        bounded=Request(request.scope,receive=bounded_receive)
        async with bounded.form(max_files=1,max_fields=0) as form:
            file=form.get('file')
            if file is None or not hasattr(file,'read'):
                raise HTTPException(422,'Выбрать файл')
            name=str(file.filename or '').replace('\\','/').split('/')[-1]
            name=''.join(c for c in name if c.isprintable() and c not in '\r\n').strip()
            stem, dot, extension=name.rpartition('.')
            if not stem or not dot or extension.lower() not in FILE_EXTENSIONS:
                raise HTTPException(422,'Этот формат файла не поддерживается')
            name=stem[:140]+'.'+extension.lower()
            raw=await file.read(MAX_BYTES+1)
        if not raw or len(raw)>MAX_BYTES:
            raise HTTPException(413,'Файл до 10 МБ')
        digest=hashlib.sha256(raw).hexdigest()
        def save(s,db):
            db.execute('BEGIN IMMEDIATE');access(s,db,lid,iid,uid)
            previous=db.execute('SELECT digest,list_id,item_id,name FROM shared_item_files WHERE id=?',(token,)).fetchone()
            if previous:
                if previous['digest']!=digest or previous['list_id']!=lid or previous['item_id']!=iid or previous['name']!=name:
                    raise HTTPException(409,'Эта попытка относится к другому файлу')
                return {'ok':True,'id':token}
            if db.execute('SELECT COUNT(*) FROM shared_item_files WHERE list_id=? AND item_id=?',(lid,iid)).fetchone()[0]>=MAX_FILES:
                raise HTTPException(422,'К пункту можно прикрепить до четырёх файлов, не считая фото')
            used=db.execute('SELECT COALESCE(SUM(length(data)),0) FROM shared_item_files WHERE list_id=?',(lid,)).fetchone()[0]
            if used+len(raw)>MAX_LIST_FILE_BYTES:
                raise HTTPException(413,'В общем списке достигнут лимит файлов 200 МБ')
            db.execute('INSERT INTO shared_item_files VALUES(?,?,?,?,?,?,?)',(token,lid,iid,name,digest,raw,time.time()))
            db.execute('UPDATE shared_items SET version=version+1,updated_at=? WHERE id=?',(int(time.time()),iid))
            s._bump(db,lid);s._event(db,lid,uid,'edit','📎 '+name)
            return {'ok':True,'id':token}
        return await run(save)

    @app.get('/api/shared/{lid}/items/{iid}/files/{aid}')
    async def download_file(lid:int,iid:int,aid:str,request:Request):
        uid=env['_shared_uid'](request)
        row=await run(lambda s,db:file_row(s,db,lid,iid,uid,aid,content=True))
        return file_response(row)

    @app.post('/api/shared/{lid}/items/{iid}/files/{aid}/download-ticket')
    async def download_ticket(lid:int,iid:int,aid:str,request:Request):
        uid=env['_shared_uid'](request)
        row=await run(lambda s,db:file_row(s,db,lid,iid,uid,aid))
        token=secrets.token_urlsafe(32)
        now=time.monotonic()
        with ticket_lock:
            for old,entry in list(tickets.items()):
                if entry[0]<=now:del tickets[old]
            if len(tickets)>=512:del tickets[next(iter(tickets))]
            tickets[token]=(now+DOWNLOAD_TTL,uid,lid,iid,aid,row['digest'])
        return JSONResponse({'ok':True,'path':'/miniapp/shared-file-download/'+token},headers={'Cache-Control':'private, no-store'})

    @app.get('/miniapp/shared-file-download/{token}')
    async def redeem_file_ticket(token:str):
        if not re.fullmatch(r'[A-Za-z0-9_-]{43}',token):
            raise HTTPException(404,'Ссылка недоступна')
        with ticket_lock:
            entry=tickets.get(token)
            if entry and entry[0]<=time.monotonic():
                del tickets[token];entry=None
        if not entry or not env['_gate_uid_ok'](entry[1]):
            raise HTTPException(404,'Ссылка недоступна')
        _,uid,lid,iid,aid,digest=entry
        row=await run(lambda s,db:file_row(s,db,lid,iid,uid,aid,content=True))
        if row['digest']!=digest:
            raise HTTPException(404,'Файл изменился')
        return file_response(row)

    @app.delete('/api/shared/{lid}/items/{iid}/files/{aid}')
    async def delete_file(lid:int,iid:int,aid:str,request:Request):
        uid=env['_shared_uid'](request)
        def remove(s,db):
            db.execute('BEGIN IMMEDIATE');access(s,db,lid,iid,uid)
            changed=db.execute('DELETE FROM shared_item_files WHERE id=? AND list_id=? AND item_id=?',(aid,lid,iid)).rowcount
            if changed:
                db.execute('UPDATE shared_items SET version=version+1,updated_at=? WHERE id=?',(int(time.time()),iid))
                s._bump(db,lid);s._event(db,lid,uid,'edit','📎 Файл удалён')
            return {'ok':True}
        return await run(remove)

    @app.get('/miniapp/shared-images.js')
    async def script(request:Request):
        from pathlib import Path
        return env['_app_html_response'](request,Path(__file__).with_name('miniapp_shared_images.js'),media_type='application/javascript; charset=utf-8',cache='no-cache')

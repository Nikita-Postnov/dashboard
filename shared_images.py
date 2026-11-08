"""Private images on shared-list items, stored with the backed-up shared SQLite data."""
import asyncio
import base64
from contextlib import closing
import hashlib
import io
import json
import re
import time
import threading
from fastapi import HTTPException, Request
from fastapi.responses import Response
from PIL import Image, ImageOps, UnidentifiedImageError

MAX_BYTES = 10 * 1024 * 1024
MAX_IMAGES = 4
DECODE_LOCK = threading.Lock()

def schema(db):
    db.execute('CREATE TABLE IF NOT EXISTS shared_item_images (id TEXT PRIMARY KEY, list_id INTEGER NOT NULL, item_id INTEGER NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, digest TEXT NOT NULL, data BLOB NOT NULL, thumbnail BLOB NOT NULL, created REAL NOT NULL)')
    db.execute('CREATE INDEX IF NOT EXISTS shared_item_images_item ON shared_item_images(list_id,item_id)')
    db.execute('CREATE TRIGGER IF NOT EXISTS shared_images_item_delete AFTER DELETE ON shared_items BEGIN DELETE FROM shared_item_images WHERE item_id=OLD.id; END')
    db.execute('CREATE TRIGGER IF NOT EXISTS shared_images_list_delete AFTER DELETE ON shared_lists BEGIN DELETE FROM shared_item_images WHERE list_id=OLD.id; END')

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

    @app.get('/api/shared/{lid}/images')
    async def images(lid:int,request:Request):
        uid=env['_shared_uid'](request)
        def read(s,db):
            s._require(db,lid,uid)
            items={}
            for row in db.execute('SELECT id,item_id,name,digest FROM shared_item_images WHERE list_id=? ORDER BY created,id',(lid,)):
                items.setdefault(str(row['item_id']),[]).append({'id':row['id'],'name':row['name'],'digest':row['digest']})
            return {'ok':True,'items':items}
        return await run(read)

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

    @app.get('/miniapp/shared-images.js')
    async def script(request:Request):
        from pathlib import Path
        return env['_app_html_response'](request,Path(__file__).with_name('miniapp_shared_images.js'),media_type='application/javascript; charset=utf-8',cache='no-cache')

"""Owner-scoped recognition jobs: short HTTP requests and durable preview results."""
import asyncio
from contextlib import closing
import hashlib
import json
import os
import re
import time
from fastapi import HTTPException
import colleagues
import attachment_text


class RecognitionJobs:
    def __init__(self,path,recognize):
        self.path,self.recognize=path,recognize
        self.tasks={}

    def connect(self):
        db=colleagues.connect(self.path())
        db.execute('CREATE TABLE IF NOT EXISTS colleague_recognition_jobs ('
                   'uid INTEGER NOT NULL, token TEXT NOT NULL, digest TEXT NOT NULL, '
                   'result TEXT, created REAL NOT NULL, worker INTEGER NOT NULL, PRIMARY KEY(uid,token))')
        db.commit()
        return db

    def validate_token(self,token):
        if not isinstance(token,str) or not re.fullmatch('[a-f0-9]{32}',token):
            raise HTTPException(422,'Обновить окно импорта')

    async def start(self,uid,token,raw,filename,start,end):
        self.validate_token(token)
        hasher=hashlib.sha256(raw);hasher.update(json.dumps([filename,start,end]).encode());digest=hasher.hexdigest()
        key=(uid,token)
        with closing(self.connect()) as db,db:
            db.execute('BEGIN IMMEDIATE')
            previous=db.execute('SELECT digest FROM colleague_recognition_jobs WHERE uid=? AND token=?',key).fetchone()
            if previous:
                if previous['digest']!=digest:raise HTTPException(409,'Эта попытка распознавания относится к другому файлу')
                return {'ok':True,'job':token}
            if any(slot[0]==uid for slot in attachment_text.RUNNING) or len(attachment_text.RUNNING)>=2:
                raise HTTPException(429,'Дождаться текущего распознавания')
            db.execute('DELETE FROM colleague_recognition_jobs WHERE result IS NOT NULL AND created<?',(time.time()-86400,))
            db.execute('INSERT INTO colleague_recognition_jobs VALUES(?,?,?,NULL,?,?)',(uid,token,digest,time.time(),os.getpid()))
        slot=(uid,'colleague-import',0,token)
        attachment_text.RUNNING.add(slot)
        async def run():
            try:
                try:
                    result={'ok':True,**(await asyncio.to_thread(self.recognize,raw,filename,start,end))}
                except ValueError as error:
                    result={'ok':False,'error':str(error)}
                except Exception:
                    result={'ok':False,'error':'Не удалось распознать файл. Повторить позже.'}
                with closing(self.connect()) as db,db:
                    db.execute('UPDATE colleague_recognition_jobs SET result=? WHERE uid=? AND token=?',(json.dumps(result,ensure_ascii=False),uid,token))
            finally:
                attachment_text.RUNNING.discard(slot)
        task=asyncio.create_task(run());self.tasks[key]=task
        def completed(done):
            self.tasks.pop(key,None)
            if not done.cancelled():done.exception()
        task.add_done_callback(completed)
        return {'ok':True,'job':token}

    def result(self,uid,token):
        self.validate_token(token)
        with closing(self.connect()) as db:
            row=db.execute('SELECT result,worker FROM colleague_recognition_jobs WHERE uid=? AND token=?',(uid,token)).fetchone()
        if not row:raise HTTPException(404,'Попытка распознавания не найдена. Выбрать файл и повторить.')
        if row['result'] is not None:return {'job':token,'status':'done',**json.loads(row['result'])}
        live=(uid,token) in self.tasks
        if row['worker']!=os.getpid():
            try:os.kill(row['worker'],0);live=True
            except ProcessLookupError:pass
            except PermissionError:live=True
        if not live:
            return {'ok':False,'job':token,'status':'done','error':'Распознавание прервано перезапуском сервера. Выбрать файл и повторить.'}
        return {'ok':True,'job':token,'status':'running'}

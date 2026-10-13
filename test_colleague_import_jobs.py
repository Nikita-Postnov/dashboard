import asyncio
import json
import os
import threading
import time
from fastapi import FastAPI,HTTPException
from fastapi.testclient import TestClient
import pytest
import colleague_import as C
from colleague_import_jobs import RecognitionJobs


def client_for(path):
    app=FastAPI()
    def identity(request):
        uid=request.headers.get('x-test-user')
        if uid not in ('1','2'):raise HTTPException(403,'Нет доступа')
        return int(uid)
    C.register(app,lambda:path,identity,{})
    return TestClient(app)


def start(client,token='a'*32,raw=b'%PDF-test',uid='1'):
    return client.post('/api/colleagues/import/recognize',headers={'x-test-user':uid,'Prefer':'respond-async','X-NPCore-Import-Request':token},files={'file':('contacts.pdf',raw,'application/pdf')},data={'start':'1','end':'1'})


def poll(client,token='a'*32,uid='1'):
    return client.get('/api/colleagues/import/recognize/'+token,headers={'x-test-user':uid})


def wait_done(client,token='a'*32):
    deadline=time.monotonic()+5
    while True:
        result=poll(client,token).json()
        if result.get('status')=='done':return result
        assert time.monotonic()<deadline
        time.sleep(.01)


def test_slow_pdf_returns_short_acceptance_private_poll_and_one_job_after_lost_reply(tmp_path,monkeypatch):
    release=threading.Event();seen=[]
    def recognize(raw,filename,start,end,env):
        seen.append((raw,start,end));assert release.wait(5)
        return {'items':[{'name':'Иван Иванов'}],'warnings':[]}
    monkeypatch.setattr(C,'recognize',recognize)
    try:
        with client_for(tmp_path/'db.sqlite') as client:
            before=time.monotonic();response=start(client);assert response.status_code==202 and time.monotonic()-before<1
            assert response.headers['cache-control']=='no-store'
            assert poll(client).json()['status']=='running'
            assert poll(client,uid='2').status_code==404
            assert client.get('/api/colleagues/import/recognize/'+'a'*32).status_code==403
            assert start(client).status_code==202
            assert start(client,raw=b'%PDF-other').status_code==409
            release.set();assert wait_done(client)['items'][0]['name']=='Иван Иванов'
            assert len(seen)==1
        with client_for(tmp_path/'db.sqlite') as restarted:
            assert poll(restarted).json()['items'][0]['name']=='Иван Иванов'
            assert start(restarted).status_code==202
            assert len(seen)==1
    finally:release.set()


@pytest.mark.parametrize('error',[ValueError('Некорректный PDF'),RuntimeError('internal-private-details')])
def test_worker_failure_is_json_and_releases_recognition_slot(tmp_path,monkeypatch,error):
    def failed(*args):raise error
    monkeypatch.setattr(C,'recognize',failed)
    with client_for(tmp_path/'db.sqlite') as client:
        assert start(client).status_code==202
        result=wait_done(client);assert result['ok'] is False
        assert 'internal-private-details' not in json.dumps(result)
        assert not any(slot[0]==1 and slot[1]=='colleague-import' for slot in C.attachment_text.RUNNING)


def test_unknown_job_and_restart_of_unfinished_work_are_explicit(tmp_path):
    manager=RecognitionJobs(lambda:tmp_path/'db.sqlite',lambda *args:None)
    with manager.connect() as db:db.execute('INSERT INTO colleague_recognition_jobs VALUES(1,?,?,NULL,?,?)',('a'*32,'hash',time.time(),os.getpid()))
    with client_for(tmp_path/'db.sqlite') as client:
        assert 'перезапуском' in poll(client).json()['error']
        assert poll(client,'b'*32).status_code==404
        assert poll(client,'not-a-token').status_code==422


def test_slots_limit_new_work_while_allowing_existing_job_retries(tmp_path,monkeypatch):
    C.attachment_text.RUNNING.add((1,'other-operation',0,''))
    try:
        with client_for(tmp_path/'db.sqlite') as client:assert start(client).status_code==429
    finally:C.attachment_text.RUNNING.discard((1,'other-operation',0,''))

def test_status_can_be_polled_from_another_live_worker(tmp_path,monkeypatch):
    manager=RecognitionJobs(lambda:tmp_path/'db.sqlite',lambda *args:None)
    with manager.connect() as db:db.execute('INSERT INTO colleague_recognition_jobs VALUES(1,?,?,NULL,?,?)',('a'*32,'hash',time.time(),os.getpid()+1000))
    checked=[]
    monkeypatch.setattr(os,'kill',lambda pid,signal:checked.append((pid,signal)))
    assert manager.result(1,'a'*32)['status']=='running'
    assert checked==[(os.getpid()+1000,0)]

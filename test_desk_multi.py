import sqlite3
import time
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
import desk_reminders

def test_two_pcs_and_independent_revoke(tmp_path):
    path=tmp_path/'reminders.db'
    with sqlite3.connect(path) as db:
        db.execute('CREATE TABLE reminders(id INTEGER,user_id INTEGER,enabled INTEGER,next_run_utc_ts INTEGER,text TEXT)')
        db.execute('INSERT INTO reminders VALUES(?,?,?,?,?)',(1,10,1,int(time.time())+60,'test'))
    app=FastAPI()
    @app.middleware('http')
    async def gate(req:Request,call_next):
        if not desk_reminders.native_route(req.method,req.url.path) and req.headers.get('X-Test-Uid'):
            req.state.uid=int(req.headers['X-Test-Uid'])
        return await call_next(req)
    async def done(rid, req): return {'ok':True}
    store=tmp_path/'links.db'
    desk_reminders.install(app,store_path=store,reminders_path=path,done_handler=done)
    c=TestClient(app);h={'X-Test-Uid':'10'}
    def pair(name):
        code=c.post('/api/desk/code',headers=h).json()['code']
        r=c.post('/api/desk/pair',json={'code':code,'name':name});assert r.status_code==200,r.text
        return r.json()['token']
    a=pair('Работа');b=pair('Дом')
    r=c.get('/api/desk/status',headers=h).json()['devices']
    assert {x['name'] for x in r}=={'Работа','Дом'}
    for token in a,b:
        assert len(c.get('/api/desk/reminders',headers={'Authorization':'Bearer '+token}).json()['items'])==1
    target=next(x['id'] for x in r if x['name']=='Работа')
    assert c.post('/api/desk/revoke',headers={**h,'Content-Type':'application/json'},json={'id':target}).status_code==200
    assert c.get('/api/desk/reminders',headers={'Authorization':'Bearer '+a}).status_code==401
    assert c.get('/api/desk/reminders',headers={'Authorization':'Bearer '+b}).status_code==200
    assert c.post('/api/desk/disconnect',headers={'Authorization':'Bearer '+b}).status_code==200
    assert c.get('/api/desk/status',headers=h).json()['devices']==[]

import ast
import datetime as dt
import importlib.util
import json
import sys
import types
import unittest
from pathlib import Path
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

HERE = Path(__file__).parent
import desk_link
import desk_companion as mod
from unittest.mock import patch

def token_uid(store, token, allowed):
    if token != 'secret':
        raise HTTPException(401, 'Unauthorized')
    return 123


class ServerTests(unittest.TestCase):
    def setUp(self):
        auth_patch = patch.object(desk_link, 'token_uid', token_uid)
        auth_patch.start()
        self.addCleanup(auth_patch.stop)
        self.data = [dict(id=1, text='Сделать отчёт', done=False, priority='high',
                          deadline_at=None, done_at='', list='default')]
        self.ai_calls=[]
        app=FastAPI()
        async def tasks(uid):
            self.assertEqual(uid,123)
            return [dict(x) for x in self.data]
        async def done(uid, tid):
            if not self.data[0]['done']:
                self.data[0]['done']=True
            else:
                self.data[0]['done']=False   # imitates original toggle endpoint
            return {'ok':True}
        async def create(uid, text):
            self.data.append(dict(id=2, text=text, done=False))
            return {'ok':True, 'id':2}
        async def ai(uid,msgs):
            self.ai_calls.append(msgs)
            return {'content':'Ответ из MiniApp', 'model':'existing'}
        mod.install(app,lambda:'store',lambda uid:uid==123,tasks,done,create,ai)
        self.client=TestClient(app)
        self.auth={'Authorization':'Bearer secret'}

    def test_missing_token_is_rejected(self):
        self.assertEqual(self.client.get('/api/desk/todos').status_code,401)
        self.assertEqual(self.client.post('/api/desk/chat',json={'text':'привет'}).status_code,401)

    def test_tasks_scoped_and_safe(self):
        r=self.client.get('/api/desk/todos',headers=self.auth)
        self.assertEqual(r.status_code,200)
        self.assertEqual(r.json()['items'][0]['text'],'Сделать отчёт')
        self.assertNotIn('_history',r.json()['items'][0])

    def test_done_is_idempotent(self):
        url='/api/desk/todos/1/done'
        self.assertEqual(self.client.post(url,headers=self.auth,json={}).json(),{'ok':True})
        self.assertEqual(self.client.post(url,headers=self.auth,json={}).json(),{'ok':True,'already_done':True})
        self.assertTrue(self.data[0]['done'])
        self.assertEqual(self.client.post('/api/desk/todos/9/done',headers=self.auth,json={}).status_code,404)

    def test_create_task(self):
        r=self.client.post('/api/desk/todos',headers=self.auth,json={'text':'Новая задача'})
        self.assertEqual(r.status_code,200)
        self.assertEqual(self.data[-1]['text'],'Новая задача')
        self.assertEqual(self.client.post('/api/desk/todos',headers=self.auth,json={'text':''}).status_code,422)

    def test_ai_reuses_server_callback(self):
        r=self.client.post('/api/desk/chat',headers=self.auth,json={'text':'Привет','history':[{'role':'user','content':'Как дела?'}]})
        self.assertEqual(r.json()['content'],'Ответ из MiniApp')
        self.assertIn('Николас',self.ai_calls[0][0]['content'])
        self.assertIn('Сделать отчёт',self.ai_calls[0][0]['content'])
        self.assertIn('данные для справки',self.ai_calls[0][0]['content'])
        self.assertEqual(self.ai_calls[0][-1]['content'],'Привет')
        self.assertEqual(self.client.post('/api/desk/chat',headers=self.auth,json={'text':'a'*1401}).status_code,422)

    def test_limiter(self):
        lim=mod.Limiter(2,10)
        lim.check(1,now=0)
        lim.check(1,now=1)
        with self.assertRaises(HTTPException):
            lim.check(1,now=2)
        lim.check(1,now=11)
if __name__=='__main__':
    unittest.main()

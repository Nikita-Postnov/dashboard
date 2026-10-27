"""Scoped record mutation regression tests: no database, real FastAPI router."""
import importlib
import sys
import types
import unittest
from unittest.mock import patch
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

if 'desk_link' not in sys.modules:
    sys.modules['desk_link'] = types.ModuleType('desk_link')
import desk_record_commands

class RecordsTests(unittest.TestCase):
    def setUp(self):
        self.rows = {
            101: {'reminders': {42: {'id': 42,'text': 'Позвонить','due':'2026-10-28 09:00','enabled':1}},
                  'tasks': {7: {'id':7,'text':'Отчёт', 'done':False}},
                  'notes': {5: {'id':5,'text':'Личная заметка'}},
                  'shared': {(12,3): {'id':3,'list_id':12,'text':'Молоко','list_title':'Покупки'}}},
            102: {'reminders': {42: {'id':42,'text':'Секрет другого пользователя','enabled':1}}}
        }
        self.deleted=[]
        def auth(store,token,allowed):
            user = {'t1':101,'t2':102}.get(token)
            if user is None:
                raise HTTPException(401,'no access')
            return user
        def get(uid,section,rid,list_id):
            return self.rows.get(uid,{}).get(section,{}).get((list_id,rid) if section=='shared' else rid)
        def delete(uid,section,rid,list_id):
            self.deleted.append((uid,section,rid,list_id))
            key=(list_id,rid) if section=='shared' else rid
            return {'ok':self.rows[uid][section].pop(key,None) is not None}
        self.patcher=patch.object(sys.modules['desk_link'],'token_uid',auth,create=True)
        self.patcher.start();self.addCleanup(self.patcher.stop)
        app=FastAPI()
        desk_record_commands.install(app,lambda:'store',lambda uid:True,get,delete)
        self.client=TestClient(app)

    def preview(self,section='reminders',rid=42,token='t1',list_id=0):
        return self.client.post('/api/desk/records/preview',headers={'Authorization':'Bearer '+token},
            json={'section':section,'id':rid,'list_id':list_id})

    def confirm(self,challenge,token='t1'):
        return self.client.post('/api/desk/records/delete',headers={'Authorization':'Bearer '+token},
            json={'confirm_token':challenge})

    def test_unauthorized_cannot_preview_or_delete(self):
        self.assertEqual(self.client.post('/api/desk/records/preview',json={'section':'reminders','id':42}).status_code,401)
        self.assertFalse(self.deleted)

    def test_preview_does_not_mutate(self):
        r=self.preview()
        self.assertEqual(r.status_code,200)
        self.assertEqual(r.json()['text'],'Позвонить')
        self.assertIn(42,self.rows[101]['reminders'])
        self.assertFalse(self.deleted)

    def test_only_owner_deletes_and_confirmation_is_single_use(self):
        ticket=self.preview().json()['confirm_token']
        self.assertEqual(self.confirm(ticket,'t2').status_code,409)
        self.assertFalse(self.deleted)
        self.assertEqual(self.confirm(ticket,'t1').status_code,200)
        self.assertEqual(self.deleted,[(101,'reminders',42,0)])
        self.assertEqual(self.confirm(ticket).status_code,409)

    def test_stale_preview_is_rejected(self):
        token=self.preview().json()['confirm_token']
        self.rows[101]['reminders'][42]['text']='Уточнённый текст'
        self.assertEqual(self.confirm(token).status_code,409)
        self.assertFalse(self.deleted)

    def test_cross_user_record_not_visible(self):
        self.rows[101]['reminders'].clear()
        self.assertEqual(self.preview().status_code,422)
        self.assertEqual(self.preview(token='t2').json()['text'],'Секрет другого пользователя')

    def test_notes_tasks_and_shared_list_scopes(self):
        for section,rid,lid in [('notes',5,0),('tasks',7,0),('shared',3,12)]:
            token=self.preview(section,rid,list_id=lid).json()['confirm_token']
            self.assertEqual(self.confirm(token).status_code,200)
        self.assertEqual(len(self.deleted),3)
        self.assertEqual(self.preview('shared',3,list_id=0).status_code,422)
        self.assertEqual(self.preview('shared',3,list_id=13).status_code,422)

    def test_rejects_bad_numbers_and_kind(self):
        for body in [{'section':'reminders','id':True},{'section':'reminders','id':-1},
                     {'section':'share','id':1}, {'section':'notes','id':1,'list_id':12}]:
            response=self.client.post('/api/desk/records/preview',headers={'Authorization':'Bearer t1'},json=body)
            self.assertEqual(response.status_code,422)

    def test_phrase_requires_number_and_delete_verb(self):
        parse=desk_record_commands.parse_delete_command
        for phrase in ['Какое напоминание 42?', 'Удали напоминание', 'Удалить общий список 12',
                       'Задача номер 7', 'Удалить запись №42']:
            self.assertIsNone(parse(phrase))
        self.assertEqual(parse('Удали напоминание номер 42'),{'intent':'record_delete','section':'reminders','id':42})
        self.assertEqual(parse('Удали пункт №3 из общего списка 12')['list_id'],12)
        self.assertEqual(parse('Удали напоминание номер сорок два')['id'],42)
        self.assertEqual(parse('Удали пункт три из общего списка двенадцать')['list_id'],12)

if __name__=='__main__': unittest.main()

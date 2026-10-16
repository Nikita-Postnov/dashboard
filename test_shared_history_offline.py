import sqlite3
import time
REMINDER_TS=int(time.time())+3600
import pytest
import dashboard as D
from test_shared_api import cl, _setup
from test_workspace_api import workspace, attachment_client


def test_history_is_private_paginated_and_survives_notification_cleanup(cl):
    lid = _setup(cl)
    item = cl(111,'POST',f'/api/shared/{lid}/items',{'text':'Молоко'})[1]['ids'][0]
    cl(222,'PATCH',f'/api/shared/items/{item}',{'done':True})
    first = cl(111,'GET',f'/api/shared/{lid}/history')[1]
    assert first['ok']
    assert first['items'][0]['action']=='done'
    assert first['items'][0]['actor']=='Мама'
    assert first['items'][0]['text']=='Молоко'
    assert cl(333,'GET',f'/api/shared/{lid}/history')[0]==403
    S=D._shared()
    with sqlite3.connect(D.DB_PATH) as c:
        c.execute('DELETE FROM shared_events')
    #НП: Содержимое журнала одинаково, права удаления зависят от роли.
    member_history = cl(222,'GET',f'/api/shared/{lid}/history')[1]
    assert member_history['items'] == first['items']
    assert member_history['next_before'] == first['next_before']
    assert first['can_delete'] is True
    assert member_history['can_delete'] is False
    S.init_db()
    #НП: Содержимое журнала одинаково, права удаления зависят от роли.
    member_history = cl(222,'GET',f'/api/shared/{lid}/history')[1]
    assert member_history['items'] == first['items']
    assert member_history['next_before'] == first['next_before']
    assert first['can_delete'] is True
    assert member_history['can_delete'] is False
    for i in range(52):S.add_items(lid,111,[f'Пункт {i}'])
    page=cl(111,'GET',f'/api/shared/{lid}/history')[1]
    older=cl(111,'GET',f"/api/shared/{lid}/history?before={page['next_before']}")[1]
    assert len(page['items'])==50 and older['items']
    assert not {x['id'] for x in page['items']} & {x['id'] for x in older['items']}
    cl(222,'POST',f'/api/shared/{lid}/leave')
    assert cl(222,'GET',f'/api/shared/{lid}/history')[0]==403


def test_offline_shared_edit_receipt_and_conflict(cl,tmp_path,monkeypatch):
    monkeypatch.setattr(D,'_NOTES_PATH',str(tmp_path/'notes.json'))
    lid=_setup(cl)
    iid=cl(111,'POST',f'/api/shared/{lid}/items',{'text':'Хлеб'})[1]['ids'][0]
    envelope={'path':f'/api/shared/items/{iid}','method':'PATCH','body':{'text':'Батон'},'base':{'version':1},'request_id':'shared-offline-edit-0001'}
    first=cl(222,'POST','/api/workspace/update',envelope)
    assert first[1]['ok']
    assert cl(222,'POST','/api/workspace/update',envelope)==first
    history=cl(111,'GET',f'/api/shared/{lid}/history')[1]['items']
    assert len([x for x in history if x['action']=='edit'])==1
    stale=dict(envelope,request_id='shared-offline-edit-0002',body={'done':True})
    assert cl(222,'POST','/api/workspace/update',stale)[0]==409
    assert not cl(111,'GET',f'/api/shared/{lid}')[1]['items'][0]['done']


def test_personal_offline_edit_retries_and_preserves_other_device(workspace):
    (client,*_),_,_=workspace
    created=client.post('/api/workspace/create',json={'path':'/api/notes','body':{'text':'До'},'request_id':'personal-offline-create-01'}).json()
    iid=created['id']
    envelope={'path':f'/api/notes/{iid}','method':'PUT','body':{'text':'После','tags':[]},'base':{'text':'До','tags':[]},'request_id':'personal-offline-update-01'}
    r=client.post('/api/workspace/update',json=envelope)
    assert r.json()['ok']
    assert client.post('/api/workspace/update',json=envelope).json()==r.json()
    assert client.put(f'/api/notes/{iid}',json={'text':'Другое устройство','tags':[]}).json()['ok']
    stale=dict(envelope,request_id='personal-offline-update-02',base={'text':'После','tags':[]})
    r=client.post('/api/workspace/update',json=stale)
    assert r.status_code==409 and r.json()['review']
    assert next(x for x in client.get('/api/notes').json() if x['id']==iid)['text']=='Другое устройство'
    client.headers['X-Telegram-Init-Data']='uid:333'
    assert client.post('/api/workspace/update',json=dict(envelope,request_id='other-user-update-0001')).status_code==404

@pytest.mark.parametrize('kind,path,body,base',[
 ('todo','/api/todos',{'text':'Дело','list':'default'}, {'text':'Дело','list':'default','done':False,'priority':'normal','deadline_at':None,'subtasks':[]}),
 ('shop','/api/shop',{'text':'Покупка'}, {'text':'Покупка','done':False}),
 ('reminder','/api/reminders',{'text':'Напомнить','at_ts':REMINDER_TS}, {'text':'Напомнить','next_run_utc_ts':REMINDER_TS,'kind':'once'}),
])
def test_other_offline_edit_types_and_stale_baseline(workspace,kind,path,body,base):
    (client,*_),_,_=workspace
    created=client.post('/api/workspace/create',json={'path':path,'body':body,'request_id':'offline-types-create-'+kind}).json()
    assert created['ok']
    envelope={'path':path+'/'+str(created['id']),'method':'PUT' if kind=='todo' else 'PATCH','body':{'text':'Изменено',**({'list':'default'} if kind=='todo' else {})},'base':base,'request_id':'offline-types-update-'+kind}
    result=client.post('/api/workspace/update',json=envelope)
    assert result.json()['ok'],result.text
    assert client.post('/api/workspace/update',json=envelope).json()==result.json()
    stale=client.post('/api/workspace/update',json=dict(envelope,request_id='offline-types-conflict-'+kind))
    assert stale.status_code==409


def test_delete_single_shared_history_event_api(cl):
    #НП: Проверяем удаление события через API на изолированной базе.
    lid = _setup(cl)

    item = cl(111, 'POST', f'/api/shared/{lid}/items',
              {'text': 'Тестовая покупка'})[1]['ids'][0]
    cl(222, 'PATCH', f'/api/shared/items/{item}', {'done': True})

    history = cl(111, 'GET', f'/api/shared/{lid}/history')[1]
    assert history['can_delete'] is True
    assert cl(222, 'GET', f'/api/shared/{lid}/history')[1]['can_delete'] is False

    events = history['items']
    assert len(events) >= 2
    selected = events[0]['id']
    preserved = events[1]['id']

    #НП: Участник не имеет права удалять журнал.
    assert cl(222, 'DELETE', f'/api/shared/{lid}/history/{selected}')[0] == 403

    #НП: Владелец удаляет ровно одно событие.
    status, result = cl(111, 'DELETE',
                        f'/api/shared/{lid}/history/{selected}')
    assert status == 200
    assert result == {'ok': True, 'deleted': selected}

    remaining = cl(111, 'GET', f'/api/shared/{lid}/history')[1]['items']
    ids = [event['id'] for event in remaining]
    assert selected not in ids
    assert preserved in ids

    #НП: Основной пункт общего списка остаётся доступным.
    detail = cl(111, 'GET', f'/api/shared/{lid}')[1]
    assert any(entry['id'] == item for entry in detail['items'])

    D._shared().init_db()
    remaining = cl(111, 'GET', f'/api/shared/{lid}/history')[1]['items']
    assert selected not in [event['id'] for event in remaining]

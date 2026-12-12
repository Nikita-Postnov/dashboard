import json
import pytest
from test_task_order import tasks, attachment_client

def payload(client, value, ids=(1,3)):
    rows=client.get('/api/todos').json()
    return {'type':'todo','action':'shift_deadline','ids':list(ids),'value':value,
            'expected':[{'id':r['id'],'revision':r['_revision']} for r in rows if r['id'] in ids]}

def test_shift_preserves_time_unscheduled_and_foreign_records(tasks):
    client,path,before=tasks
    response=client.post('/api/records/bulk',json=payload(client,2))
    assert response.status_code==200, response.text
    assert response.json()['count']==1
    saved=json.loads(path.read_text())
    assert saved['111']['default'][0]['deadline_at']==1800000000+172800
    assert saved['111']['default'][0]['attachments']==before['111']['default'][0]['attachments']
    assert saved['111']['Работа']==before['111']['Работа']
    assert saved['333']==before['333']
    response=client.post('/api/records/bulk',json=payload(client,-2))
    assert response.status_code==200
    assert json.loads(path.read_text())['111']['default'][0]['deadline_at']==1800000000

@pytest.mark.parametrize('value',[0,366,-366,True,1.5,'2'])
def test_invalid_shift_never_writes(tasks,value):
    client,path,_=tasks
    body=payload(client,value)
    before=path.read_bytes()
    assert client.post('/api/records/bulk',json=body).status_code==422
    assert path.read_bytes()==before

def test_stale_and_foreign_shift_never_writes(tasks):
    client,path,_=tasks
    body=payload(client,1)
    body['expected'][0]['revision']='0'*64
    before=path.read_bytes()
    assert client.post('/api/records/bulk',json=body).status_code==409
    assert path.read_bytes()==before
    body=payload(client,1)
    client.headers['X-Telegram-Init-Data']='uid:333'
    assert client.post('/api/records/bulk',json=body).status_code in (404,409)
    assert path.read_bytes()==before

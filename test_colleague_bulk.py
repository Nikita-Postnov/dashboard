import pytest
from test_colleagues import contacts

ONE={'x-test-user':'1'}
TWO={'x-test-user':'2'}

def add(client,name,headers=ONE):
    return client.post('/api/colleagues',json={'name':name},headers=headers).json()['id']

def remove(client,rows,token='a'*32,headers=ONE):
    return client.post('/api/colleagues/bulk-delete',json={'request_id':token,'items':rows},headers=headers)

def row(rid,version=1): return {'id':rid,'version':version}

def test_bulk_delete_is_private_atomic_and_replays_without_deleting_new_contacts(contacts):
    a,b,other=add(contacts,'Анна'),add(contacts,'Борис'),add(contacts,'Другой',TWO)
    assert remove(contacts,[row(a),row(other)]).status_code==404
    assert len(contacts.get('/api/colleagues',headers=ONE).json()['items'])==2
    result=remove(contacts,[row(a),row(b)]).json()
    assert result=={'ok':True,'deleted':2}
    new=add(contacts,'Новый')
    assert remove(contacts,[row(b),row(a)]).json()==result
    assert remove(contacts,[row(new)]).status_code==409
    assert [i['id'] for i in contacts.get('/api/colleagues',headers=ONE).json()['items']]==[new]
    assert len(contacts.get('/api/colleagues',headers=TWO).json()['items'])==1

def test_one_changed_card_prevents_the_entire_delete(contacts):
    a,b=add(contacts,'Анна'),add(contacts,'Борис')
    assert contacts.put(f'/api/colleagues/{b}',headers=ONE,json={'name':'Изменено','version':1}).status_code==200
    assert remove(contacts,[row(a),row(b)]).status_code==409
    assert len(contacts.get('/api/colleagues',headers=ONE).json()['items'])==2
    assert remove(contacts,[row(a),row(b,2)]).json()['deleted']==2

@pytest.mark.parametrize('rows',[[],[{'id':True,'version':1}],[{'id':1,'version':False}], [row(1),row(1)],'all'])
def test_invalid_selection_is_rejected(contacts,rows):
    add(contacts,'Анна')
    assert remove(contacts,rows).status_code==422
    assert len(contacts.get('/api/colleagues',headers=ONE).json()['items'])==1

def test_bulk_delete_requires_authenticated_actor(contacts):
    rid=add(contacts,'Анна')
    assert remove(contacts,[row(rid)],headers={}).status_code==403

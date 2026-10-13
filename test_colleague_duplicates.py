import concurrent.futures
from test_colleagues import contacts
H={'x-test-user':'1'}
def add(c,body):return c.post('/api/colleagues',json=body,headers=H)
def rows(c):return c.get('/api/colleagues',headers=H).json()['items']
def test_name_and_contact_match_scope_and_explicit_separate_person(contacts):
    body={'name':'Пётр Иванов','contact':'+7 (999) 111-22-33'};rid=add(contacts,body).json()['id']
    for changed in [dict(body,name='  ПЕТР   ИВАНОВ ',contact=''),dict(body,name='Другое имя',contact='+79991112233')]:
        response=add(contacts,changed);assert response.status_code==409
        assert response.json()['duplicate'] and response.json()['matches'][0]['id']==rid
    assert len(rows(contacts))==1
    assert contacts.post('/api/colleagues',json=body,headers={'x-test-user':'2'}).status_code==200
    response=add(contacts,dict(body,allow_duplicate=True,duplicate_matches=[{'id':rid,'version':1}],request_id='b'*32))
    assert response.status_code==200 and len(rows(contacts))==2
    assert add(contacts,dict(body,allow_duplicate=True,duplicate_matches=[{'id':rid,'version':1}])).status_code==409

def test_lost_reply_replay_and_stale_confirmation(contacts):
    body={'name':'Анна','request_id':'a'*32};first=add(contacts,body).json()
    assert add(contacts,body).json()==first and len(rows(contacts))==1
    assert add(contacts,dict(body,name='Другой')).status_code==409
    contacts.put('/api/colleagues/'+str(first['id']),json={'name':'Анна','position':'QA','version':1},headers=H)
    assert add(contacts,{'name':'Анна','allow_duplicate':True,'duplicate_matches':[{'id':first['id'],'version':1}]}).status_code==409
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        result=list(pool.map(lambda _:add(contacts,{'name':'Иван'}).status_code,range(2)))
    assert sorted(result)==[200,409]

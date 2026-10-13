import concurrent.futures
import pytest
import dashboard as D
import shared_templates as T
from test_shared_api import cl


def catalog(cl,uid=111):
    status,data=cl(uid,'GET','/api/shared/templates')
    assert status==200 and data['ok']
    return data


def create(cl,key,uid=111,token='a'*32,version=1):
    return cl(uid,'POST',f'/api/shared/templates/presets/{key}/create',
              {'title':'Мой список','version':version,'request_id':token})


def test_catalog_available_to_every_account_without_personal_copies(cl):
    first=catalog(cl)
    assert first['templates']==[]
    assert [p['title'] for p in first['presets']]==['Продукты на неделю','Поездка','Уборка дома','Рабочий день','Переезд','Подготовка к празднику']
    assert catalog(cl,222)==first and catalog(cl,333)==first
    assert cl(None,'GET','/api/shared/templates')[0]==403
    changed=T.preset_catalog();changed[0]['items'][0]['text']='Изменено'
    assert catalog(cl)==first


@pytest.mark.parametrize('key',['groceries-week','trip','cleaning','workday','moving','celebration'])
def test_preset_creates_an_editable_private_list_with_groups_order_and_quantities(cl,key):
    preset=next(p for p in catalog(cl)['presets'] if p['id']==key)
    status,created=create(cl,key)
    assert status==200 and created['ok']
    data=cl(111,'GET',f"/api/shared/{created['id']}")[1]
    assert data['title']=='Мой список' and data['kind']==preset['kind']
    assert len(data['members'])==1 and data['members'][0]['me']
    assert [g['title'] for g in data['groups']]==[g['title'] for g in preset['groups']]
    assert [i['text'] for i in data['items']]==[i['text'] for i in preset['items']]
    assert [(i['quantity'],i['unit']) for i in data['items']]==[(i['quantity'],i['unit']) for i in preset['items']]
    assert [i['group_id'] for i in data['items']]==[data['groups'][i['group']]['id'] for i in preset['items']]
    assert not any(i['done'] for i in data['items']) and data['personal_reminder_summary']==[]
    assert cl(222,'GET',f"/api/shared/{created['id']}")[0]==403
    item=data['items'][0];assert cl(111,'PATCH',f"/api/shared/items/{item['id']}",{'text':'Моя правка'})[1]['ok']
    assert next(p for p in catalog(cl)['presets'] if p['id']==key)==preset
    assert catalog(cl)['templates']==[]


def test_lost_reply_after_restart_and_concurrent_creation_reuse_one_list(cl):
    first=create(cl,'trip')
    D._shared_mod=None
    assert create(cl,'trip')==first
    assert create(cl,'moving')[0]==409
    core=D._shared();body={'title':'Список','version':1,'request_id':'b'*32}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results=list(pool.map(lambda _:T.execute(core,111,'use-preset','cleaning',body),range(4)))
    assert results==[results[0]]*4
    assert len(core.lists_for(111)['lists'])==2
    assert create(cl,'trip',222)[1]['id']!=first[1]['id']


def test_invalid_preset_version_and_limits(cl,monkeypatch):
    assert create(cl,'unknown')[0]==404
    assert create(cl,'trip',version=2)[0]==409
    assert create(cl,'trip',token='invalid')[0]==422
    assert cl(111,'GET','/api/shared')[1]['lists']==[]
    monkeypatch.setattr(D._shared(),'MAX_LISTS_PER_USER',0)
    assert create(cl,'trip')[0]==422
    assert cl(111,'GET','/api/shared')[1]['lists']==[]


def test_request_payload_cannot_replace_builtin_items_or_groups(cl):
    before=catalog(cl)['presets']
    status,created=cl(111,'POST','/api/shared/templates/presets/trip/create',
        {'title':'Поездка','version':1,'request_id':'e'*32,'kind':'shop','groups':[],'items':[{'text':'Подмена'}]})
    assert status==200 and created['ok']
    data=cl(111,'GET',f"/api/shared/{created['id']}")[1]
    assert data['kind']=='todo' and data['groups']
    assert all(item['text']!='Подмена' for item in data['items'])
    assert catalog(cl)['presets']==before

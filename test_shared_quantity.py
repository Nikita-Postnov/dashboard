import dashboard as D
from test_shared_api import cl,_setup
from test_android_widget import widget,connect
from test_shared_templates import capture,detail

def test_http_quantity_template_and_conflict(cl):
    lid=_setup(cl);added=cl(111,'POST',f'/api/shared/{lid}/items',{'text':'Картофель','quantity':'1,5','unit':'кг'})
    assert added[1]['ok'];iid=added[1]['ids'][0]
    first=detail(cl,lid,222)['items'][0];assert first['quantity']=='1.5'
    body={'quantity':'2.5','unit':'кг','version':first['version']}
    assert cl(222,'PATCH',f'/api/shared/items/{iid}',body)[1]['ok']
    assert cl(111,'PATCH',f'/api/shared/items/{iid}',body)[1]['ok']
    assert cl(111,'PATCH',f'/api/shared/items/{iid}',dict(body,quantity='9'))[0]==409
    assert cl(333,'PATCH',f'/api/shared/items/{iid}',body)[0]==403
    assert capture(cl,lid)[1]['ok']
    template=cl(111,'GET','/api/shared/templates')[1]['templates'][0]
    copied=cl(111,'POST',f"/api/shared/templates/{template['id']}/create",{'title':'Ещё покупки','version':1,'request_id':'f'*32})[1]
    assert detail(cl,copied['id'])['items'][0]['quantity']=='2.5'
    assert detail(cl,copied['id'])['items'][0]['unit']=='кг'
    D._shared_mod=None;assert detail(cl,lid)['items'][0]['quantity']=='2.5'

def test_existing_android_widget_displays_quantity_with_stable_identity(widget):
    client,core,lid,_=widget;auth,_,_=connect(client,lid)
    item=core.list_detail(lid,111)['items'][0];core.set_quantity(item['id'],111,'2.5','кг',item['version'])
    data=client.get('/api/widget/list',headers=auth).json();shown=next(i for i in data['items'] if i['id']==item['id'])
    assert shown['text']=='Молоко — 2,5 кг' and shown['version']==2 and 'uid' not in shown

def test_offline_absolute_quantity_receipt_survives_retry_and_refuses_stale_edit(cl,tmp_path,monkeypatch):
    monkeypatch.setattr(D,'_NOTES_PATH',str(tmp_path/'notes.json'))
    lid=_setup(cl);iid=cl(111,'POST',f'/api/shared/{lid}/items',{'text':'Хлеб'})[1]['ids'][0]
    envelope={'path':f'/api/shared/items/{iid}','method':'PATCH','body':{'quantity':'3','unit':'шт','version':1},'base':{'version':1},'request_id':'quantity-offline-edit-0001'}
    first=cl(222,'POST','/api/workspace/update',envelope);assert first[1]['ok']
    D._shared_mod=None;assert cl(222,'POST','/api/workspace/update',envelope)==first
    assert detail(cl,lid)['items'][0]['quantity']=='3'
    stale=dict(envelope,request_id='quantity-offline-edit-0002',body={'quantity':'9','unit':'шт','version':1})
    assert cl(222,'POST','/api/workspace/update',stale)[0]==409
    assert detail(cl,lid)['items'][0]['quantity']=='3'

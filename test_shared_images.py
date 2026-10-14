import base64
import io
import pytest
from PIL import Image
from test_android_widget import widget, tg, connect


def picture():
    out=io.BytesIO();Image.new('RGBA',(400,300),(200,30,70,150)).save(out,'PNG');return out.getvalue()

def upload(client,lid,iid,token='a'*32,uid=111,raw=None):
    return client.post(f'/api/shared/{lid}/items/{iid}/images',headers={**tg(uid),'X-NPCore-Image-Request':token},files={'file':('фото.png',raw or picture(),'image/png')})

def test_images_are_shared_only_with_active_members_and_originals_stay_intact(widget):
    client,core,lid,other=widget;iid=core.list_detail(lid,111)['items'][0]['id']
    raw=picture();revision=core.list_rev(lid,111);assert upload(client,lid,iid,raw=raw).status_code==200
    assert core.list_rev(lid,111)>revision
    assert upload(client,lid,iid,raw=raw).json()['id']=='a'*32
    data=client.get(f'/api/shared/{lid}/images',headers=tg()).json();assert len(data['items'][str(iid)])==1
    url=f'/api/shared/{lid}/items/{iid}/images/'+ 'a'*32
    response=client.get(url,headers=tg());assert response.content==raw and response.headers['content-type']=='image/png'
    assert client.get(url,headers=tg(333)).status_code==403
    core.invite(lid,111,222);core.respond_invite(lid,222,True)
    assert client.get(url,headers=tg(222)).content==raw
    thumb=client.get(url+'?thumb=true',headers=tg(222));image=Image.open(io.BytesIO(thumb.content));assert image.width<=160 and image.height<=120
    assert client.get(f'/api/shared/{other}/items/{iid}/images/'+'a'*32,headers=tg()).status_code==404
    assert client.delete(url,headers=tg(333)).status_code==403
    assert client.delete(url,headers=tg(222)).json()['ok']
    assert client.get(url,headers=tg()).status_code==404


def test_widget_thumbnail_is_scoped_and_removed_with_the_item(widget):
    client,core,lid,other=widget;iid=core.list_detail(lid,111)['items'][0]['id'];assert upload(client,lid,iid).status_code==200
    auth,_,_=connect(client,lid);data=client.get('/api/widget/list',headers=auth).json();value=next(i for i in data['items'] if i['id']==iid)['image_preview'];assert Image.open(io.BytesIO(base64.b64decode(value))).width<=160
    other_auth,_,_=connect(client,other);assert all('image_preview' not in i for i in client.get('/api/widget/list',headers=other_auth).json()['items'])
    core.delete_item(iid,111)
    with core._connect() as db:assert db.execute('SELECT COUNT(*) FROM shared_item_images').fetchone()[0]==0


def test_bad_files_and_retry_payload_changes_are_rejected(widget):
    client,core,lid,other=widget;iid=core.list_detail(lid,111)['items'][0]['id']
    assert upload(client,lid,iid,raw=b'not an image').status_code==422
    assert upload(client,lid,iid).status_code==200
    out=io.BytesIO();Image.new('RGB',(10,10),'blue').save(out,'JPEG');assert upload(client,lid,iid,raw=out.getvalue()).status_code==409
    for token in ['b'*32,'c'*32,'d'*32]:assert upload(client,lid,iid,token).status_code==200
    assert upload(client,lid,iid,'e'*32).status_code==422
    assert client.get('/miniapp/shared-images.js').status_code==200


def test_images_on_both_shared_tasks_and_purchases(widget):
    client, core, shopping_list, _ = widget
    created = client.post('/api/shared', headers=tg(), json={'title': 'Совместные задачи', 'kind': 'todo'})
    assert created.status_code == 200 and created.json()['ok']
    task_list = created.json()['id']

    for number, lid in enumerate((shopping_list, task_list)):
        added = client.post(f'/api/shared/{lid}/items', headers=tg(), json={'text': 'Пункт с фотографией'})
        assert added.status_code == 200 and added.json()['ok']
        iid = added.json()['ids'][0]
        token = str(number + 1) * 32
        assert upload(client, lid, iid, token=token).status_code == 200
        listing = client.get(f'/api/shared/{lid}/images', headers=tg())
        assert listing.status_code == 200
        assert listing.json()['items'][str(iid)][0]['id'] == token
        auth, _, _ = connect(client, lid)
        snapshot = client.get('/api/widget/list', headers=auth)
        assert snapshot.status_code == 200
        preview = next(row for row in snapshot.json()['items'] if row['id'] == iid)['image_preview']
        assert Image.open(io.BytesIO(base64.b64decode(preview))).width <= 160

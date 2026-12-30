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


def test_replace_shared_image_preserves_identity_and_updates_preview(widget):
    client,core,lid,other=widget
    iid=core.list_detail(lid,111)['items'][0]['id']
    original=picture()
    assert upload(client,lid,iid,raw=original).status_code==200
    url=f"/api/shared/{lid}/items/{iid}/images/"+'a'*32
    listing=client.get(f"/api/shared/{lid}/images",headers=tg()).json()
    expected=listing["items"][str(iid)][0]["digest"]
    assert len(expected)==64
    out=io.BytesIO()
    Image.new('RGB',(35,25),'blue').save(out,'JPEG')
    updated=out.getvalue()
    before=core.list_rev(lid,111)
    response=client.put(url,headers={**tg(),'X-NPCore-Image-Expected-Digest':expected},
                        files={'file':('новое.jpg',updated,'image/jpeg')})
    assert response.status_code==200 and response.json()['ok']
    assert response.json()['id']=='a'*32
    assert core.list_rev(lid,111)>before
    assert client.get(url,headers=tg()).content==updated
    after=client.get(f"/api/shared/{lid}/images",headers=tg()).json()["items"][str(iid)]
    assert len(after)==1 and after[0]['id']=='a'*32
    assert after[0]['name']=='новое.jpg'
    assert after[0]['digest']!=expected
    preview=client.get(url+'?thumb=true',headers=tg())
    assert preview.status_code==200
    assert Image.open(io.BytesIO(preview.content)).width<=160
    assert client.put(url,headers={**tg(),'X-NPCore-Image-Expected-Digest':expected},
                      files={'file':('новое.jpg',updated,'image/jpeg')}).json().get('unchanged')


def test_replace_shared_image_checks_version_permissions_and_bad_file(widget):
    client,core,lid,other=widget
    iid=core.list_detail(lid,111)['items'][0]['id']
    assert upload(client,lid,iid).status_code==200
    url=f"/api/shared/{lid}/items/{iid}/images/"+'a'*32
    expected=client.get(f"/api/shared/{lid}/images",headers=tg()).json()['items'][str(iid)][0]['digest']
    raw=client.get(url,headers=tg()).content
    changed=io.BytesIO()
    Image.new('RGB',(30,20),'green').save(changed,'PNG')
    next_file=changed.getvalue()
    for headers, body, status in [
        (tg(), next_file, 422),
        ({**tg(),'X-NPCore-Image-Expected-Digest':'f'*64}, next_file, 409),
        ({**tg(333),'X-NPCore-Image-Expected-Digest':expected}, next_file, 403),
        ({**tg(),'X-NPCore-Image-Expected-Digest':expected}, b'invalid', 422),
    ]:
        result=client.put(url,headers=headers,files={'file':('new.png',body,'image/png')})
        assert result.status_code==status
    assert client.get(url,headers=tg()).content==raw
    assert client.get(f"/api/shared/{lid}/items/{iid}/images/"+'f'*32,
                      headers=tg()).status_code==404


def file_upload(client,lid,iid,uid=111,token='1'*32,name='Билет.pdf',raw=b'%PDF-1.7\nSynthetic ticket'):
    return client.post(f'/api/shared/{lid}/items/{iid}/files',headers={**tg(uid),'X-NPCore-File-Request':token},files={'file':(name,raw,'application/pdf')})


def test_shared_document_and_photo_are_independent_downloads(widget):
    client,core,lid,other=widget;iid=core.list_detail(lid,111)['items'][0]['id']; raw=b'%PDF-1.7\nSynthetic ticket'
    assert upload(client,lid,iid).status_code==200
    before=core.list_rev(lid,111);assert file_upload(client,lid,iid,raw=raw).status_code==200;assert core.list_rev(lid,111)>before
    assert file_upload(client,lid,iid,raw=raw).status_code==200
    assert file_upload(client,lid,iid,raw=b'changed').status_code==409
    assert file_upload(client,lid,iid,name='other.pdf',raw=raw).status_code==409
    listing=client.get(f'/api/shared/{lid}/images',headers=tg()).json()
    assert len(listing['items'][str(iid)])==1 and len(listing['files'][str(iid)])==1
    assert listing['files'][str(iid)][0]['name']=='Билет.pdf' and listing['files'][str(iid)][0]['size']==len(raw)
    url=f'/api/shared/{lid}/items/{iid}/files/'+'1'*32
    response=client.get(url,headers=tg());assert response.status_code==200 and response.content==raw
    assert response.headers['content-type']=='application/octet-stream' and response.headers['content-disposition'].startswith('attachment;')
    assert response.headers['x-content-type-options']=='nosniff' and 'no-store' in response.headers['cache-control']
    assert client.get(url).status_code==403 and client.get(url,headers=tg(333)).status_code==403
    assert client.get(f'/api/shared/{other}/items/{iid}/files/'+'1'*32,headers=tg()).status_code==404
    assert client.get(f'/api/shared/{lid}/files',headers=tg(333)).status_code==403
    core.invite(lid,111,222);core.respond_invite(lid,222,True)
    assert client.get(url,headers=tg(222)).content==raw
    assert client.delete(url,headers=tg(333)).status_code==403
    assert client.delete(url,headers=tg(222)).status_code==200
    assert client.get(url,headers=tg()).status_code==404
    assert client.get(f'/api/shared/{lid}/items/{iid}/images/'+'a'*32,headers=tg()).status_code==200
    # The old image-only widget still gets the original thumbnail, not the document.
    auth,_,_=connect(client,lid);assert 'image_preview' in client.get('/api/widget/list',headers=auth).json()['items'][0]


def test_native_document_ticket_is_private_file_scoped_expires_and_rechecks_membership(widget,monkeypatch):
    import shared_images as S
    client,core,lid,_=widget;iid=core.list_detail(lid,111)['items'][0]['id'];assert file_upload(client,lid,iid).status_code==200
    url=f'/api/shared/{lid}/items/{iid}/files/'+'1'*32+'/download-ticket'
    assert client.post(url).status_code==403 and client.post(url,headers=tg(333)).status_code==403
    core.invite(lid,111,222);core.respond_invite(lid,222,True)
    ticket=client.post(url,headers=tg(222)).json()['path'];assert len(ticket.rsplit('/',1)[1])==43
    assert 'uid:' not in ticket and 'tgauth' not in ticket
    assert client.get(ticket).status_code==200 and client.get(ticket).headers['content-disposition'].startswith('attachment;')
    assert client.get('/miniapp/shared-file-download/'+'x'*43).status_code==404
    core.remove_member(lid,111,222);assert client.get(ticket).status_code==403
    monkeypatch.setattr(S,'DOWNLOAD_TTL',0);expired=client.post(url,headers=tg()).json()['path'];assert client.get(expired).status_code==404


def test_document_type_size_limits_and_cleanup_on_item_and_list(widget,monkeypatch):
    import shared_images as S
    client,core,lid,other=widget;iid=core.list_detail(lid,111)['items'][0]['id']
    for name in ['bad.exe','x.html','x.svg','noextension']:
        assert file_upload(client,lid,iid,name=name).status_code==422
    monkeypatch.setattr(S,'MAX_BYTES',100)
    assert file_upload(client,lid,iid,raw=b'x'*101).status_code==413
    assert file_upload(client,lid,iid,raw=b'').status_code==413
    response=client.post(f'/api/shared/{lid}/items/{iid}/files',headers={**tg(),'X-NPCore-File-Request':'6'*32,'Content-Length':'10'},files={'file':('huge.pdf',b'x'*70000,'application/pdf')})
    assert response.status_code==413
    monkeypatch.setattr(S,'MAX_LIST_FILE_BYTES',30)
    assert file_upload(client,lid,iid,raw=b'x'*20).status_code==200
    assert file_upload(client,lid,iid,token='2'*32,raw=b'x'*20).status_code==413
    monkeypatch.setattr(S,'MAX_LIST_FILE_BYTES',1000)
    for n in range(2,5):assert file_upload(client,lid,iid,token=str(n)*32,raw=b'ticket').status_code==200
    assert file_upload(client,lid,iid,token='5'*32).status_code==422
    core.delete_item(iid,111)
    with core._connect() as db:assert db.execute('SELECT COUNT(*) FROM shared_item_files').fetchone()[0]==0
    iid2=core.list_detail(other,111)['items'][0]['id'];assert file_upload(client,other,iid2).status_code==200
    core.archive_list(other,111)
    assert client.get(f'/api/shared/{other}/files',headers=tg()).status_code==403
    with core._connect() as db:db.execute('DELETE FROM shared_lists WHERE id=?',(other,))
    with core._connect() as db:assert db.execute('SELECT COUNT(*) FROM shared_item_files').fetchone()[0]==0

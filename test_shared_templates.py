import concurrent.futures
import pytest
import dashboard as D
import shared_templates as T
from test_shared_api import cl, _setup


def detail(cl, lid, uid=111):
    return cl(uid, 'GET', f'/api/shared/{lid}')[1]


def capture(cl, lid, uid=111, token='a'*32):
    return cl(uid, 'POST', f'/api/shared/{lid}/template', {'title': 'Поездка', 'expected_rev': detail(cl,lid,uid)['rev'], 'request_id': token})


def test_template_keeps_groups_exact_text_order_resets_marks_and_is_private(cl):
    lid = _setup(cl); core = D._shared()
    core.add_items(lid,111,['Первый, Второй, Третий'])
    d = detail(cl,lid); ids = [i['id'] for i in d['items']]
    core.edit_item(ids[0],111,'Текст, с запятой',d['items'][0]['version'])
    core.reorder_items(lid,111,ids[::-1],detail(cl,lid)['rev'])
    gid = core.save_item_group(lid,111,'Вещи',[ids[0],ids[2]],detail(cl,lid)['rev'],None,'b'*32)['id']
    core.save_item_group(lid,111,'Пустая группа',[],detail(cl,lid)['rev'],None,'c'*32)
    core.set_done(ids[2],111,True)
    assert capture(cl,lid,222)[0] == 200
    templates = cl(222,'GET','/api/shared/templates')[1]['templates']
    assert cl(111,'GET','/api/shared/templates')[1]['templates'] == []
    template = templates[0]
    assert [g['title'] for g in template['groups']] == ['Вещи','Пустая группа']
    assert [i['text'] for i in template['items']] == ['Третий','Второй','Текст, с запятой']
    body = {'title':'Новая поездка','version':template['version'],'request_id':'d'*32}
    result = cl(222,'POST',f"/api/shared/templates/{template['id']}/create",body)[1]
    new = detail(cl,result['id'],222)
    assert [i['text'] for i in new['items']] == [i['text'] for i in template['items']]
    assert not any(i['done'] for i in new['items'])
    assert len(new['members']) == 1 and new['members'][0]['me']
    assert new['personal_reminder_summary'] == []
    assert new['groups'][0]['id'] != gid
    assert [i['group_id'] for i in new['items']] == [new['groups'][0]['id'],None,new['groups'][0]['id']]
    assert cl(111,'POST',f"/api/shared/templates/{template['id']}/create",dict(body,request_id='e'*32))[0] == 404


def test_capture_and_creation_replay_after_restart_without_duplicate(cl):
    lid = _setup(cl); first = capture(cl,lid)[1]
    D._shared_mod = None
    assert capture(cl,lid)[1] == first
    t = cl(111,'GET','/api/shared/templates')[1]['templates'][0]
    body={'title':'Из шаблона','version':t['version'],'request_id':'b'*32}
    route=f"/api/shared/templates/{t['id']}/create"
    created=cl(111,'POST',route,body)[1]
    D._shared_mod=None
    assert cl(111,'POST',route,body)[1] == created
    assert cl(111,'POST',route,dict(body,title='Другое'))[0] == 409
    assert len(cl(111,'GET','/api/shared')[1]['lists']) == 2


def test_templates_are_snapshots_stale_source_and_revocation_are_rejected(cl):
    lid=_setup(cl); core=D._shared(); old=detail(cl,lid)
    core.add_items(lid,111,['Исходный пункт'])
    assert cl(111,'POST',f'/api/shared/{lid}/template',{'title':'Старый','expected_rev':old['rev'],'request_id':'a'*32})[0] == 409
    tid=capture(cl,lid)[1]['id']
    core.add_items(lid,111,['После шаблона'])
    assert len(cl(111,'GET','/api/shared/templates')[1]['templates'][0]['items']) == 1
    core.remove_member(lid,111,222)
    assert cl(222,'POST',f'/api/shared/{lid}/template',{'title':'Чужой','expected_rev':detail(cl,lid)['rev'],'request_id':'b'*32})[0] == 403
    assert cl(333,'DELETE',f'/api/shared/templates/{tid}',{'version':1})[0] == 404
    assert cl(111,'PUT',f'/api/shared/templates/{tid}',{'title':'Название','version':1})[0] == 200
    assert cl(111,'DELETE',f'/api/shared/templates/{tid}',{'version':1})[0] == 409
    assert cl(111,'DELETE',f'/api/shared/templates/{tid}',{'version':2})[0] == 200
    assert detail(cl,lid)['items']


def test_simultaneous_template_creation_has_one_intent(cl):
    lid=_setup(cl);tid=capture(cl,lid)[1]['id'];core=D._shared()
    body={'title':'Один список','version':1,'request_id':'b'*32}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results=list(pool.map(lambda _:T.execute(core,111,'use',tid,body),range(4)))
    assert results == [results[0]]*4
    assert len(core.lists_for(111)['lists']) == 2


def test_templates_and_reconciliation_frontend():
    import shutil
    import subprocess
    from pathlib import Path
    node=shutil.which('node')
    if not node: pytest.skip('Node.js required')
    root=Path(__file__).parent
    dependencies=subprocess.run([node,'-e',"require('jsdom')"],cwd=root,capture_output=True,text=True)
    if dependencies.returncode: pytest.skip('Run npm ci')
    result=subprocess.run([node,'--test',str(root/'test_shared_templates.cjs'),str(root/'test_colleague_reconcile.cjs')],cwd=root,capture_output=True,text=True,timeout=60)
    assert result.returncode==0,result.stdout+result.stderr

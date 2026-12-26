"""Real authenticated API checks, including writes by an independent bot process."""
import json
import os
import subprocess
import sys

import pytest

import dashboard as D
import json_storage
from test_creation_attachments import attachment_client  # noqa: F401
from test_record_features import records  # noqa: F401


def history(client, kind='note', rid=1):
    response = client.get(f'/api/records/{kind}/{rid}/history')
    assert response.status_code == 200, response.text
    return response.json()


def batch(client, kind, ids, action, value=None, expected=None):
    cache = client.get('/api/notes' if kind == 'note' else '/api/todos').json()
    versions = [{'id': i, 'revision': next(n['_revision'] for n in cache if n['id'] == i)} for i in ids]
    return client.post('/api/records/bulk', json={'type': kind, 'ids': ids, 'action': action,
        'value': value, 'expected': versions if expected is None else expected})


def test_edit_bot_append_restore_preserve_current_files_links_and_previous_version(records):
    client, notes, *_ = records
    assert client.post('/api/records/note/1/links', json={'type': 'todo', 'id': 1}).json()['ok']
    original = history(client)['current']['state']
    assert client.put('/api/notes/1', json={'text': 'Правка', 'tags': ['новый']}).json()['ok']
    env = dict(os.environ, PYTHONPATH=str(notes.parents[0]) + os.pathsep + os.path.dirname(D.__file__))
    subprocess.run([sys.executable, '-c', 'import json_storage,sys;p=sys.argv[1];d=json_storage.read(p,list);d[0]["text"]+=" от бота";json_storage.write(p,d)', str(notes)], env=env, check=True)
    h = history(client)
    assert [v['state']['text'] for v in h['versions']] == ['Правка', original['text']]
    data = json.loads(notes.read_text());data[0]['pinned'] = True;data[0]['pin_order'] = 17
    data[0]['attachments'] = [{'name': 'current.png', 'path': 'current.png'}]
    json_storage.write(notes, data)
    h = history(client)
    assert len(h['versions']) == 2  # Files/pins do not add a textual version.
    assert client.post('/api/records/note/1/restore', json={'expected': h['revision'], 'version': h['versions'][-1]['version']}).json()['ok']
    result = json.loads(notes.read_text())[0]
    assert result['text'] == original['text'] and result['tags'] == original['tags']
    assert result['attachments'] == data[0]['attachments'] and result['pinned'] and result['pin_order'] == 17
    assert result['record_uid'] == data[0]['record_uid']
    assert history(client)['versions'][0]['state']['text'] == 'Правка от бота'
    assert client.get('/api/records/note/1/links').json()['items'][0]['id'] == 1
    assert '_history' not in client.get('/api/notes').json()[0]


def test_restore_conflict_foreign_user_reused_id_and_ambiguous_id(records):
    client, notes, todos, *_ = records
    client.put('/api/notes/1', json={'text': 'v2'})
    h = history(client)
    client.put('/api/notes/1', json={'text': 'v3'})
    before = notes.read_bytes()
    assert client.post('/api/records/note/1/restore', json={'expected': h['revision'], 'version': h['versions'][0]['version']}).status_code == 409
    assert notes.read_bytes() == before
    client.headers['X-Telegram-Init-Data'] = 'uid:333'
    assert client.get('/api/records/note/1/history').status_code == 404
    assert client.post('/api/records/note/1/restore', json={'expected': h['revision'], 'version': h['versions'][0]['version']}).status_code == 404
    client.headers['X-Telegram-Init-Data'] = 'uid:111'
    data = json.loads(notes.read_text());data[0] = {'id': 1, 'user_id': 111, 'text': 'Новая', 'record_uid': 'fresh'}
    json_storage.write(notes, data)
    assert not history(client)['versions']
    data = json.loads(todos.read_text());data['111']['Дом'].append(dict(data['111']['Работа'][0]))
    todos.write_text(json.dumps(data))
    assert client.get('/api/records/todo/1/history').status_code == 409


def test_subtasks_keep_ids_status_offline_receipt_and_older_editor(records):
    client, _, todos, *_ = records
    steps = [{'id': 'a'*32, 'text': 'Проверить', 'done': False}, {'id': 'b'*32, 'text': 'Отправить', 'done': False}]
    assert client.put('/api/todos/1', json={'text': 'Задача', 'list': 'Работа', 'subtasks': steps}).json()['ok']
    client.put('/api/todos/1', json={'text': 'Старая версия клиента', 'list': 'Работа'})
    item = next(t for t in client.get('/api/todos').json() if t['id'] == 1)
    assert item['subtasks'] == steps
    path = '/api/todos/1/subtasks/' + steps[0]['id']
    assert client.put(path, json={'done': True, 'expected': item['_revision']}).json()['ok']
    h = history(client, 'todo')
    assert h['current']['state']['subtasks'][0]['done'] is True
    assert not h['current']['state']['done']
    before = todos.read_bytes()
    assert client.put(path, json={'done': False, 'expected': item['_revision']}).status_code == 409
    assert todos.read_bytes() == before
    assert client.put('/api/todos/1', json={'text': 'Lost', 'list': 'Работа', 'subtasks': steps, 'expected_subtasks': steps}).status_code == 409
    assert todos.read_bytes() == before
    current = next(t for t in client.get('/api/todos').json() if t['id'] == 1)
    assert client.put(path, json={'done': True, 'expected': current['_revision']}).json()['ok']
    assert todos.read_bytes() == before  # Desired state is idempotent.
    client.headers['X-Telegram-Init-Data'] = 'uid:333'
    assert client.put(path, json={'done': True, 'expected': current['_revision']}).status_code == 409


@pytest.mark.parametrize('steps', [None, {}, [{'id':'bad','text':'X','done':False}], [{'id':'a'*32,'text':'','done':False}], [{'id':'a'*32,'text':'X','done':1}], [{'id':'a'*32,'text':'X','done':False}]*2, [{'id':f'{i:032x}','text':'X','done':False} for i in range(51)]])
def test_invalid_steps_leave_file_unchanged(records, steps):
    client, _, todos, *_ = records
    before = todos.read_bytes()
    assert client.put('/api/todos/1', json={'text': 'X', 'list': 'Работа', 'subtasks': steps}).status_code == 422
    assert todos.read_bytes() == before


def test_batch_is_atomic_scoped_noop_and_retains_task_metadata(records):
    client, notes, todos, *_ = records
    data = json.loads(todos.read_text());data['111']['Работа'][0].update(position=7, attachments=[{'path':'a'}], record_uid='stable')
    json_storage.write(todos, data)
    assert batch(client, 'todo', [1,3], 'list', 'Проект').json() == {'ok':True,'count':2}
    assert batch(client, 'todo', [1,3], 'priority', 'high').json()['count'] == 2
    assert batch(client, 'todo', [1,3], 'deadline_at', '2026-10-20T12:00').json()['count'] == 2
    assert batch(client, 'todo', [1,3], 'done', True).json()['count'] == 2
    before = todos.read_bytes()
    assert batch(client, 'todo', [1,3], 'done', True).json()['count'] == 0
    assert todos.read_bytes() == before
    result = json.loads(todos.read_text())['111']['Проект'][0]
    assert result['record_uid'] == 'stable' and result['position'] == 7 and result['attachments'] == [{'path':'a'}]
    assert json.loads(todos.read_text())['333']['Работа'][0]['text'] == 'Чужая задача'
    versions = [{'id':t['id'],'revision':t['_revision']} for t in client.get('/api/todos').json() if t['id'] in (1,3)]
    client.put('/api/todos/3', json={'text':'Другой телефон','list':'Проект'})
    before = todos.read_bytes()
    assert batch(client, 'todo', [1,3], 'priority', 'low', versions).status_code == 409
    assert todos.read_bytes() == before
    assert batch(client, 'note', [1,2], 'tags_add', ['проект']).json()['count'] == 2
    assert batch(client, 'note', [1,2], 'tags_remove', ['проект']).json()['count'] == 2
    before = notes.read_bytes()
    assert client.post('/api/bulk/delete', json={'type':'note','ids':[1,3]}).status_code == 404
    assert notes.read_bytes() == before
    assert batch(client, 'note', [1,2], 'delete').json()['count'] == 2
    assert [n['id'] for n in json.loads(notes.read_text())] == [3]
    assert client.post('/api/undo').json()['ok']
    assert history(client)['versions']


def test_disk_failure_does_not_commit_any_batch_or_history(records, monkeypatch):
    client, _, todos, *_ = records
    before = todos.read_bytes()
    import record_attachments
    monkeypatch.setattr(record_attachments.os, 'replace', lambda *args: (_ for _ in ()).throw(OSError('disk full')))
    result = batch(client, 'todo', [1,3], 'priority', 'high')
    assert result.status_code == 503 and 'сохранены' in result.json()['error']
    assert todos.read_bytes() == before


def test_history_limit_noop_and_copy_start_fresh(records):
    client, notes, *_ = records
    for i in range(55):
        client.put('/api/notes/1', json={'text':f'Версия {i}'})
    h = history(client)
    assert len(h['versions']) == 50 and h['trimmed']
    before = len(h['versions'])
    client.put('/api/notes/1', json={'text':'Версия 54'})
    assert len(history(client)['versions']) == before
    data = json.loads(notes.read_text());source = data[0]
    copy = dict(source, id=999, record_uid='new-identity')
    data.append(copy);json_storage.write(notes,data)
    assert not history(client,rid=999)['versions']


def test_quick_append_has_one_revision_even_when_reply_is_retried(records):
    client, notes, *_ = records
    import quick_notes
    note = json.loads(notes.read_text())[0]
    payload = {'text':'Дополнение','version':quick_notes.version(note),'confirmed':True,'request_id':'history-append-0001'}
    assert client.post('/api/notes/1/append',json=payload).json()['ok']
    assert client.post('/api/notes/1/append',json=payload).json()['duplicate']
    h = history(client)
    assert len(h['versions']) == 1 and h['versions'][0]['state']['text'] == note['text']
    assert h['current']['state']['text'] == note['text']+'\nДополнение'


def test_concurrent_batches_with_same_versions_have_one_winner(records):
    from concurrent.futures import ThreadPoolExecutor
    client, _, todos, *_ = records
    versions = [{'id':t['id'],'revision':t['_revision']} for t in client.get('/api/todos').json() if t['id'] in (1,3)]
    def change(value):
        return batch(client,'todo',[1,3],'priority',value,versions).status_code
    with ThreadPoolExecutor(2) as pool:
        statuses = list(pool.map(change,['high','low']))
    assert sorted(statuses) == [200,409]
    data = json.loads(todos.read_text())['111']
    items = [t for values in data.values() for t in values if t['id'] in (1,3)]
    assert len({t['priority'] for t in items}) == 1
    assert all(len(t['_history']) == 1 for t in items)


def test_mid_batch_validation_and_unknown_action_leave_all_records_unchanged(records):
    client, notes, *_ = records
    data=json.loads(notes.read_text());data[1]['tags']=[f'tag{i}' for i in range(30)];notes.write_text(json.dumps(data))
    before=notes.read_bytes()
    assert batch(client,'note',[1,2],'tags_add',['new']).status_code == 422
    assert notes.read_bytes() == before
    assert batch(client,'note',[1,2],'priority','high').status_code == 422
    assert notes.read_bytes() == before
    assert client.post('/api/records/bulk',json={'type':'note','ids':[True],'action':'delete','expected':[]}).status_code == 422
    assert notes.read_bytes() == before


def test_offline_task_receipt_and_attachments_keep_step_identity(records):
    from test_workspace_api import create
    client, _, todos, *_ = records
    steps=[{'id':'c'*32,'text':'После загрузки','done':False}]
    payload={'text':'Из очереди','list':'План','subtasks':steps}
    first=create(client,'/api/todos',payload,'history-offline-0001')
    assert first.json()['ok']
    assert create(client,'/api/todos',payload,'history-offline-0001').json()==first.json()
    record=dict(payload,type='todo',request_id='history-files-00001')
    attached=client.post('/api/workspace/attachments',data={'record':json.dumps(record)},files=[('files',('a.txt',b'abc','text/plain'))])
    assert attached.json()['ok']
    rows=client.get('/api/todos').json()
    for rid in [first.json()['id'],attached.json()['id']]:
        row=next(t for t in rows if t['id']==rid)
        assert row['subtasks']==steps and not history(client,'todo',rid)['versions']
    assert len([t for t in rows if t['text']=='Из очереди']) == 2


def test_failed_history_read_and_unauthenticated_access_are_explicit(records):
    client, notes, *_ = records
    client.headers.clear()
    assert client.get('/api/records/note/1/history').status_code in (401,403)
    assert client.post('/api/records/bulk',json={'type':'note','ids':[1],'action':'delete','expected':[]}).status_code in (401,403)
    client.headers['X-Telegram-Init-Data']='uid:111'
    notes.write_bytes(b'{broken')
    assert client.get('/api/records/note/1/history').status_code == 503
    assert notes.read_bytes()==b'{broken'


def test_history_restore_preplan_task_clears_date_and_can_restore_plan_again(records):
    client, _, todos, *_ = records
    before = history(client, 'todo', 1)['current']['state']
    assert 'plan_day' not in before
    plan = {'text': 'Запланированная задача', 'list': 'Планы на день',
            'plan_day': '2027-01-02', 'plan_time': '13:30'}
    assert client.put('/api/todos/1', json=plan).json()['ok']
    listed = history(client, 'todo', 1)
    old = listed['versions'][0]
    assert old['state'] == before
    restored = client.post('/api/records/todo/1/restore',
                           json={'expected': listed['revision'], 'version': old['version']})
    assert restored.json()['ok']
    after = next(t for t in client.get('/api/todos').json() if t['id'] == 1)
    assert after['list'] == before['list'] and after['text'] == before['text']
    assert not after.get('plan_day') and not after.get('plan_time')
    now = history(client, 'todo', 1)
    planned = now['versions'][0]
    assert planned['state']['plan_day'] == plan['plan_day']
    assert planned['state']['plan_time'] == plan['plan_time']
    assert client.post('/api/records/todo/1/restore',
                       json={'expected': listed['revision'], 'version': old['version']}).status_code == 409
    assert client.post('/api/records/todo/1/restore',
                       json={'expected': now['revision'], 'version': planned['version']}).json()['ok']
    restored_plan = next(t for t in client.get('/api/todos').json() if t['id'] == 1)
    assert restored_plan['plan_day'] == plan['plan_day'] and restored_plan['plan_time'] == plan['plan_time']


def test_batch_plan_day_preserves_times_deadlines_links_and_attachments(records, monkeypatch):
    import sqlite3
    client, _, todos, _, database, wakeups = records
    from datetime import datetime
    from task_fields import MSK
    due = int(datetime(2098, 4, 4, 12, 15, tzinfo=MSK).timestamp())
    # Existing automatic reminder is created using the normal individual editor.
    assert client.put('/api/todos/1', json={'text':'Счет за интернет','list':'Работа',
        'plan_day':'2027-01-02','plan_time':'13:40','deadline_at':due,'priority':'high'}).json()['ok']
    assert client.put('/api/todos/3', json={'text':'Полить цветы','list':'Дом'}).json()['ok']
    data=json.loads(todos.read_text());data['111']['Работа'][0].update(
        attachments=[{'id':'synthetic','name':'тест.txt'}],position=7,subtasks=[{'id':'a'*32,'text':'Шаг','done':True}])
    data['111']['Дом'][0]['record_uid']='other-stable'
    data['333']['Работа'][0]['plan_day']='2027-01-03'
    json_storage.write(todos,data)
    before=json.loads(todos.read_text());first=before['111']['Работа'][0];links=client.get('/api/records/todo/1/links').json()['items']
    assert any(item['type']=='reminder' for item in links)
    with sqlite3.connect(database) as db:
        reminders=db.execute('SELECT * FROM reminders ORDER BY id').fetchall()
        mapping=db.execute('SELECT * FROM todo_auto_reminders ORDER BY record_uid').fetchall()
    count_wakes=len(wakeups)
    def fail_sync(*args, **kwargs): pytest.fail('A plan date must not call reminder synchronization')
    monkeypatch.setattr(D,'_todo_sync_reminder',fail_sync)
    cache=client.get('/api/todos').json();expected=[{'id':i,'revision':next(x['_revision'] for x in cache if x['id']==i)} for i in [1,3]]
    assert batch(client,'todo',[1,3],'plan_day','2027-01-12',expected).json()=={'ok':True,'count':2}
    after=json.loads(todos.read_text());new=after['111']['Работа'][0];undated=after['111']['Дом'][0]
    assert new['plan_day']==undated['plan_day']=='2027-01-12'
    assert new['plan_time']=='13:40' and undated['plan_time'] is None
    for key in ['record_uid','text','priority','deadline_at','attachments','position','subtasks','done']:
        assert new[key]==first[key]
    assert after['333']==before['333'] and len(after['111']['Работа'])==len(before['111']['Работа'])
    assert history(client,'todo',1)['versions'][0]['state']['plan_day']=='2027-01-02'
    assert client.get('/api/records/todo/1/links').json()['items']==links
    with sqlite3.connect(database) as db:
        assert db.execute('SELECT * FROM reminders ORDER BY id').fetchall()==reminders
        assert db.execute('SELECT * FROM todo_auto_reminders ORDER BY record_uid').fetchall()==mapping
    assert len(wakeups)==count_wakes
    saved=todos.read_bytes()
    assert batch(client,'todo',[1,3],'plan_day','2027-01-12').json()=={'ok':True,'count':0}
    assert batch(client,'todo',[1,3],'plan_day','2027-01-12',expected).status_code==409
    assert todos.read_bytes()==saved


@pytest.mark.parametrize('day',[None,'','26.12.2026','2027-02-29','2100-01-01',{'day':'2027-01-01','time':'12:00'}])
def test_batch_plan_day_invalid_is_atomic(records, day):
    client,_,todos,*_=records
    before=todos.read_bytes()
    assert batch(client,'todo',[1,3],'plan_day',day).status_code==422
    assert todos.read_bytes()==before


def test_batch_plan_day_rejects_foreign_stale_and_write_failure(records,monkeypatch):
    client,_,todos,*_=records
    data=json.loads(todos.read_text());data['333']['Работа'].append({'id':99,'text':'Чужая задача','plan_day':'2027-01-01'})
    json_storage.write(todos,data)
    expected=[{'id':item['id'],'revision':item['_revision']} for item in client.get('/api/todos').json() if item['id'] in (1,3)]
    before=todos.read_bytes();payload={'type':'todo','ids':[1,99],'action':'plan_day','value':'2027-01-02','expected':[expected[0],{'id':99,'revision':'a'*64}]}
    assert client.post('/api/records/bulk',json=payload).status_code==404
    assert todos.read_bytes()==before
    client.put('/api/todos/3',json={'text':'Другой телефон','list':'Дом'});before=todos.read_bytes()
    assert batch(client,'todo',[1,3],'plan_day','2027-01-02',expected).status_code==409
    assert todos.read_bytes()==before
    import record_attachments
    monkeypatch.setattr(record_attachments.os,'replace',lambda *args: (_ for _ in ()).throw(OSError('disk full')))
    assert batch(client,'todo',[1,3],'plan_day','2027-01-02').status_code==503
    assert todos.read_bytes()==before


def test_invalid_existing_plan_time_does_not_partially_move_other_task(records):
    client,_,todos,*_=records
    data=json.loads(todos.read_text());data['111']['Дом'][0].update(plan_day='2027-01-01',plan_time='29:99');todos.write_text(json.dumps(data))
    before=todos.read_bytes()
    assert batch(client,'todo',[1,3],'plan_day','2027-01-02').status_code==422
    assert todos.read_bytes()==before


def test_legacy_deadline_without_identity_cannot_silently_activate_new_reminder(records):
    client,_,todos,*_=records
    data=json.loads(todos.read_text());data['111']['Дом'][0].update(deadline_at=4100000000);todos.write_text(json.dumps(data))
    before=todos.read_bytes()
    result=batch(client,'todo',[1,3],'plan_day','2027-01-02')
    assert result.status_code==409 and 'старой задачи' in result.json()['detail']
    assert todos.read_bytes()==before

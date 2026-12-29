"""Verify receipt retries, account boundaries and preference concurrency."""
import hashlib
import json
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

import dashboard as D
from test_creation_attachments import attachment_client  # noqa: F401


@pytest.fixture
def workspace(attachment_client, monkeypatch, tmp_path):  # noqa: F811
    preferences = tmp_path / 'prefs.json'
    preferences.write_text('{"111":{"tabs":["shop","notes"],"other":true}}')
    shop = tmp_path / 'shop.json'
    shop.write_text('[]')
    monkeypatch.setattr(D, '_UI_PREFS_PATH', str(preferences))
    monkeypatch.setattr(D, '_SHOP_PATH', str(shop))
    # Revision also fingerprints bot-owned auxiliary data. Never stat live
    # /root paths (non-root CI cannot traverse them either).
    for setting, filename in (
        ('_BDAYS_PATH', 'birthdays.json'), ('_BIRTHDAYS_PATH', 'birthdays.json'),
        ('_CHECKS_PATH', 'checklists.json'), ('_WORDS_PATH', 'words.json'),
        ('_EXP_DB_PATH', 'expenses.db'), ('_CD_PATH', 'countdowns.json'),
    ):
        if hasattr(D, setting):
            monkeypatch.setattr(D, setting, str(tmp_path / filename))
    return attachment_client, preferences, shop


def create(client, path='/api/notes', body=None, token='workspace-request-0001'):
    return client.post('/api/workspace/create', json={'path': path, 'body': {'text': 'Моя запись'} if body is None else body, 'request_id': token})


@pytest.mark.parametrize('path', ['/api/notes','/api/todos','/api/shop','/api/reminders'])
def test_lost_reply_reuses_receipt_and_does_not_duplicate(workspace, path):
    (client, notes, todos, _, database, _), _, shop = workspace
    body = {'text': 'Моя запись', 'at_ts': int(time.time())+3600} if path.endswith('reminders') else {'text': 'Моя запись'}
    first = create(client,path,body).json()
    assert first['ok']
    snapshot = (notes.read_bytes(),todos.read_bytes(),shop.read_bytes())
    assert create(client,path,body).json() == first
    assert (notes.read_bytes(),todos.read_bytes(),shop.read_bytes()) == snapshot
    if path.endswith('reminders'):
        with sqlite3.connect(database) as connection:
            assert connection.execute('SELECT count(*) FROM reminders').fetchone()[0] == 1
    # Receipt survives a later deletion: replay cannot resurrect a deleted record.
    if path == '/api/notes':
        entries = json.loads(notes.read_text()); notes.write_text(json.dumps(entries[:-1]))
        assert create(client,path,body).json() == first
        assert len(json.loads(notes.read_text())) == 1


def test_changed_request_conflicts_and_other_user_has_separate_receipt(workspace):
    (client,*_), _, _ = workspace
    first = create(client).json()
    assert create(client,body={'text':'Другой текст'}).status_code == 409
    client.headers['X-Telegram-Init-Data'] = 'uid:333'
    other = create(client).json()
    assert other['ok'] and other['id'] != first['id']


def test_parallel_retry_creates_one_record(workspace):
    (client,notes,*_), _, _ = workspace
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: create(client),range(4)))
    assert any(r.json().get('ok') for r in results)
    assert len(json.loads(notes.read_text())) == 2
    assert create(client).json()['ok']


@pytest.mark.parametrize('error', [RuntimeError,TypeError])
def test_interrupted_creator_is_never_replayed(workspace, monkeypatch, error):
    (client,*_), _, shop = workspace
    async def interrupted(body,request=None):
        shop.write_text('[{"text":"committed before failure"}]')
        raise error('reply lost')
    monkeypatch.setattr(D,'api_shop_create',interrupted)
    with pytest.raises(error):
        create(client,'/api/shop')
    result = create(client,'/api/shop')
    assert result.status_code == 409 and result.json()['review']
    assert json.loads(shop.read_text()) == [{'text':'committed before failure'}]


@pytest.mark.parametrize('path', ['/api/vault/items','/api/system','/api/places','/api/reminders/1/done','/api/notes/1/append'])
def test_external_or_mutating_actions_are_not_in_creation_queue(workspace,path):
    (client,*_), _, _ = workspace
    assert create(client,path).status_code == 422


def test_validation_failure_is_cached_then_can_be_corrected_with_new_key(workspace):
    (client,*_), _, _ = workspace
    first = create(client,body={'text':''})
    assert first.status_code == 422
    assert create(client,body={'text':''}).json() == first.json()
    assert create(client,body={'text':'Исправлено'}).status_code == 409
    assert create(client,body={'text':'Исправлено'},token='workspace-corrected-0001').json()['ok']


def test_preferences_are_versioned_isolated_and_preserve_other_settings(workspace):
    (client,*_), path, _ = workspace
    old = client.get('/api/workspace/preferences').json()
    today = {'order':['todos','reminders'],'hidden':['weather'],'compact':True}
    result = client.put('/api/workspace/preferences',json={'today':today,'version':old['version']}).json()
    assert result['today'] == today and result['version'] != old['version']
    assert json.loads(path.read_text())['111']['other'] is True
    assert json.loads(path.read_text())['111']['tabs'] == ['shop','notes']
    conflict = client.put('/api/workspace/preferences',json={'today':{},'version':old['version']})
    assert conflict.status_code == 409 and conflict.json()['current'] == result
    client.headers['X-Telegram-Init-Data'] = 'uid:333'
    assert client.get('/api/workspace/preferences').json()['today']['hidden'] == []


@pytest.mark.parametrize('today',[None,{'hidden':['bad']},{'order':['todos','todos']},{'compact':1},{'hidden':[1]},{'favorites':['notes']}])
def test_invalid_preferences_rejected_without_writing(workspace,today):
    (client,*_), path, _ = workspace
    before = path.read_bytes(); version = client.get('/api/workspace/preferences').json()['version']
    assert client.put('/api/workspace/preferences',json={'today':today,'version':version}).status_code == 422
    assert path.read_bytes() == before


def test_concurrent_settings_have_one_winner(workspace):
    (client,*_), _, _ = workspace
    version = client.get('/api/workspace/preferences').json()['version']
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda compact:client.put('/api/workspace/preferences',json={'version':version,'today':{'compact':compact,'hidden':['weather']}}),[True,False]))
    assert sorted(r.status_code for r in results) == [200,409]


def test_revision_changes_after_bot_json_and_sql_writes(workspace):
    (client,notes,_,_,database,_), _, _ = workspace
    old = client.get('/api/workspace/revision').json()['revision']
    notes.write_text(notes.read_text()+'\n')
    newer = client.get('/api/workspace/revision').json()['revision']; assert newer != old
    with sqlite3.connect(database) as connection:
        connection.execute('CREATE TABLE direct_bot_write(value TEXT)')
    assert client.get('/api/workspace/revision').json()['revision'] != newer


def test_stale_note_and_todo_edits_keep_server_content(workspace):
    (client,notes,todos,*_), _, _ = workspace
    note = create(client).json()['id']; todo = create(client,'/api/todos',token='workspace-todo-0001').json()['id']
    for path,body in [(f'/api/notes/{note}',{'text':'overwrite','expected_text':'old'}),(f'/api/todos/{todo}',{'text':'overwrite','expected_text':'old'})]:
        response = client.put(path,json=body)
        assert response.status_code == 409 and response.json()['conflict']
    assert json.loads(notes.read_text())[-1]['text'] == 'Моя запись'
    assert json.loads(todos.read_text())['111']['default'][0]['text'] == 'Моя запись'


def test_manual_quick_reminder_uses_user_timezone(workspace):
    (client,_,_,_,database,_), _, _ = workspace
    from datetime import datetime
    from zoneinfo import ZoneInfo
    with sqlite3.connect(database) as connection:
        connection.execute('CREATE TABLE user_settings(user_id INTEGER,timezone TEXT)')
        connection.execute('INSERT INTO user_settings VALUES (111,"Asia/Krasnoyarsk")')
    when = datetime.fromtimestamp(time.time()+3600,ZoneInfo('Asia/Krasnoyarsk')).strftime('%Y-%m-%dT%H:%M')
    assert create(client,'/api/reminders',{'text':'проверить время','datetime':when,'quick_time':True}).json()['ok']
    with sqlite3.connect(database) as connection:
        stamp = connection.execute('SELECT next_run_utc_ts FROM reminders').fetchone()[0]
    assert abs(stamp-(time.time()+3600)) < 61


def test_attachment_receipt_does_not_resurrect_deleted_note(workspace):
    (client,notes,*_), _, _ = workspace
    record = {'type':'note','text':'','request_id':'workspace-files-0001'}
    def send():
        return client.post('/api/workspace/attachments',data={'record':json.dumps(record)},files=[('files',('a.txt',b'real bytes','text/plain'))])
    result = send().json(); assert result['ok'] and result['attachments']
    notes.write_text(json.dumps(json.loads(notes.read_text())[:-1]))
    assert send().json() == result
    assert len(json.loads(notes.read_text())) == 1


@pytest.mark.parametrize('url',['/api/workspace/revision','/api/workspace/preferences','/api/workspace/create'])
def test_authentication_required(workspace,url):
    (client,*_), _, _ = workspace
    client.headers.clear()
    response = client.post(url,json={}) if url.endswith('create') else client.get(url)
    assert response.status_code == 403


@pytest.mark.parametrize('name',['workspace','devtools','qa-tools','receipts','calculator'])
def test_public_modules_have_etags_and_gzip(workspace,name):
    (client,*_), _, _ = workspace
    client.headers.clear(); url = '/miniapp/'+name+'.js'
    response = client.get(url,headers={'Accept-Encoding':'gzip'})
    assert response.status_code == 200 and 'javascript' in response.headers['content-type']
    assert response.headers['content-encoding'] == 'gzip'
    assert client.get(url,headers={'If-None-Match':response.headers['etag']}).status_code == 304


def test_module_hash_is_part_of_html_version(monkeypatch):
    root = Path(__file__).parent
    from miniapp_asset_manifest import asset_digest, asset_paths
    value = asset_digest(asset_paths(root))
    html_path = str(root/'miniapp.html')
    monkeypatch.setattr(D, '_MINIAPP_HTML', html_path)
    # The served page, not the static source, carries the current module hash.
    entry = D._app_html_entry(html_path)
    html = entry['raw'].decode('utf-8')
    assert 'WORKSPACE-ASSETS:'+value in html
    assert '/miniapp/records.js?v='+value[:16] in html
    assert '/miniapp/today-shared-widget.js' in html


def test_regular_reminder_form_with_empty_geo_fields_is_queueable(workspace):
    (client, _, _, _, database, _), _, _ = workspace
    body = {'text':'Позвонить','datetime':'','at_ts':int(time.time())+3600,
            'geo_lat':None,'geo_lon':None,'geo_radius_m':None,'geo_place_name':None}
    result = create(client,'/api/reminders',body)
    assert result.json()['ok']
    with sqlite3.connect(database) as connection:
        assert connection.execute('SELECT COUNT(*) FROM reminders').fetchone()[0] == 1


def test_stale_reminder_text_cannot_overwrite_another_device(workspace):
    (client, _, _, _, database, _), _, _ = workspace
    record = create(client,'/api/reminders',{'text':'Новый серверный текст','at_ts':int(time.time())+3600}).json()
    result = client.patch('/api/reminders/'+str(record['id']),json={'text':'Старый черновик','expected_text':'Старый текст'})
    assert result.status_code == 409 and result.json()['conflict']
    with sqlite3.connect(database) as connection:
        assert connection.execute('SELECT text FROM reminders').fetchone()[0] == 'Новый серверный текст'


@pytest.mark.parametrize('envelope',[{'path':42,'body':{},'request_id':'workspace-invalid-0001'},
    {'path':'/api/notes','body':[],'request_id':'workspace-invalid-0001'},
    {'path':'/api/notes','body':{'text':'x'},'request_id':'short'},
    {'path':'/api/notes','body':{'text':'x'},'request_id':123}])
def test_malformed_creation_envelopes_do_not_write(workspace,envelope):
    (client,notes,todos,*_), _, _ = workspace
    before = notes.read_bytes(),todos.read_bytes()
    assert client.post('/api/workspace/create',json=envelope).status_code == 422
    assert (notes.read_bytes(),todos.read_bytes()) == before


def test_guest_permission_denial_is_a_cached_known_failure(workspace):
    (client,*_), _, _ = workspace
    result = create(client,'/api/words',{'word':'example','definition':'meaning'})
    assert result.status_code == 403
    assert 'X-NPCore-Auth' not in result.headers
    assert create(client,'/api/words',{'word':'example','definition':'meaning'}).json() == result.json()


def test_legacy_quiet_widget_is_removed_without_losing_other_preferences():
    from workspace_api import preferences
    assert preferences({'order': ['weather', 'quiet', 'todos'], 'hidden': ['quiet', 'qr'], 'compact': True}) == {
        'order': ['weather', 'todos'], 'hidden': ['qr'], 'compact': True,
    }


def test_dayplans_reminder_lifecycle_and_isolation(workspace):
    from datetime import datetime, timedelta
    from task_fields import MSK

    (client, notes, todos, _, database, wakeups), _, _ = workspace
    with sqlite3.connect(database) as db:
        db.execute("ALTER TABLE reminders ADD COLUMN escalate_count INTEGER NOT NULL DEFAULT 0")
    day = (datetime.now(MSK) + timedelta(days=2)).date().isoformat()
    first_time = int(datetime.fromisoformat(day + "T09:00").replace(tzinfo=MSK).timestamp())
    body = {"text": "Личный план", "list": "Планы на день", "plan_day": day,
            "plan_time": "10:00", "deadline_at": first_time}
    first = create(client, "/api/todos", body, "dayplans-test-request-0001").json()
    assert first["ok"]
    rid = first["id"]
    assert create(client, "/api/todos", body, "dayplans-test-request-0001").json() == first

    def active():
        with sqlite3.connect(database) as db:
            return db.execute("SELECT id,user_id,chat_id,thread_id,next_run_utc_ts,text "
                              "FROM reminders WHERE enabled=1 ORDER BY id").fetchall()

    initial = active()
    assert len(initial) == 1
    assert initial[0][1:] == (111, 111, None, first_time, "Личный план")
    task = next(item for item in client.get("/api/todos").json() if item["id"] == rid)
    assert task["plan_day"] == day and task["plan_time"] == "10:00"

    no_reminder = dict(body, text="План без напоминания", deadline_at=None, plan_time=None)
    other = create(client, "/api/todos", no_reminder, "dayplans-test-request-0002").json()
    assert other["ok"] and other["id"] != rid and active() == initial
    assert len(wakeups) >= 1

    update = dict(body, text="Перенесённый план", plan_time="11:00",
                  deadline_at=first_time + 3600,
                  expected_plan={"plan_day": day, "plan_time": "10:00"})
    assert client.put(f"/api/todos/{rid}", json=update).json()["ok"]
    assert active() == [(initial[0][0], 111, 111, None, first_time + 3600, "Перенесённый план")]
    assert client.put(f"/api/todos/{rid}", json=update).status_code == 409

    for _ in range(2):
        assert client.post(f"/api/todo_done/{rid}", json={"done": True}).json()["ok"]
        assert active() == []
    assert client.post(f"/api/todo_done/{rid}", json={"done": "true"}).status_code == 422
    assert client.post(f"/api/todo_done/{rid}", json={"done": False}).json()["ok"]
    assert len(active()) == 1 and active()[0][0] != initial[0][0]

    foreign = client.get("/api/todos", headers={"X-Telegram-Init-Data": "uid:333"}).json()
    assert all(item.get("plan_day") != day for item in foreign)
    assert "Перенесённый план" not in str(foreign)
    assert client.get("/api/todos", headers={"X-Telegram-Init-Data": "uid:111"}).json()
    assert client.delete(f"/api/todo/{rid}").json()["ok"]
    assert active() == []
    data = json.loads(todos.read_text())
    assert data["333"]["default"][0]["text"] == "Чужая задача"
    assert any(item["id"] == other["id"] for item in data["111"]["Планы на день"])


def test_upcoming_plans_is_a_configurable_workspace_block():
    from workspace_api import preferences
    value={'order':['upcoming_plans','todos','reminders','since'],'hidden':['upcoming_plans'],'compact':True}
    assert preferences(value)==value


def test_inbox_is_private_complete_and_triage_keeps_original_note(workspace):
    (client, notes, *_), _, _ = workspace
    seed = [
        {"id": 9, "user_id": 333, "text": "Other owner", "tags": ["входящие"]},
        {"id": 10, "user_id": 111, "text": "Мем", "collection": "memes", "tags": ["входящие"]},
        {"id": 11, "user_id": 111, "text": "Старая мысль", "tags": ["#Входящие", "other"]},
        *[{"id": i, "user_id": 111, "text": "Обычная заметка", "tags": []} for i in range(12, 72)],
    ]
    notes.write_text(json.dumps(seed, ensure_ascii=False))
    body={"text":"Новая мысль","tags":["входящие","project"]}
    first=create(client,body=body,token="inbox-capture-0001").json()
    assert first["ok"] and create(client,body=body,token="inbox-capture-0001").json()==first
    items=client.get("/api/inbox").json()["items"]
    assert [r["id"] for r in items]==[first["id"],11]
    assert items[-1]["inbox_tags"]==["#Входящие"]
    old=items[-1]
    command={"type":"note","ids":[11],"expected":[{"id":11,"revision":old["_revision"]}],"action":"note_tags_remove","value":"входящие"}
    assert client.post("/api/records/bulk",json=command).json()["ok"]
    assert client.post("/api/records/bulk",json=command).status_code==409
    note=next(r for r in json.loads(notes.read_text()) if r["id"]==11)
    assert note["text"]=="Старая мысль" and note["tags"]==["other"]
    assert [r["id"] for r in client.get("/api/inbox").json()["items"]]==[first["id"]]
    client.headers["X-Telegram-Init-Data"]="uid:333"
    assert [r["id"] for r in client.get("/api/inbox").json()["items"]]==[9]
    client.headers.pop("X-Telegram-Init-Data")
    assert client.get("/api/inbox").status_code in (401,403)


def test_quick_snooze_accepts_exact_expected_occurrence_but_rejects_stale_one(workspace):
    (client, _, _, _, database, _), _, _ = workspace
    from datetime import datetime
    from zoneinfo import ZoneInfo
    old = int(time.time())+3600
    created = create(client, '/api/reminders', {'text':'Перенос','at_ts':old}, token='rem-snooze-create-0001').json()
    assert created['ok']
    rid=created['id']
    with sqlite3.connect(database) as connection:
        due=connection.execute('SELECT next_run_utc_ts FROM reminders WHERE id=?',(rid,)).fetchone()[0]
    target=datetime.fromtimestamp(due+3600,ZoneInfo('Europe/Moscow')).strftime('%Y-%m-%dT%H:%M')
    base={'text':'Перенос','next_run_utc_ts':due,'kind':'once'}
    packet={'path':f'/api/reminders/{rid}','method':'PATCH','base':base,
            'body':{'datetime':target,'expected_next_run_utc_ts':due},'request_id':'rem-snooze-exact-0001'}
    first=client.post('/api/workspace/update',json=packet)
    assert first.status_code==200 and first.json()['ok']
    with sqlite3.connect(database) as connection:
        new=connection.execute('SELECT next_run_utc_ts FROM reminders WHERE id=?',(rid,)).fetchone()[0]
    assert new>due
    packet['request_id']='rem-snooze-stale-0001'
    stale=client.post('/api/workspace/update',json=packet)
    assert stale.status_code==409 and stale.json()['review']
    with sqlite3.connect(database) as connection:
        assert connection.execute('SELECT next_run_utc_ts FROM reminders WHERE id=?',(rid,)).fetchone()[0]==new


def test_shared_explicit_versions_preserve_stale_intent_through_direct_and_queued_api(workspace, monkeypatch):
    (client,*_), _, _ = workspace
    class Core:
        class Conflict(Exception): pass
        class AccessDenied(Exception): pass
        class NotFound(Exception): pass
        def __init__(self): self.version=4; self.done=False; self.text='Новый текст'
        def set_done(self, iid, uid, done, version=None):
            if uid!=111: raise self.AccessDenied('Нет доступа')
            if version is not None and version!=self.version: raise self.Conflict('Пункт изменился')
            self.done=done;self.version+=1;return {'changed':True,'version':self.version}
        def edit_item(self, iid, uid, text, version=None):
            if uid!=111: raise self.AccessDenied('Нет доступа')
            if version!=self.version: raise self.Conflict('Пункт изменился')
            self.text=text;self.version+=1;return self.version
    core=Core();monkeypatch.setattr(D,'_shared_mod',core)
    path='/api/shared/items/7'
    assert client.patch(path,json={'done': 'false'}).status_code==422
    assert client.patch(path,json={'done': True,'version':3}).json()['conflict']
    assert not core.done and core.version==4
    def enqueue(body,base,token):
        return client.post('/api/workspace/update',json={'path':path,'method':'PATCH','body':body,'base':{'version':base},'request_id':token})
    assert enqueue({'done':True,'version':3},4,'shared-stale-done-1').status_code==422
    assert enqueue({'done':True,'version':3},3,'shared-stale-done-2').status_code==409
    assert not core.done
    good=enqueue({'done':True,'version':4},4,'shared-valid-done-1');assert good.json()['ok'] and core.done
    assert enqueue({'done':True,'version':4},4,'shared-valid-done-1').json()==good.json() and core.version==5
    assert enqueue({'text':'Старый текст','version':4},4,'shared-stale-edit-1').status_code==409 and core.text=='Новый текст'
    assert enqueue({'text':'Исправление','version':5},5,'shared-valid-edit-1').json()['ok'] and core.text=='Исправление'
    client.headers['X-Telegram-Init-Data']='uid:333'
    assert client.patch(path,json={'done':False,'version':6}).status_code==403


def test_workspace_plan_guard_survives_update_race(workspace, monkeypatch):
    (client, _, todos, _, _, _), _, _ = workspace
    rid = create(client, '/api/todos',
                 {'text':'План', 'plan_day':'2027-01-02', 'plan_time':'12:00'},
                 token='plan-create-race-0001').json()['id']
    original = D.api_todo_update

    async def concurrent_update(todo_id, payload, request):
        data = json.loads(todos.read_text())
        record = data['111']['default'][0]
        record['plan_day'] = '2027-01-03'
        todos.write_text(json.dumps(data))
        return await original(todo_id, payload, request)

    monkeypatch.setattr(D, 'api_todo_update', concurrent_update)
    packet = {'path':f'/api/todos/{rid}', 'method':'PUT',
              'body':{'text':'План','list':'default','plan_day':'2027-01-04','plan_time':'12:00'},
              'base':{'text':'План','list':'default','done':False,
                      'plan_day':'2027-01-02','plan_time':'12:00'},
              'request_id':'plan-update-race-0001'}
    result = client.post('/api/workspace/update', json=packet)
    assert result.status_code == 409, result.text
    assert json.loads(todos.read_text())['111']['default'][0]['plan_day'] == '2027-01-03'


def test_week_overview_is_read_only_scoped_and_crosses_new_year(workspace, monkeypatch):
    from datetime import datetime
    import workspace_api as WA
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2027, 1, 3, 12, tzinfo=tz)
    monkeypatch.setattr(WA, 'datetime', Clock)
    (client, _, todos, _, database, _), prefs, _ = workspace
    todos.write_text(json.dumps({
        '111':{'main':[
            {'id':1,'created_at':'2026-12-28 08:00','done':True,'done_at':'2026-12-30 09:00'},
            {'id':2,'created_at':'2026-12-27 08:00','deadline_at':int(Clock(2027,1,1,15,tzinfo=D.MSK).timestamp()),'done':False},
            {'id':3,'created_at':'2026-12-18 08:00','done':True,'done_at':'2027-01-03 09:00'},
            {'id':4,'created_at':'2026-12-20 08:00','plan_day':'2027-01-02','done':True,'done_at':'2027-01-02 09:00'},
            {'id':5,'created_at':'2026-12-28 08:00','plan_day':'2027-01-03','done':False},
            {'id':6,'created_at':'2026-12-27 08:00','done':False},
            {'id':7,'created_at':'2027-01-04 08:00','done':False},
            {'id':8,'created_at':'2026-12-21 08:00','done':True,'done_at':'2026-12-28 09:00'},
        ]},
        '333':{'main':[{'id':9,'created_at':'2026-12-28 08:00','done':True,'done_at':'2026-12-29 08:00'}]}
    }))
    with sqlite3.connect(database) as c:
        c.execute('CREATE TABLE expenses(user_id INTEGER, day TEXT, amount REAL, note TEXT)')
        c.executemany('INSERT INTO expenses VALUES (?,?,?,?)',[
            (111,'2026-12-28',100.2,'private'),(111,'2027-01-03',50.3,'private'),
            (111,'2027-01-04',999,'future'),(333,'2026-12-31',999,'foreign'),
            (111,'2026-12-27',44,'previous')])
    original=(todos.read_bytes(),prefs.read_bytes(),database.read_bytes())
    r=client.get('/api/workspace/week')
    assert r.status_code==200 and r.headers['Cache-Control']=='no-store'
    x=r.json()
    assert x['start']=='2026-12-28' and x['end']=='2027-01-03' and x['current_start']==x['start']
    assert x['end_ms']-x['start_ms']==7*86400000
    assert x['tasks']=={'done':3,'total':4} and x['plans']=={'done':1,'total':2}
    assert x['expenses']==150.5 and 'private' not in r.text and 'foreign' not in r.text
    previous=client.get('/api/workspace/week?monday=2026-12-21').json()
    assert previous['tasks']=={'done':0,'total':3} and previous['expenses']==44
    assert 'expenses' not in client.get('/api/workspace/week?expenses=false').json()
    other=client.get('/api/workspace/week',headers={'X-Telegram-Init-Data':'uid:333'}).json()
    assert other['tasks']=={'done':1,'total':1} and other['expenses']==999
    for monday in ('2026-12-29','2027-01-04','bad','1999-12-27'):
        assert client.get('/api/workspace/week',params={'monday':monday}).status_code==422
    assert client.get('/api/workspace/week',headers={'X-Telegram-Init-Data':'bad'}).status_code in (401,403)
    assert (todos.read_bytes(),prefs.read_bytes(),database.read_bytes())==original
    version=client.get('/api/workspace/preferences').json()['version']
    saved=client.put('/api/workspace/preferences',json={'version':version,'today':{'order':['week_overview'],'hide_week_expenses':True}})
    assert saved.status_code==200 and saved.json()['today']['hide_week_expenses'] is True
    assert 'expenses' not in client.get('/api/workspace/week').json()
    assert client.get('/api/workspace/week',headers={'X-Telegram-Init-Data':'uid:333'}).json()['expenses']==999
    assert client.put('/api/workspace/preferences',json={'version':saved.json()['version'],'today':{'hide_week_expenses':1}}).status_code==422

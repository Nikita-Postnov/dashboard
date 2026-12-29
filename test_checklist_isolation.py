"""Two accounts with identical checklist names must never affect each other."""
import concurrent.futures
import json
import sqlite3
import time
import threading

import pytest

import dashboard as D
from fastapi.testclient import TestClient
from test_isolation_audit import env, O, X, SECRET  # noqa: F401


@pytest.fixture
def checks(env, monkeypatch):
    paths = {'_CHECKS_PATH': 'checks.json', '_CHECKS_KIND_PATH': 'checks_kind.json'}
    for key, name in paths.items():
        monkeypatch.setattr(D, key, str(env.tmp / name))
    (env.tmp / 'checks.json').write_text(json.dumps({
        str(O): {'Same': [{'t': SECRET}], 'Owner only': []},
        str(X): {'Same': [{'t': 'mine'}]}}))
    # Flat legacy metadata is the owner's; numeric names must not become UIDs.
    (env.tmp / 'checks_kind.json').write_text(json.dumps({'Same': 'general', str(X): 'general'}))
    (env.tmp / 'tpl.json').write_text(json.dumps({'rem': [1], 'check': ['Same']}))
    return env


def item(call, uid):
    status, rows = call(uid, 'GET', '/api/checks')
    assert status == 200
    return next(row for row in rows if row['name'] == 'Same')


def test_same_name_kind_is_private_and_survives_reload(checks):
    assert item(checks, O)['kind'] == 'general'
    assert item(checks, X)['kind'] == 'sport'
    assert checks(X, 'POST', '/api/checks/set_kind', {'name': 'Same', 'kind': 'general', 'uid': O})[1]['ok']
    assert checks(O, 'POST', '/api/checks/set_kind', {'name': 'Same', 'kind': 'sport'})[1]['ok']
    assert item(checks, X)['kind'] == 'general'
    assert item(checks, O)['kind'] == 'sport'
    saved = json.loads((checks.tmp / 'checks_kind.json').read_text())
    assert saved['_version'] == 2
    assert saved['users'][str(O)][str(X)] == 'general'
    assert saved['users'][str(X)] == {'Same': 'general'}


@pytest.mark.parametrize('route,body', [
    ('/api/checks/set_kind', {'name': 'Owner only', 'kind': 'general'}),
    ('/api/template/toggle', {'type': 'check', 'key': 'Owner only'}),
])
def test_metadata_writes_require_own_list(checks, route, body):
    before = {name: (checks.tmp / name).read_bytes() for name in ('checks_kind.json', 'tpl.json')}
    assert checks(X, 'POST', route, body)[1]['ok'] is False
    assert before == {name: (checks.tmp / name).read_bytes() for name in before}


def test_same_name_templates_are_private_preserving_owner_legacy(checks):
    assert item(checks, O)['tpl'] is True
    assert item(checks, X)['tpl'] is False
    assert checks(X, 'POST', '/api/template/toggle', {'type': 'check', 'key': 'Same'})[1]['tpl'] is True
    assert checks(O, 'POST', '/api/template/toggle', {'type': 'check', 'key': 'Same'})[1]['tpl'] is False
    assert item(checks, X)['tpl'] is True
    assert item(checks, O)['tpl'] is False
    assert checks(X, 'POST', '/api/template/toggle', {'type': 'rem', 'key': 1})[1]['ok'] is False
    assert json.loads((checks.tmp / 'tpl.json').read_text())['rem'] == [1]


def test_rename_changes_only_own_reminder_references(checks):
    with sqlite3.connect(checks.db) as connection:
        connection.execute('UPDATE reminders SET checklist=?', (json.dumps({'cl_ref': 'Same'}),))
        connection.execute('INSERT INTO reminders(chat_id,user_id,text,kind,next_run_utc_ts,created_at_utc_ts,checklist) '
                           'VALUES(?,?,?,?,?,?,?)', (X, X, 'mine', 'once', int(time.time()) + 1000,
                           int(time.time()), json.dumps({'cl_ref': 'Same'})))
    assert checks(X, 'POST', '/api/checks/rename', {'old': 'Same', 'new': 'Renamed', 'user_id': O})[1]['ok']
    with sqlite3.connect(checks.db) as connection:
        rows = {uid: json.loads(cl)['cl_ref'] for uid, cl in connection.execute('SELECT user_id,checklist FROM reminders')}
    assert rows == {O: 'Same', X: 'Renamed'}
    saved = json.loads((checks.tmp / 'checks.json').read_text())
    assert 'Same' in saved[str(O)] and 'Renamed' not in saved[str(O)]


def test_corrupt_metadata_does_not_overwrite_existing_file(checks):
    path = checks.tmp / 'checks_kind.json'
    path.write_bytes(b'{broken')
    status, result = checks(X, 'POST', '/api/checks/set_kind', {'name': 'Same', 'kind': 'general'})
    assert status == 503 and result['ok'] is False
    assert path.read_bytes() == b'{broken'


@pytest.mark.parametrize('path,route,body,writer', [
    ('checks.json', '/api/checks/add', {'name': 'Same', 'text': 'new item'}, '_write_checks'),
    ('tpl.json', '/api/template/toggle', {'type': 'check', 'key': 'Same'}, '_tpl_save'),
    ('orders.json', '/api/orders/add', {'name': 'New', 'text': 'new item'}, '_write_orders'),
])
def test_simultaneous_writes_cannot_erase_other_account(checks, monkeypatch, path, route, body, writer):
    barrier = threading.Barrier(2, timeout=10)
    original = getattr(D, writer)
    def commit(*args):
        barrier.wait()
        return original(*args)
    monkeypatch.setattr(D, writer, commit)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda uid: (uid, checks(uid, 'POST', route, body)), (O, X)))
    assert sorted(result[0] for _, result in results) == [200, 409]
    # The rejected writer recomputes its snapshot on retry instead of overwriting.
    monkeypatch.setattr(D, writer, original)
    uid = next(uid for uid, result in results if result[0] == 409)
    assert checks(uid, 'POST', route, body)[1]['ok']
    data = json.loads((checks.tmp / path).read_text())
    if path == 'tpl.json':
        assert data['check'] == [] and data['_users'][str(X)]['check'] == ['Same']
    else:
        assert str(O) in data and str(X) in data
        if path == 'checks.json':
            assert data[str(O)]['Same'][0]['t'] == SECRET
            assert data[str(X)]['Same'][0]['t'] == 'mine'
        for uid in (O, X):
            assert any(row['t'] == 'new item' for row in data[str(uid)][body['name']])


@pytest.mark.parametrize('name,route,body', [
    ('checks.json', '/api/checks/add', {'name': 'Same', 'text': 'new'}),
    ('orders.json', '/api/orders/add', {'name': 'New', 'text': 'new'}),
    ('tpl.json', '/api/template/toggle', {'type': 'check', 'key': 'Same'}),
])
def test_unreadable_shared_file_is_not_replaced(checks, name, route, body):
    path = checks.tmp / name
    path.write_bytes(b'{broken')
    assert checks(X, 'POST', route, body)[0] == 503
    assert path.read_bytes() == b'{broken'


def test_parallel_requests_keep_user_context(checks):
    def read(uid):
        return uid, checks(uid, 'GET', '/api/notes')[1]
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(read, [O, X] * 15))
    for uid, rows in results:
        text = json.dumps(rows, ensure_ascii=False)
        assert (SECRET in text) == (uid == O)


@pytest.mark.parametrize('method,path', [
    ('GET', '/api/vault/meta'), ('GET', '/api/vault/items'),
    ('POST', '/api/vault/item'), ('GET', '/api/storage/list'),
    ('GET', '/api/storage/raw?path=secret.txt'), ('POST', '/api/storage/upload'),
    ('DELETE', '/api/storage/delete?path=secret.txt'), ('GET', '/api/storage/yandex/status'),
])
def test_private_storage_and_vault_reject_other_registered_account(checks, method, path):
    assert checks(X, method, path, {} if method == 'POST' else None)[0] == 403


def test_all_private_api_routes_reject_unsigned_requests(checks):
    # НП: Заставка мемов — общедоступный статический ресурс без данных пользователя.
    public = ('/api/health', '/api/demo/shop', '/api/achievements', '/api/leaderboard', '/api/nprunner/')
    import android_widget
    import browser_watch
    import desk_link
    import android_app_api
    for route in D.app.routes:
        if (not route.path.startswith('/api/') or route.path.startswith(public)
                or route.path == '/api/memes/intro-image'):
            continue
        path = route.path
        for parameter in getattr(route, 'param_convertors', {}):
            path = path.replace('{' + parameter + '}', '1')
        for method in route.methods:
            if (android_widget.native_route(method, path) or browser_watch.native_route(method, path)
                    or desk_link.native_route(method, path) or android_app_api.native_route(method, path)):
                continue  # These routes have scoped-token authentication tests.
            with TestClient(D.app) as client:
                assert client.request(method, path, json={}).status_code == 403, (method, path)


def test_weekly_workout_cycle_reset_copy_and_account_isolation(checks, monkeypatch):
    week = ['2026-12-28']
    monkeypatch.setattr(D, '_checks_week', lambda uid: week[0])
    def post(path, **body):
        status, result = checks(X, 'POST', '/api/checks/' + path, {'name': 'Same', **body})
        assert status == 200 and result['ok'], result
        return result
    post('add', text='Приседания: 10, 12')
    post('set_weekly', idx=1, text='Приседания', weekly=True)
    post('sub_toggle', idx=1, sidx=0, week=week[0])
    post('sub_toggle', idx=1, sidx=1, week=week[0], more=True)
    assert not item(checks, X)['items'][1]['d']
    post('sub_toggle', idx=1, sidx=0, week=week[0])
    post('sub_toggle', idx=1, sidx=1, week=week[0])
    post('toggle', idx=0)
    post('reset', done=False)
    rows = item(checks, X)['items']
    assert not rows[0]['d']
    assert rows[1]['d'] and rows[1]['weekly_done'] == week[0] == rows[1]['weekly_reported']
    assert all(s['d'] for s in rows[1]['s'])
    assert 'weekly' not in item(checks, O)['items'][0]
    post('copy', **{'from': 'Same', 'to': 'Copy'})
    copy = next(r for r in checks(X,'GET','/api/checks')[1] if r['name']=='Copy')
    assert copy['items'][1]['weekly'] and not copy['items'][1]['d']
    assert 'weekly_done' not in copy['items'][1]
    # A legacy reset of the shared JSON cannot erase a recorded weekly completion.
    path = checks.tmp / 'checks.json'
    data = json.loads(path.read_text())
    row = data[str(X)]['Same'][1]
    row['d'] = False
    for sub in row['s']:
        sub['d'] = False
    path.write_text(json.dumps(data))
    assert item(checks, X)['items'][1]['d']
    week[0] = '2027-01-04'
    fresh = item(checks, X)['items'][1]
    assert fresh['weekly'] and not fresh['d']
    assert all(not sub['d'] for sub in fresh['s'])
    assert 'weekly_reported' not in fresh
    assert checks(X,'POST','/api/checks/toggle',{'name':'Same','idx':1,'week':'2026-12-28'})[1]['ok'] is False
    post('toggle', idx=1, week=week[0])
    post('toggle', idx=1, week=week[0])
    assert not item(checks,X)['items'][1]['d']
    post('set_weekly', idx=1, text='Приседания', weekly=False)
    assert 'weekly' not in item(checks,X)['items'][1]


def test_weekly_metadata_rejects_general_foreign_or_stale_item(checks, monkeypatch):
    monkeypatch.setattr(D, '_checks_week', lambda uid:'2026-12-28')
    route='/api/checks/set_weekly'
    for uid, body in [(O, {'name':'Same','idx':0,'text':SECRET,'weekly':True}),
                     (X, {'name':'Owner only','idx':0,'text':SECRET,'weekly':True}),
                     (X, {'name':'Same','idx':0,'text':'stale','weekly':True}),
                     (X, {'name':'Same','idx':0,'text':'mine','weekly':'true'})]:
        assert checks(uid,'POST',route,body)[1]['ok'] is False


def test_weekly_monday_boundary_in_user_timezone(monkeypatch):
    from datetime import datetime, timezone
    from zoneinfo import ZoneInfo
    class Clock(datetime):
        instant = datetime(2026,12,27,20,59,tzinfo=timezone.utc)
        @classmethod
        def now(cls, tz=None):
            return cls.instant.astimezone(tz)
    monkeypatch.setattr(D,'datetime',Clock)
    monkeypatch.setattr(D,'_quick_user_tz',lambda uid:ZoneInfo('Europe/Moscow'))
    assert D._checks_week(1)=='2026-12-21'
    Clock.instant = datetime(2026,12,27,21,0,tzinfo=timezone.utc)
    assert D._checks_week(1)=='2026-12-28'


def test_weekly_stale_reset_has_no_effect_and_kind_conversion_clears_flag(checks, monkeypatch):
    week = ['2026-12-28']
    monkeypatch.setattr(D, '_checks_week', lambda uid: week[0])
    def call(route, **body):
        return checks(X,'POST','/api/checks/'+route,{'name':'Same',**body})[1]
    assert call('set_weekly',idx=0,text='mine',weekly=True)['ok']
    assert call('toggle',idx=0,week=week[0])['ok']
    week[0]='2027-01-04'
    assert call('reset',done=True,week='2026-12-28')['ok'] is False
    assert not item(checks,X)['items'][0]['d']
    assert call('set_kind',kind='general')['ok']
    assert 'weekly' not in item(checks,X)['items'][0]


def test_superset_common_rounds_and_correction(checks, monkeypatch):
    week = ['2026-12-28']
    monkeypatch.setattr(D, '_checks_week', lambda uid: week[0])
    def call(route, **body):
        return checks(X,'POST','/api/checks/'+route,{'name':'Same',**body})[1]
    assert call('superset_save',title='Суперсет',rounds=3,exercises=['Отжимания — 15','Подтягивания — 8'])['ok']
    def group():
        return item(checks,X)['items'][1]
    def mark(idx,done=True,expected=None):
        return call('superset_mark',idx=1,sidx=idx,done=done,expected=group() if expected is None else expected)
    old=group()
    assert not old['d'] and old['superset']['done']==0
    assert mark(0)['round_finished'] is False
    assert not mark(0,expected=old)['ok']  # dropped/retried stale requests cannot count twice
    assert group()['superset']['done']==0 and group()['s'][0]['d']
    assert item(checks,X)['done']==1
    assert mark(1)['round_finished']
    assert group()['superset']['done']==1 and not any(s['d'] for s in group()['s'])
    assert item(checks,X)['done']==2 and item(checks,X)['total']==7
    for _ in range(2):
        assert not mark(0)['round_finished']
        assert mark(1)['round_finished']
    assert group()['d'] and group()['superset']['done']==3
    assert item(checks,X)['done']==6
    assert mark(1,False)['ok'] and group()['superset']['done']==2
    assert not group()['d'] and group()['s'][0]['d']
    assert mark(1)['round_finished']
    assert not call('sub_toggle',idx=1,sidx=0)['ok']
    assert not call('toggle',idx=1)['ok']
    assert not call('sub_add',idx=1,text='bad')['ok']
    assert call('reset',done=False)['ok']
    assert group()['superset']['done']==0 and not group()['d']
    assert call('set_weekly',idx=1,text='Суперсет',weekly=True)['ok']
    for _ in range(3):
        mark(0);mark(1)
    assert group()['weekly_done']==week[0]
    assert call('reset',done=False)['ok']
    assert group()['superset']['done']==3 and group()['weekly_reported']==week[0]
    assert call('copy',**{'from':'Same','to':'Copy'})['ok']
    copy=next(c for c in checks(X,'GET','/api/checks')[1] if c['name']=='Copy')
    assert copy['items'][1]['superset']['done']==0 and not copy['items'][1]['d']
    week[0]='2027-01-04'
    assert group()['superset']['done']==0 and not group()['d'] and not any(s['d'] for s in group()['s'])
    assert 'weekly_done' not in group()
    assert 'superset' not in item(checks,O)['items'][0]


def test_superset_combine_validates_exact_unused_exercises(checks):
    def call(route,**body):
        return checks(X,'POST','/api/checks/'+route,{'name':'Same',**body})[1]
    assert call('add',text='Отжимания: 15, 15, 15')['ok']
    assert call('add',text='Подтягивания x3: 8, 8')['ok']
    assert call('add',text='Разные: 10, 12')['ok']
    rows=item(checks,X)['items']
    sources=[{'idx':i,'expected':rows[i]} for i in [1,2]]
    body={'title':'Суперсет A','rounds':3,'exercises':['Отжимания — 15','Подтягивания — 8'],'sources':sources}
    assert not call('superset_save',**{**body,'exercises':['wrong','Подтягивания — 8']})['ok']
    assert len(item(checks,X)['items'])==4
    assert not call('superset_save',**{**body,'sources':[sources[0],{'idx':3,'expected':rows[3]}]})['ok']
    assert call('superset_save',**body)['ok']
    rows=item(checks,X)['items']
    assert len(rows)==3 and rows[1]['superset']=={'rounds':3,'done':0}
    assert [sub['t'] for sub in rows[1]['s']]==body['exercises']
    assert rows[2]['t']=='Разные' and rows[0]['t']=='mine'
    assert call('superset_save',idx=1,expected=rows[1],title='Новый',rounds=2,exercises=body['exercises'])['ok']
    group=item(checks,X)['items'][1]
    assert group['superset']['rounds']==2
    assert call('superset_mark',idx=1,sidx=0,expected=group,done=True)['ok']
    assert not call('superset_save',idx=1,expected=item(checks,X)['items'][1],title='Изменить',rounds=3,exercises=body['exercises'])['ok']
    assert call('superset_reset',idx=1,expected=item(checks,X)['items'][1])['ok']
    assert not call('set_kind',kind='general')['ok']
    assert checks(O,'POST','/api/checks/superset_save',{'name':'Same','title':'x','rounds':3,'exercises':['a','b']})[1]['ok'] is False


def test_superset_select_existing_and_new_exercises(checks):
    def call(route,**body):
        return checks(X,'POST','/api/checks/'+route,{'name':'Same',**body})[1]
    assert call('add',text='Отжимания: 15, 15')['ok']
    assert call('add',text='Пресс: 20, 20')['ok']
    rows=item(checks,X)['items']
    source={'idx':1,'expected':rows[1]}
    body={'title':'Смешанный','rounds':2,'exercises':['Отжимания — 15','Планка — 30 сек'],
          'sources':[source],'request_id':'mixedsuperset123456'}
    assert not call('superset_save',**{**body,'exercises':['Планка — 30 сек','Отжимания — 15']})['ok']
    assert not call('superset_save',**{**body,'sources':[]})['ok']
    assert item(checks,X)['items']==rows
    assert call('superset_save',**body)['ok']
    assert call('superset_save',**body)['ok']
    result=item(checks,X)['items']
    assert len(result)==3 and result[0]==rows[0] and result[2]==rows[2]
    assert [s['t'] for s in result[1]['s']]==body['exercises']
    assert result[1]['superset']['rounds']==2
    assert not call('superset_save',**{**body,'request_id':'mixedsuperset654321'})['ok']
    assert item(checks,X)['items']==result


def test_superset_expand_existing_block_keeps_named_exercises(checks):
    def call(route,**body):
        return checks(X,'POST','/api/checks/'+route,{'name':'Same',**body})[1]
    names=['Скалолаз 30','Боковая планка левая и правая стороны 30','Скручивания 20']
    assert call('add',text='Пресс: '+', '.join(names))['ok']
    assert call('add',text='Отжимания: 15, 12')['ok']
    rows=item(checks,X)['items']
    source={'idx':1,'expected':rows[1],'expand':True}
    body={'title':'Пресс','rounds':2,'exercises':names,'sources':[source],
          'request_id':'expandnamedblock123'}
    assert not call('superset_save',**{**body,'exercises':names[:2]})['ok']
    assert not call('superset_save',**{**body,'exercises':names[::-1]})['ok']
    assert item(checks,X)['items']==rows
    assert call('superset_save',**body)['ok']
    assert call('superset_save',**body)['ok']
    result=item(checks,X)['items']
    assert len(result)==3 and result[0]==rows[0] and result[2]==rows[2]
    assert [s['t'] for s in result[1]['s']]==names and result[1]['superset']['rounds']==2
    source2={'idx':2,'expected':result[2],'expand':True}
    assert call('superset_save',title='Разные повторения',rounds=1,
                exercises=['Отжимания — 15','Отжимания — 12'],sources=[source2])['ok']
    assert [s['t'] for s in item(checks,X)['items'][2]['s']]==['Отжимания — 15','Отжимания — 12']
    # Stale/started sources cannot be converted or removed.
    assert not call('superset_save',**{**body,'request_id':'anotherexpandnamed1'})['ok']
    assert checks(O,'POST','/api/checks/superset_save',{'name':'Same',**body})[1]['ok'] is False


def test_superset_creation_retries_do_not_duplicate(checks):
    body={'name':'Same','title':'Суперсет','rounds':3,'exercises':['a','b'],'request_id':'abcdef1234567890'}
    route='/api/checks/superset_save'
    assert checks(X,'POST',route,body)[1]['ok']
    assert checks(X,'POST',route,body)[1]['ok']
    assert len(item(checks,X)['items'])==2
    assert checks(X,'POST',route,{**body,'rounds':4})[1]['ok'] is False
    assert len(item(checks,X)['items'])==2


def test_superset_title_with_weekday_still_resets_rounds(checks):
    body={'name':'Same','title':'Суперсет ПН','rounds':1,'exercises':['a','b']}
    assert checks(X,'POST','/api/checks/superset_save',body)[1]['ok']
    for sidx in [0,1]:
        expect=item(checks,X)['items'][1]
        assert checks(X,'POST','/api/checks/superset_mark',{'name':'Same','idx':1,'sidx':sidx,'expected':expect,'done':True})[1]['ok']
    assert item(checks,X)['items'][1]['d']
    assert checks(X,'POST','/api/checks/reset',{'name':'Same','done':False})[1]['ok']
    assert item(checks,X)['items'][1]['superset']['done']==0

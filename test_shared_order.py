"""Real signed HTTP, persistence across requests, personal order and stale snapshots."""
import json

import pytest

from test_shared_api import cl as shared_client
import dashboard as D


@pytest.fixture
def cl(shared_client, monkeypatch, tmp_path):
    path = tmp_path / 'ui_prefs.json'
    path.write_text(json.dumps({'111': {'details': {'x': True}}, '222': {'tab_order': ['today']}}))
    monkeypatch.setattr(D, '_UI_PREFS_PATH', str(path))
    return shared_client


def setup(cl):
    ids = [cl(111, 'POST', '/api/shared', {'title': title})[1]['id'] for title in ['Первый','Второй','Третий']]
    for lid in ids:
        cl(111,'POST',f'/api/shared/{lid}/invite',{'uid':222})
        cl(222,'POST',f'/api/shared/{lid}/respond',{'accept':True})
    return [item['id'] for item in cl(111,'GET','/api/shared')[1]['lists']]


def test_order_is_personal_persistent_and_does_not_change_items_or_other_preferences(cl):
    previous = setup(cl)
    member = [item['id'] for item in cl(222,'GET','/api/shared')[1]['lists']]
    desired = previous[::-1]
    assert cl(111,'PUT','/api/shared/order',{'ids':desired,'expected':previous})[0] == 200
    assert [item['id'] for item in cl(111,'GET','/api/shared')[1]['lists']] == desired
    assert [item['id'] for item in cl(222,'GET','/api/shared')[1]['lists']] == member
    prefs = json.loads(open(D._UI_PREFS_PATH).read())
    assert prefs['111']['details'] == {'x':True} and prefs['222']['tab_order'] == ['today']
    # Independent module reload and HTTP session keep the persisted order.
    D._shared_mod = None
    assert [item['id'] for item in cl(111,'GET','/api/shared')[1]['lists']] == desired
    assert cl(111,'GET',f'/api/shared/{desired[0]}')[1]['items'] == []


def test_stale_reorder_creation_archive_and_foreign_ids_are_rejected(cl):
    before = setup(cl)
    assert cl(111,'PUT','/api/shared/order',{'ids':before[::-1],'expected':before})[0] == 200
    assert cl(111,'PUT','/api/shared/order',{'ids':before,'expected':before})[0] == 409
    current = before[::-1]
    assert cl(333,'PUT','/api/shared/order',{'ids':current,'expected':current})[0] == 409
    new = cl(111,'POST','/api/shared',{'title':'Новый'})[1]['id']
    assert cl(111,'PUT','/api/shared/order',{'ids':current,'expected':current})[0] == 409
    assert [item['id'] for item in cl(111,'GET','/api/shared')[1]['lists']] == current+[new]
    cl(111,'DELETE',f'/api/shared/{current[0]}')
    assert [item['id'] for item in cl(111,'GET','/api/shared')[1]['lists']] == current[1:]+[new]


@pytest.mark.parametrize('ids', [[1,1], [True], ['1'], [], [-1], None])
def test_bad_ids_cannot_write_preferences(cl, ids):
    before = open(D._UI_PREFS_PATH).read()
    assert cl(111,'PUT','/api/shared/order',{'ids':ids,'expected':[]})[0] == 422
    assert open(D._UI_PREFS_PATH).read() == before


def test_item_order_is_shared_persistent_guarded_and_appends_new_items(cl):
    lid = setup(cl)[0]
    ids = cl(111, 'POST', f'/api/shared/{lid}/items', {'text': 'Первый, Второй, Третий'})[1]['ids']
    detail = cl(222, 'GET', f'/api/shared/{lid}')[1]
    desired = ids[::-1]
    route = f'/api/shared/{lid}/items/order'
    assert cl(333, 'PUT', route, {'ids': desired, 'expected_rev': detail['rev']})[0] == 403
    assert cl(222, 'PUT', route, {'ids': desired, 'expected_rev': detail['rev']})[1]['ok']
    D._shared_mod = None
    changed = cl(111, 'GET', f'/api/shared/{lid}')[1]
    assert [item['id'] for item in changed['items']] == desired
    assert changed['rev'] > detail['rev']
    assert cl(111, 'PUT', route, {'ids': ids, 'expected_rev': detail['rev']})[0] == 409
    assert cl(111, 'PUT', route, {'ids': desired[:-1], 'expected_rev': changed['rev']})[0] == 409
    assert cl(111, 'PUT', route, {'ids': [True], 'expected_rev': changed['rev']})[0] == 422
    added = cl(111, 'POST', f'/api/shared/{lid}/items', {'text': 'Новый'})[1]['ids'][0]
    assert [item['id'] for item in cl(222, 'GET', f'/api/shared/{lid}')[1]['items']] == desired + [added]
    cl(111, 'PATCH', f'/api/shared/items/{desired[0]}', {'done': True})
    finished = cl(111, 'GET', f'/api/shared/{lid}')[1]
    assert finished['items'][-1]['id'] == desired[0]
    assert cl(111, 'PUT', route, {'ids': [item['id'] for item in finished['items']][::-1], 'expected_rev': finished['rev']})[0] == 422

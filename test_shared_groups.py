"""Groups through signed HTTP: atomic membership, persistence, lost replies and access."""
import pytest
import dashboard as D
from test_shared_api import cl, _setup


def detail(cl, lid, uid=111):
    status, data = cl(uid, 'GET', f'/api/shared/{lid}')
    assert status == 200 and data['ok']
    return data


def group_body(data, title='Продукты', ids=None, token='a'*32):
    return {'title': title, 'item_ids': ids if ids is not None else [item['id'] for item in data['items']],
            'expected_rev': data['rev'], 'request_id': token}


def test_group_creation_selection_rename_transfer_delete_and_restart(cl):
    lid = _setup(cl)
    ids = cl(111, 'POST', f'/api/shared/{lid}/items', {'text': 'Молоко, Хлеб, Работа'})[1]['ids']
    first = detail(cl, lid)
    status, result = cl(222, 'POST', f'/api/shared/{lid}/groups', group_body(first, ids=ids[:2]))
    assert status == 200 and result['ok']
    gid = result['id']
    D._shared_mod = None
    grouped = detail(cl, lid)
    assert grouped['groups'] == [{'id': gid, 'title': 'Продукты'}]
    assert [item['group_id'] for item in grouped['items']] == [gid, gid, None]
    assert [item['text'] for item in grouped['items']] == ['Молоко', 'Хлеб', 'Работа']
    assert cl(111, 'PUT', f'/api/shared/{lid}/groups/{gid}', group_body(grouped, 'Кухня', ids[1:], 'b'*32))[1]['ok']
    renamed = detail(cl, lid, 222)
    assert renamed['groups'][0]['title'] == 'Кухня'
    assert [item['group_id'] for item in renamed['items']] == [None, gid, gid]
    cl(111, 'PATCH', f'/api/shared/items/{ids[1]}', {'done': True})
    snapshot = detail(cl, lid)
    assert cl(222, 'DELETE', f'/api/shared/{lid}/groups/{gid}', {'expected_rev': snapshot['rev']})[1]['ok']
    after = detail(cl, lid)
    assert after['groups'] == [] and len(after['items']) == 3
    assert all(item['group_id'] is None for item in after['items'])
    assert next(item for item in after['items'] if item['id'] == ids[1])['done'] is True


def test_lost_reply_replays_same_group_after_restart_without_duplicate_or_stale_overwrite(cl):
    lid = _setup(cl)
    ids = cl(111, 'POST', f'/api/shared/{lid}/items', {'text': 'Молоко, Хлеб'})[1]['ids']
    body = group_body(detail(cl, lid), ids=ids[:1])
    first = cl(111, 'POST', f'/api/shared/{lid}/groups', body)[1]
    D._shared_mod = None
    assert cl(111, 'POST', f'/api/shared/{lid}/groups', body)[1] == first
    assert len(detail(cl, lid)['groups']) == 1
    assert cl(111, 'POST', f'/api/shared/{lid}/groups', {**body, 'title': 'Другое'})[0] == 409
    stale = {**body, 'request_id': 'z'*32}
    assert cl(111, 'POST', f'/api/shared/{lid}/groups', stale)[0] == 409
    assert cl(111, 'DELETE', f"/api/shared/{lid}/groups/{first['id']}", {'expected_rev': body['expected_rev']})[0] == 409


def test_membership_move_between_groups_keeps_text_and_order(cl):
    lid = _setup(cl)
    ids = cl(111, 'POST', f'/api/shared/{lid}/items', {'text': 'Первый, Второй, Третий'})[1]['ids']
    a = cl(111, 'POST', f'/api/shared/{lid}/groups', group_body(detail(cl, lid), 'А', ids[:2]))[1]['id']
    b = cl(111, 'POST', f'/api/shared/{lid}/groups', group_body(detail(cl, lid), 'Б', ids[1:], 'b'*32))[1]['id']
    now = detail(cl, lid)
    assert [item['group_id'] for item in now['items']] == [a, b, b]
    desired = [ids[0], ids[2], ids[1]]
    assert cl(222, 'PUT', f'/api/shared/{lid}/items/order', {'ids': desired, 'expected_rev': now['rev']})[1]['ok']
    D._shared_mod = None
    assert [item['id'] for item in detail(cl, lid)['items']] == desired


def test_foreign_list_item_and_group_and_invited_user_cannot_modify_groups(cl):
    lid = _setup(cl)
    other = cl(333, 'POST', '/api/shared', {'title': 'Чужой'})[1]['id']
    foreign = cl(333, 'POST', f'/api/shared/{other}/items', {'text': 'Секрет'})[1]['ids'][0]
    snap = detail(cl, lid)
    assert cl(333, 'POST', f'/api/shared/{lid}/groups', group_body(snap))[0] == 403
    assert cl(111, 'POST', f'/api/shared/{lid}/groups', group_body(snap, ids=[foreign]))[0] == 422
    gid = cl(333, 'POST', f'/api/shared/{other}/groups', group_body(detail(cl, other, 333)))[1]['id']
    assert cl(111, 'PUT', f'/api/shared/{lid}/groups/{gid}', group_body(snap))[0] == 422
    assert cl(111, 'DELETE', f'/api/shared/{lid}/groups/{gid}', {'expected_rev': snap['rev']})[0] == 422
    cl(111, 'POST', f'/api/shared/{lid}/invite', {'uid': 333})
    assert cl(333, 'POST', f'/api/shared/{lid}/groups', group_body(detail(cl, lid)))[0] == 403
    assert detail(cl, lid)['groups'] == []


@pytest.mark.parametrize('patch', [{'title': ''}, {'title': 'x'*61}, {'item_ids': [True]}, {'item_ids': [1,1]}, {'request_id': 'bad'}, {'expected_rev': True}, {'item_ids': None}])
def test_invalid_group_never_changes_the_list(cl, patch):
    lid = _setup(cl)
    before = detail(cl, lid)
    body = {**group_body(before), **patch}
    assert cl(111, 'POST', f'/api/shared/{lid}/groups', body)[0] == 422
    assert detail(cl, lid) == before


def test_shared_groups_frontend():
    import shutil
    import subprocess
    from pathlib import Path
    node = shutil.which('node')
    if not node:
        pytest.skip('Node.js required for frontend tests')
    root = Path(__file__).parent
    dependencies = subprocess.run([node, '-e', "require('jsdom'); require('fake-indexeddb');"], cwd=root,
                                  capture_output=True, text=True, timeout=15)
    if dependencies.returncode:
        pytest.skip('Run npm ci to install the locked frontend test dependencies')
    result = subprocess.run([node, '--test', str(root / 'test_shared_groups.cjs')], cwd=root,
                            capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stdout + result.stderr

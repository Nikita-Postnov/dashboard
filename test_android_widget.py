"""Real scoped capabilities and shared SQLite transactions, with synthetic Telegram identities."""
import concurrent.futures
import hashlib
import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import android_widget as W
import dashboard as D


@pytest.fixture
def widget(monkeypatch, tmp_path):
    # conftest resolves NPCORE_BOT_DIR, a sibling checkout or the VPS installation.
    monkeypatch.setattr(D, "DB_PATH", str(tmp_path / "shared.db"))
    monkeypatch.setattr(D, "_shared_mod", None)
    monkeypatch.setattr(D, "_verify_init_data", lambda value: int(value[4:]) if value.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (111, 222, 333))
    core = D._shared()
    users = tmp_path / 'users.json'
    users.write_text(json.dumps({'111': {'name': 'Owner'}, '222': {'name': 'Member'}, '333': {'name': 'Other'}}))
    core.USERS_PATH = users
    first = core.create_list(111, "Купить вместе")
    second = core.create_list(111, "Другой список")
    core.add_items(first, 111, ["Молоко, Хлеб"])
    core.add_items(second, 111, ["Чужой пункт"])
    with TestClient(D.app) as client:
        yield client, core, first, second


def tg(uid=111):
    return {"X-Telegram-Init-Data": "uid:" + str(uid)}


def pair(client, lid, uid=111):
    response = client.post(f"/api/widget/pair/{lid}", headers=tg(uid))
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()["code"]


def connect(client, lid, uid=111):
    code = pair(client, lid, uid)
    response = client.post("/api/widget/redeem", json={"code": code, "name": "Мой Android"})
    assert response.status_code == 200, response.text
    data = response.json()
    return {"Authorization": "Bearer " + data["token"]}, data, code


def test_pair_is_one_time_hashed_and_authenticates_only_scoped_routes(widget):
    client, core, first, second = widget
    auth, device, code = connect(client, first)
    assert client.post("/api/widget/redeem", json={"code": code}).status_code == 401
    read = client.get("/api/widget/list", headers=auth)
    assert read.status_code == 200
    assert read.json()["id"] == first
    assert [x["text"] for x in read.json()["items"]] == ["Молоко", "Хлеб"]
    assert read.json()["members"] == [] and "owner_uid" not in read.json()
    for path in ("/api/shared", f"/api/shared/{second}", "/api/system", f"/api/widget/devices/{first}"):
        assert client.get(path, headers=auth).status_code == 403
    assert client.post(f"/api/widget/pair/{first}", headers=auth).status_code == 403
    assert client.get("/api/widget/list", params={"token": device["token"]}).status_code == 401
    with sqlite3.connect(core.DB_PATH) as db:
        values = str(db.execute("SELECT * FROM widget_devices").fetchall())
    assert device["token"] not in values and code not in values
    assert client.post(f"/api/widget/pair/{first}", headers=tg(333)).status_code == 403


def test_code_expiry_replacement_and_concurrent_single_use(widget, monkeypatch):
    client, _core, first, _second = widget
    old = pair(client, first)
    fresh = pair(client, first)
    assert client.post("/api/widget/redeem", json={"code": old}).status_code == 401
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: client.post("/api/widget/redeem", json={"code": fresh}).status_code, range(4)))
    assert sorted(results) == [200, 401, 401, 401]
    expired = pair(client, first)
    now = W.time.time()
    monkeypatch.setattr(W.time, "time", lambda: now + W.PAIR_TTL + 1)
    assert client.post("/api/widget/redeem", json={"code": expired}).status_code == 401


def test_explicit_marks_are_idempotent_versioned_and_list_scoped(widget):
    client, core, first, second = widget
    auth, _, _ = connect(client, first)
    item = client.get("/api/widget/list", headers=auth).json()["items"][0]
    wrong = core.list_detail(second, 111)["items"][0]
    def mark(it, **extra):
        return client.post(f"/api/widget/items/{it['id']}", headers=auth,
                           json={"done": True, "version": it["version"], **extra})
    assert mark(wrong).status_code == 404
    assert not core.list_detail(second, 111)["items"][0]["done"]
    assert mark(item, done="true").status_code == 422
    assert mark(item).json()["changed"] is True
    assert mark(item).json()["changed"] is False
    assert next(it for it in core.list_detail(first, 111)["items"] if it['id'] == item['id'])["version"] == item["version"] + 1
    undo = client.post(f"/api/widget/items/{item['id']}", headers=auth, json={"done": False, "version": item["version"]})
    assert undo.status_code == 409
    updated = next(it for it in core.list_detail(first, 111)["items"] if it['id'] == item['id'])
    core.edit_item(item["id"], 111, "Другой текст", updated["version"])
    assert client.post(f"/api/widget/items/{item['id']}", headers=auth,
                       json={"done": False, "version": updated["version"]}).status_code == 409


def test_revocation_owner_scope_and_native_disconnect(widget):
    client, _core, first, _second = widget
    auth, device, _ = connect(client, first)
    assert client.get(f"/api/widget/devices/{first}", headers=tg(333)).json()["devices"] == []
    assert client.delete(f"/api/widget/devices/{device['device_id']}", headers=tg(333)).status_code == 200
    assert client.get("/api/widget/list", headers=auth).status_code == 200
    client.delete(f"/api/widget/devices/{device['device_id']}", headers=tg())
    assert client.get("/api/widget/list", headers=auth).status_code == 401
    auth2, _, _ = connect(client, first)
    assert client.post("/api/widget/disconnect", headers=auth2).status_code == 200
    assert client.get("/api/widget/list", headers=auth2).status_code == 401


def test_kick_archive_account_disable_and_token_expiry(widget, monkeypatch):
    client, core, first, second = widget
    core.invite(first, 111, 222); core.respond_invite(first, 222, True)
    auth, _, _ = connect(client, first, 222)
    core.remove_member(first, 111, 222)
    assert client.get("/api/widget/list", headers=auth).status_code == 403
    assert client.post("/api/widget/disconnect", headers=auth).status_code == 200
    owner, _, _ = connect(client, first)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: False)
    assert client.get("/api/widget/list", headers=owner).status_code == 403
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid == 111)
    core.archive_list(first, 111)
    assert client.get("/api/widget/list", headers=owner).status_code == 403
    owner2, _, _ = connect(client, second)
    now = W.time.time(); monkeypatch.setattr(W.time, "time", lambda: now + W.DEVICE_TTL + 1)
    assert client.get("/api/widget/list", headers=owner2).status_code == 401


@pytest.mark.parametrize("code", [None, "", "short", "!" * 43, "A" * 10000, 123, {}, []])
def test_invalid_codes_and_bearers(widget, code):
    client, _, _, _ = widget
    assert client.post("/api/widget/redeem", json={"code": code}).status_code == 401
    assert client.get("/api/widget/list", headers={"Authorization": "Bearer invalid"}).status_code == 401


def test_limit_and_pairing_requires_current_membership(widget, monkeypatch):
    client, core, first, second = widget
    monkeypatch.setattr(W, "MAX_DEVICES", 2)
    for _ in range(2): connect(client, first)
    assert client.post(f"/api/widget/pair/{second}", headers=tg()).status_code == 409
    core.invite(first, 111, 222); core.respond_invite(first, 222, True)
    code = pair(client, first, 222); core.remove_member(first, 111, 222)
    assert client.post("/api/widget/redeem", json={"code": code}).status_code == 403


def test_public_apk_and_exact_native_whitelist(widget):
    client, _, _first, _ = widget
    response = client.get("/widget/android.apk")
    assert response.status_code == 200
    assert response.content[:2] == b"PK"
    expected = (Path(__file__).parent / 'android-widget/dist/SHA256SUMS').read_text().split()[0]
    assert hashlib.sha256(response.content).hexdigest() == expected
    assert response.headers["content-type"] == "application/vnd.android.package-archive"
    proxied = client.get('/api/widget/android.apk', headers={'X-Telegram-Init-Data': 'invalid'})
    assert proxied.status_code == 200 and proxied.content == response.content
    assert 'npcore-widget.apk' in proxied.headers['content-disposition']
    assert proxied.headers['access-control-allow-origin'] == 'https://web.telegram.org'
    assert proxied.headers['x-content-type-options'] == 'nosniff'
    head = client.head('/api/widget/android.apk', headers={'X-Telegram-Init-Data': 'invalid'})
    assert head.status_code == 200 and head.content == b''
    assert int(head.headers['content-length']) == len(proxied.content)
    for path in ('/api/widget/android.apk/extra', '/api/widget/android.apk.bak'):
        assert client.get(path).status_code == 403
    assert client.post('/api/widget/android.apk').status_code == 403
    for path in ("/api/widget/redeem/extra", "/api/widget/list/extra", "/api/widget/items/1/extra", "/api/widget/items/0", "/api/widget/items/0/delete", "/api/widget/items/1/delete/extra"):
        assert client.post(path).status_code == 403
    assert client.get("/api/widget/redeem").status_code == 403


def test_add_retry_is_atomic_scoped_and_survives_item_deletion(widget):
    client, core, first, second = widget
    auth, device, _ = connect(client, first)
    with core._connect() as db:
        db.execute("INSERT INTO widget_push_tokens VALUES(?,?,?)", (device["device_id"], "fixture-token-for-widget-push", W.time.time()))
    payload = {"text": "  Позвонить   папе  ", "request_id": "a" * 32, "list_id": second}
    before = core.list_detail(first, 111)["rev"]
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        replies = list(pool.map(lambda _: client.post("/api/widget/items", headers=auth, json=payload), range(4)))
    assert all(r.status_code == 200 for r in replies)
    assert sum(r.json()["changed"] for r in replies) == 1
    item_id = replies[0].json()["item_id"]
    assert {r.json()["item_id"] for r in replies} == {item_id}
    detail = core.list_detail(first, 111)
    added = next(i for i in detail["items"] if i["id"] == item_id)
    assert added["text"] == "Позвонить папе" and added["added_by"] == "Owner"
    assert detail["rev"] == before + 1
    assert [i["text"] for i in core.list_detail(second, 111)["items"]] == ["Чужой пункт"]
    with core._connect() as db:
        assert db.execute("SELECT count(*) FROM shared_events WHERE list_id=? AND action='add' AND text=?", (first, "Позвонить папе")).fetchone()[0] == 1
        # Push is queued by the same revision trigger, including for another widget.
        assert db.execute("SELECT revision FROM widget_push_outbox WHERE device=?", (device["device_id"],)).fetchone()[0] == detail["rev"]
    assert client.post("/api/widget/items", headers=auth, json={**payload, "text": "Другой текст"}).status_code == 409
    core.delete_item(item_id, 111)
    assert client.post("/api/widget/items", headers=auth, json=payload).json() == {"ok": True, "changed": False, "item_id": item_id}
    assert not any(i["id"] == item_id for i in core.list_detail(first, 111)["items"])


@pytest.mark.parametrize("payload", [{}, {"text": "", "request_id": "a"*32}, {"text": " "*10, "request_id": "a"*32},
    {"text": "a"*201, "request_id": "a"*32}, {"text": [], "request_id": "a"*32},
    {"text": "Текст", "request_id": "short"}, {"text": "Текст", "request_id": None}])
def test_add_validation(widget, payload):
    client, core, first, _ = widget
    auth, _, _ = connect(client, first)
    before = core.list_detail(first, 111)
    assert client.post("/api/widget/items", headers=auth, json=payload).status_code == 422
    assert core.list_detail(first, 111) == before


def test_add_limit_rollback_and_request_keys_are_device_scoped(widget, monkeypatch):
    client, core, first, second = widget
    auth, _, _ = connect(client, first)
    other, _, _ = connect(client, second)
    payload = {"text": "Новый пункт", "request_id": "b"*32}
    monkeypatch.setattr(core, "MAX_ITEMS_PER_LIST", 2)
    assert client.post("/api/widget/items", headers=auth, json=payload).status_code == 422
    monkeypatch.setattr(core, "MAX_ITEMS_PER_LIST", 300)
    bump = core._bump
    monkeypatch.setattr(core, "_bump", lambda *_: (_ for _ in ()).throw(RuntimeError("fixture rollback")))
    with pytest.raises(RuntimeError, match="fixture rollback"):
        client.post("/api/widget/items", headers=auth, json=payload)
    assert len(core.list_detail(first, 111)["items"]) == 2
    with core._connect() as db: assert db.execute("SELECT count(*) FROM widget_add_requests").fetchone()[0] == 0
    monkeypatch.setattr(core, "_bump", bump)
    assert client.post("/api/widget/items", headers=auth, json=payload).json()["changed"]
    assert client.post("/api/widget/items", headers=other, json=payload).json()["changed"]


def test_delete_version_retry_scope_and_events(widget):
    client, core, first, second = widget
    auth, _, _ = connect(client, first)
    item = core.list_detail(first, 111)["items"][0]
    wrong = core.list_detail(second, 111)["items"][0]
    def delete(value, version=None):
        return client.post(f"/api/widget/items/{value['id']}/delete", headers=auth,
                           json={"version": value["version"] if version is None else version})
    assert delete(wrong).status_code == 404
    assert delete(item, True).status_code == 422
    assert delete(item, 0).status_code == 422
    core.edit_item(item["id"], 111, "Теперь другой пункт", item["version"])
    assert delete(item).status_code == 409
    updated = next(i for i in core.list_detail(first, 111)["items"] if i["id"] == item["id"])
    before = core.list_detail(first, 111)["rev"]
    assert delete(updated).json() == {"ok": True, "changed": True}
    assert delete(updated).json() == {"ok": True, "changed": False}
    assert core.list_detail(first, 111)["rev"] == before + 1
    assert len(core.list_detail(second, 111)["items"]) == 1
    with core._connect() as db:
        assert db.execute("SELECT count(*) FROM shared_events WHERE list_id=? AND action='del' AND text=?", (first, "Теперь другой пункт")).fetchone()[0] == 1


def test_widget_writes_require_live_access_for_members_and_revoked_devices(widget):
    client, core, first, _ = widget
    core.invite(first, 111, 222); core.respond_invite(first, 222, True)
    auth, device, _ = connect(client, first, 222)
    payload = {"text": "От участника", "request_id": "c"*32}
    add = client.post("/api/widget/items", headers=auth, json=payload)
    assert add.status_code == 200
    item = next(i for i in core.list_detail(first, 111)["items"] if i["id"] == add.json()["item_id"])
    assert item["added_by"] == "Member"
    core.remove_member(first, 111, 222)
    assert client.post("/api/widget/items", headers=auth, json=payload).status_code == 403
    assert client.post(f"/api/widget/items/{item['id']}/delete", headers=auth, json={"version": item["version"]}).status_code == 403
    owner, value, _ = connect(client, first)
    client.delete(f"/api/widget/devices/{value['device_id']}", headers=tg())
    assert client.post("/api/widget/items", headers=owner, json=payload).status_code == 401
    assert client.post(f"/api/widget/items/{item['id']}/delete", headers=owner, json={"version": item["version"]}).status_code == 401
    assert client.post("/api/widget/items", json=payload).status_code == 401


@pytest.mark.parametrize("restriction", ["archived", "expired", "disabled"])
def test_all_new_writes_check_access_again(widget, monkeypatch, restriction):
    client, core, first, _ = widget
    auth, _, _ = connect(client, first)
    item = core.list_detail(first, 111)["items"][0]
    if restriction == "archived": core.archive_list(first, 111)
    elif restriction == "expired":
        now = W.time.time(); monkeypatch.setattr(W.time, "time", lambda: now + W.DEVICE_TTL + 1)
    else: monkeypatch.setattr(D, "_gate_uid_ok", lambda _uid: False)
    expected = 401 if restriction == "expired" else 403
    assert client.post("/api/widget/items", headers=auth, json={"text": "Нельзя добавить", "request_id": "d"*32}).status_code == expected
    assert client.post(f"/api/widget/items/{item['id']}/delete", headers=auth, json={"version": item["version"]}).status_code == expected
    with core._connect() as db:
        assert db.execute("SELECT count(*) FROM shared_items WHERE list_id=?", (first,)).fetchone()[0] == 2


def test_delete_rolls_back_with_event_and_revision(widget, monkeypatch):
    client, core, first, _ = widget
    auth, _, _ = connect(client, first)
    item = core.list_detail(first, 111)["items"][0]
    before = core.list_detail(first, 111)["rev"]
    def broken(*_): raise RuntimeError("fixture delete rollback")
    monkeypatch.setattr(core, "_bump", broken)
    with pytest.raises(RuntimeError, match="fixture delete rollback"):
        client.post(f"/api/widget/items/{item['id']}/delete", headers=auth, json={"version": item["version"]})
    assert core.list_detail(first, 111)["rev"] == before
    with core._connect() as db:
        assert db.execute("SELECT count(*) FROM shared_items WHERE id=?", (item["id"],)).fetchone()[0] == 1
        assert db.execute("SELECT count(*) FROM shared_events WHERE list_id=? AND action='del'", (first,)).fetchone()[0] == 0

@pytest.mark.parametrize('text,expected', [
    ('Мясо, хлеб, молоко, конфеты, чай, сок', ['Мясо', 'хлеб', 'молоко', 'конфеты', 'чай', 'сок']),
    (' ,  хлеб  , , молоко, ', ['хлеб', 'молоко']),
    ('Хлеб\nМолоко\r\n  Чай   зеленый ', ['Хлеб', 'Молоко', 'Чай зеленый']),
])
def test_widget_splits_items_and_retries_whole_batch_after_changes(widget, text, expected):
    client, core, first, second = widget
    auth, device, _ = connect(client, first)
    with core._connect() as db:
        db.execute('INSERT INTO widget_push_tokens VALUES(?,?,?)', (device['device_id'], 'fixture-batch-push', W.time.time()))
    payload = {'text': text, 'request_id': 'd' * 32, 'list_id': second}
    before = core.list_detail(first, 111)['rev']
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        responses = list(pool.map(lambda _: client.post('/api/widget/items', headers=auth, json=payload), range(4)))
    assert all(r.status_code == 200 for r in responses)
    assert sum(r.json()['changed'] for r in responses) == 1
    ids = responses[0].json()['item_ids']
    assert all(r.json()['item_ids'] == ids for r in responses)
    detail = core.list_detail(first, 111)
    assert [i['text'] for i in detail['items'] if i['id'] in ids] == expected
    assert detail['rev'] == before + 1
    assert [i['text'] for i in core.list_detail(second, 111)['items']] == ['Чужой пункт']
    with core._connect() as db:
        events = db.execute("SELECT text FROM shared_events WHERE list_id=? AND action='add' ORDER BY id", (first,)).fetchall()
        assert [row[0] for row in events][-len(expected):] == expected
        assert db.execute('SELECT revision FROM widget_push_outbox WHERE device=?', (device['device_id'],)).fetchone()[0] == detail['rev']
    core.edit_item(ids[0], 111, 'Другой текст')
    for tid in ids[1:]: core.delete_item(tid, 111)
    after = core.list_detail(first, 111)
    assert client.post('/api/widget/items', headers=auth, json=payload).json() == {'ok': True, 'changed': False, 'item_id': ids[0], 'item_ids': ids}
    assert core.list_detail(first, 111) == after
    assert client.post('/api/widget/items', headers=auth, json={**payload, 'text': 'Другой, набор'}).status_code == 409


@pytest.mark.parametrize('text', [',,', ' , \n , ', '\r\n'])
def test_separator_only_input_is_rejected_without_a_receipt(widget, text):
    client, core, first, _ = widget
    auth, _, _ = connect(client, first);before = core.list_detail(first, 111)
    assert client.post('/api/widget/items', headers=auth, json={'text': text, 'request_id': 'd' * 32}).status_code == 422
    assert core.list_detail(first, 111) == before
    with core._connect() as db:
        assert db.execute('SELECT count(*) FROM widget_add_requests').fetchone()[0] == 0
        assert db.execute('SELECT count(*) FROM widget_add_request_items').fetchone()[0] == 0


def test_batch_limit_and_mid_batch_error_roll_back_every_item_and_receipt(widget, monkeypatch):
    client, core, first, _ = widget
    auth, _, _ = connect(client, first);before = core.list_detail(first, 111)
    payload = {'text': 'Чай, Сыр', 'request_id': 'e' * 32}
    monkeypatch.setattr(core, 'MAX_ITEMS_PER_LIST', 3)
    assert client.post('/api/widget/items', headers=auth, json=payload).status_code == 422
    assert core.list_detail(first, 111) == before
    monkeypatch.setattr(core, 'MAX_ITEMS_PER_LIST', 4)
    event = core._event
    def fail_second(db, lid, uid, action, text='', *args):
        if text == 'Сыр': raise RuntimeError('batch failure')
        return event(db, lid, uid, action, text, *args)
    monkeypatch.setattr(core, '_event', fail_second)
    with pytest.raises(RuntimeError, match='batch failure'):
        client.post('/api/widget/items', headers=auth, json=payload)
    assert core.list_detail(first, 111) == before
    with core._connect() as db:
        assert db.execute('SELECT count(*) FROM widget_add_requests').fetchone()[0] == 0
        assert db.execute('SELECT count(*) FROM widget_add_request_items').fetchone()[0] == 0
    monkeypatch.setattr(core, '_event', event)
    assert client.post('/api/widget/items', headers=auth, json=payload).status_code == 200
    assert len(core.list_detail(first, 111)['items']) == 4


def test_newline_and_space_requests_cannot_alias_same_receipt(widget):
    client, core, first, _ = widget
    auth, _, _ = connect(client, first)
    payload = {'text': 'Хлеб\nМолоко', 'request_id': 'f' * 32}
    assert client.post('/api/widget/items', headers=auth, json=payload).status_code == 200
    assert client.post('/api/widget/items', headers=auth, json={**payload, 'text': 'Хлеб Молоко'}).status_code == 409


def test_pre_upgrade_comma_receipt_survives_schema_upgrade_and_deletion(widget):
    client, core, first, _ = widget
    auth, device, _ = connect(client, first)
    item = core.list_detail(first, 111)['items'][0]
    with core._connect() as db:
        db.execute('INSERT INTO widget_add_requests VALUES(?,?,?,?)', (device['device_id'], '0' * 32, 'Хлеб, Молоко', item['id']))
        db.execute('DROP TABLE widget_add_request_items')
    payload = {'text': 'Хлеб, Молоко', 'request_id': '0' * 32}
    before = core.list_detail(first, 111)
    assert client.post('/api/widget/items', headers=auth, json=payload).json() == {'ok': True, 'changed': False, 'item_id': item['id']}
    assert core.list_detail(first, 111) == before
    core.delete_item(item['id'], 111)
    after = core.list_detail(first, 111)
    assert not client.post('/api/widget/items', headers=auth, json=payload).json()['changed']
    assert core.list_detail(first, 111) == after


def test_members_are_names_only_active_and_follow_join_leave(widget):
    client, core, first, _second = widget
    auth, _, _ = connect(client, first)
    names = lambda h=auth: client.get("/api/widget/list", headers=h).json()["members"]
    assert names() == []
    rev = lambda: core._connect().execute("SELECT rev FROM shared_lists WHERE id=?", (first,)).fetchone()[0]
    before = rev()
    core.invite(first, 111, 222)
    assert names() == [], "pending invitation must stay hidden"
    core.respond_invite(first, 222, True)
    assert rev() > before, "join must bump revision so push refreshes the widget"
    assert names() == ["Member"]
    member, _, _ = connect(client, first, 222)
    assert names(member) == ["Owner"], "owner first, viewer excluded"
    core.invite(first, 111, 333); core.respond_invite(first, 333, True)
    assert names() == ["Member", "Other"]
    assert names(member) == ["Owner", "Other"]
    data = client.get("/api/widget/list", headers=auth).json()
    assert all(type(name) is str for name in data["members"]), "only display names reach the phone"
    assert set(data) == {"ok", "id", "title", "kind", "rev", "items", "members", "updated"}
    before = rev()
    core.leave(first, 333)
    assert rev() > before and names() == ["Member"]
    core.remove_member(first, 111, 222)
    assert names() == []


def test_member_names_are_trimmed_and_fallback(widget):
    client, core, first, _second = widget
    core.USERS_PATH.write_text(json.dumps({"111": {"name": "Owner"}, "222": {"name": "  Очень\n длинное " + "я" * 80},
                                           "333": {}}), encoding="utf-8")
    for uid in (222, 333):
        core.invite(first, 111, uid); core.respond_invite(first, uid, True)
    auth, _, _ = connect(client, first)
    long_name, missing = client.get("/api/widget/list", headers=auth).json()["members"]
    assert long_name.startswith("Очень длинное я") and len(long_name) == W.MEMBER_NAME_LEN
    assert missing == "Участник"

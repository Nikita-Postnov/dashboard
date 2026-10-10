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
    monkeypatch.setattr(D, "_SHARED_CORE_PATH", str(Path(__file__).parent.parent / "telegram-bot" / "shared_core.py"))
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
    assert "members" not in read.json() and "owner_uid" not in read.json()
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
    for path in ("/api/widget/redeem/extra", "/api/widget/list/extra", "/api/widget/items/1/extra", "/api/widget/items/0"):
        assert client.post(path).status_code == 403
    assert client.get("/api/widget/redeem").status_code == 403

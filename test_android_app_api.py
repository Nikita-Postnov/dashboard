"""Exercise the actual dashboard gate; all Android credentials and records are synthetic."""
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import dashboard as D
from test_auth_signatures import keys, telegram  # noqa: F401


@pytest.fixture
def client(monkeypatch, tmp_path, keys):
    monkeypatch.setattr(D, "_MINIAPP_HTML", str(Path(__file__).with_name("miniapp.html")))
    monkeypatch.setattr(D, "_NOTES_PATH", str(tmp_path / "notes.json"))
    monkeypatch.setattr(D, "_TODOS_PATH", str(tmp_path / "todos.json"))
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (D._ADMIN_USER_ID, 12345))
    async def fake_read(request):
        assert D._cur_uid() == request.state.uid == D._ADMIN_USER_ID
        return {"items": ["synthetic"]}
    for name in ("api_notes", "api_todos", "api_reminders_list"):
        monkeypatch.setattr(D, name, fake_read)
    return TestClient(D.app)


def signed(uid=None):
    return {"X-Telegram-Init-Data": telegram(user=json.dumps({"id": D._ADMIN_USER_ID if uid is None else uid}))}


def enroll(client):
    issued = client.post("/api/android/code", headers=signed())
    assert issued.status_code == 200
    assert issued.headers["cache-control"] == "no-store"
    code = issued.json()["code"]
    r = client.post("/api/android/pair", json={"code": code, "name": "Test Android"})
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"
    assert client.post("/api/android/pair", json={"code": code, "name": "Again"}).status_code == 401
    return {"Authorization": "Bearer " + r.json()["token"]}, r.json()["device_id"]


def test_native_read_and_revoke(client):
    auth, device_id = enroll(client)
    for path in ("session", "notes", "todos", "reminders"):
        response = client.get("/api/android/" + path, headers=auth)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        if path != "session":
            assert response.json() == {"items": ["synthetic"]}
    devices = client.get("/api/android/devices", headers=signed()).json()["devices"]
    assert devices[0]["id"] == device_id and "digest" not in devices[0]
    assert client.post("/api/android/revoke", headers=signed(), json={"device_id": device_id}).json()["ok"]
    assert client.get("/api/android/session", headers=auth).status_code == 401


def test_exact_scope_and_no_cross_credentials(client):
    auth, device_id = enroll(client)
    for path in ("/api/system", "/api/vault", "/api/notes", "/api/todos", "/api/reminders",
                 "/api/android/devices", "/api/android/session/extra", "/api/desk/status"):
        assert client.get(path, headers=auth).status_code == 403
    for path in ("/api/android/code", "/api/android/revoke", "/restart/dashboard", "/api/android/notes"):
        assert client.post(path, headers=auth, json={"device_id": device_id}).status_code == 403
    assert client.get("/api/android/session", headers=signed()).status_code == 401
    assert client.get("/api/android/session", params={"token": auth["Authorization"][7:]}).status_code == 401
    assert client.get("/api/desk/reminders", headers=auth).status_code == 401
    other_devices = client.get("/api/android/devices", headers=signed(12345))
    assert other_devices.status_code == 200 and other_devices.json() == {"devices": []}
    assert client.get("/api/android/devices", headers=signed(99999)).status_code == 403
    assert client.post("/api/android/code", headers=signed(12345)).status_code == 403
    other_revoke = client.post("/api/android/revoke", headers=signed(12345), json={"device_id": device_id})
    assert other_revoke.status_code == 200 and other_revoke.json() == {"ok": False}
    assert client.get("/api/android/devices", headers=signed()).json()["devices"][0]["id"] == device_id
    assert client.get("/api/android/session", headers=auth).status_code == 200


def test_disconnect_and_invalid_requests(client):
    auth, _ = enroll(client)
    assert client.post("/api/android/disconnect", headers=auth).status_code == 200
    assert client.get("/api/android/session", headers=auth).status_code == 401
    assert client.get("/api/android/session", headers={"Authorization": "Bearer invalid"}).status_code == 401
    assert client.post("/api/android/pair", json={"code": "invalid", "name": "Test"}).status_code == 401
    assert client.post("/api/android/revoke", headers=signed(), json={"device_id": True}).status_code == 422
    assert client.post("/api/android/revoke", headers=signed(), json={}).status_code == 422


def test_public_apk_only_exact_route(client, monkeypatch, tmp_path):
    import android_app_api as A
    path = tmp_path / "NPCore_0.1.apk"
    monkeypatch.setattr(A, "APK_PATH", path)
    assert client.get("/api/android/npcore.apk").status_code == 503
    path.write_bytes(b"synthetic APK")
    result = client.get("/api/android/npcore.apk")
    assert result.status_code == 200 and result.content == b"synthetic APK"
    assert result.headers["cache-control"] == "no-store"
    assert result.headers["content-type"] == "application/vnd.android.package-archive"
    assert client.head("/api/android/npcore.apk").status_code == 200
    assert client.post("/api/android/npcore.apk").status_code == 403
    assert client.get("/api/android/npcore.apk/extra").status_code == 403
    assert client.get("/api/android/devices").status_code == 403


def test_full_session_scope_and_revocation(client, monkeypatch):
    import android_app_api as A
    legacy, _ = enroll(client)
    assert client.post("/api/android/full/web-session", headers=legacy).status_code == 401
    assert client.post("/api/android/full/code", headers=signed(), json={}).status_code == 422
    assert client.post("/api/android/full/code", headers=signed(99999),
                       json={"confirm_full_access": True}).status_code == 403
    user_code = client.post("/api/android/full/code", headers=signed(12345),
                            json={"confirm_full_access": True})
    assert user_code.status_code == 200
    user_pair = client.post("/api/android/full/user-pair",
                            json={"code":user_code.json()["code"],"name":"Registered user"})
    assert user_pair.status_code == 200
    user_auth = {"Authorization":"Bearer " + user_pair.json()["token"]}
    assert client.post("/api/android/full/user-web-session", headers=user_auth).json()["uid"] == 12345
    user_cookie = {"Cookie": A.FULL_COOKIE + "=" + user_pair.json()["token"]}
    for restricted in ("/api/users","/api/system","/api/vault/meta"):
        assert client.get(restricted,headers=user_cookie).status_code == 403
    response = client.post("/api/android/full/code", headers=signed(),
                           json={"confirm_full_access": True})
    assert response.status_code == 200
    code = response.json()["code"]
    body = {"code": code, "name": "Full Android synthetic"}
    assert client.post("/api/android/pair", json=body).status_code == 401
    paired = client.post("/api/android/full/pair", json=body)
    assert paired.status_code == 200
    assert client.post("/api/android/full/pair", json=body).status_code == 401
    bearer = {"Authorization": "Bearer " + paired.json()["token"]}
    assert client.get("/api/android/devices", headers=bearer).status_code == 403
    exchanged = client.post("/api/android/full/web-session", headers=bearer)
    assert exchanged.status_code == 200
    assert exchanged.json()["uid"] == D._ADMIN_USER_ID
    header = exchanged.headers["set-cookie"].lower()
    for flag in ("httponly", "secure", "samesite=strict", "path=/"):
        assert flag in header
    cookie = {"Cookie": A.FULL_COOKIE + "=" + paired.json()["token"]}
    assert client.get("/api/android/devices", headers=cookie).status_code == 200
    assert client.post("/api/android/full/code", headers={**cookie, "Origin": A.FULL_ORIGIN},
                       json={"confirm_full_access": True}).status_code == 403
    revoke = {"device_id": paired.json()["device_id"]}
    for origin in ("https://untrusted.invalid", ""):
        assert client.post("/api/android/revoke", headers={**cookie, "Origin": origin},
                           json=revoke).status_code == 403
    assert client.post("/api/android/revoke", headers=signed(), json=revoke).status_code == 200
    assert client.get("/api/android/devices", headers=cookie).status_code == 401
    assert client.post("/api/android/full/web-session", headers=bearer).status_code == 401
    assert client.get("/api/android/session", headers=legacy).status_code == 200


def test_android_original_interface_requires_full_session(client):
    import android_app_api as A
    assert client.get("/android/app").status_code == 401
    legacy, _ = enroll(client)
    assert client.get("/android/app", headers={"Cookie": A.FULL_COOKIE+"="+legacy["Authorization"][7:]}).status_code == 401
    code = client.post("/api/android/full/code", headers=signed(),
                       json={"confirm_full_access": True}).json()["code"]
    device = client.post("/api/android/full/pair", json={"code":code,"name":"UI test"}).json()
    response = client.get("/android/app", headers={"Cookie": A.FULL_COOKIE+"="+device["token"]})
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert 'window.NPCoreAndroidUid=' + str(D._ADMIN_USER_ID) in response.text
    assert '<script src="/android/platform.js"></script>' in response.text
    assert '<script src="/telegram-web-app.js"></script>' not in response.text
    assert device["token"] not in response.text
    assert client.get("/android/platform.js").status_code == 200
    assert client.post("/api/android/revoke", headers=signed(), json={"device_id":device["device_id"]}).status_code == 200
    assert client.get("/android/app", headers={"Cookie": A.FULL_COOKIE+"="+device["token"]}).status_code == 401


def test_full_android_vault_owner_only(client, monkeypatch, tmp_path):
    import base64
    import sqlite3
    import android_app_api as A

    # No production vault data or real credentials are used.
    db = tmp_path / "synthetic_vault.db"
    monkeypatch.setattr(D, "VAULT_DB", str(db))
    with sqlite3.connect(db) as c:
        c.executescript("""
        CREATE TABLE meta (user_id INTEGER PRIMARY KEY, salt BLOB, check_blob BLOB,
            hint TEXT, dek_master BLOB, salt_recovery BLOB, dek_recovery BLOB, fmt INTEGER);
        CREATE TABLE items (id INTEGER PRIMARY KEY, user_id INTEGER, title TEXT,
            nonce BLOB, blob BLOB, created INTEGER, fav INTEGER DEFAULT 0);
        """)
        c.execute("INSERT INTO meta VALUES (?,?,?,?,?,?,?,?)",
                  (D._ADMIN_USER_ID,b"synthetic-salt",b"synthetic-check","",b"",b"",b"",1))
        c.execute("INSERT INTO items VALUES (?,?,?,?,?,?,?)",
                  (100,12345,"other synthetic account",b"0"*12,b"other",0,0))

    legacy, _ = enroll(client)
    code = client.post("/api/android/full/code", headers=signed(),
                       json={"confirm_full_access": True}).json()["code"]
    device = client.post("/api/android/full/pair", json={"code":code,"name":"Vault test"}).json()
    bearer = {"Authorization": "Bearer " + device["token"]}
    assert client.post("/api/android/full/web-session",headers=bearer).status_code == 200
    cookie = {"Cookie": A.FULL_COOKIE+"="+device["token"]}
    write = {**cookie,"Origin":A.FULL_ORIGIN,"Sec-Fetch-Site":"same-origin"}
    body = {"title":"synthetic entry","nonce":base64.b64encode(b"1"*12).decode(),
            "blob":base64.b64encode(b"synthetic ciphertext").decode()}

    for headers in ({}, signed(12345), legacy, bearer,
                    {"Cookie":A.FULL_COOKIE+"="+legacy["Authorization"][7:]},
                    {"Cookie":A.FULL_COOKIE+"="+"x"*43},
                    {"X-User-Id":str(D._ADMIN_USER_ID)}):
        for endpoint in ("/api/vault/meta","/api/vault/items"):
            assert client.get(endpoint,headers=headers).status_code in (401,403)
        assert client.post("/api/vault/item",headers=headers,json=body).status_code in (401,403)

    for headers in (signed(),cookie):
        meta=client.get("/api/vault/meta",headers=headers)
        assert meta.status_code==200 and meta.json()["ok"]
        assert client.get("/api/vault/items",headers=headers).json()==[]
    assert client.get("/api/vault/meta",headers=cookie).headers["cache-control"]=="no-store"

    for headers in (cookie,{**cookie,"Origin":"https://evil.invalid"},
                    {**write,"Sec-Fetch-Site":"cross-site"}):
        assert client.post("/api/vault/item",headers=headers,json=body).status_code==403

    created=client.post("/api/vault/item",headers=write,json=body)
    assert created.status_code==200 and created.json()["ok"]
    item_id=created.json()["id"]
    items=client.get("/api/vault/items",headers=cookie).json()
    assert len(items)==1 and items[0]["id"]==item_id and items[0]["blob"]==body["blob"]
    assert client.delete("/api/vault/item/100",headers=write).json()=={"ok":False}
    assert client.delete(f"/api/vault/item/{item_id}",headers=write).json()=={"ok":True}

    assert client.post("/api/android/revoke",headers=signed(),
                       json={"device_id":device["device_id"]}).json()["ok"]
    assert client.get("/api/vault/meta",headers=cookie).status_code==401
    assert client.post("/api/vault/item",headers=write,json=body).status_code==401
    with sqlite3.connect(db) as c:
        assert c.execute("SELECT id FROM items").fetchall()==[(100,)]


def test_telegram_chats_real_android_gate(client, monkeypatch, tmp_path):
    import android_app_api as A
    import android_telegram_api as API
    import android_telegram_access as access

    monkeypatch.setattr(access, "DEFAULT_DIR", tmp_path / "telegram-private")
    monkeypatch.setattr(D, "_USERS_ISOLATION_READY", True)
    monkeypatch.setenv("NPCORE_ANDROID_USERS_ENABLED", "1")
    calls = []
    async def rpc(uid, op, **args):
        calls.append((uid, op))
        assert uid == D._ADMIN_USER_ID
        if op == "identity":
            return {"owner": uid}
        if op == "catalog":
            return {"owner": uid, "dialogs": [{"peer_id": "11", "title": "Synthetic", "last_id": 8, "unread": 2, "last_out": False, "last_text": "Private text"}]}
        return {"messages": []}
    monkeypatch.setattr(API, "rpc", rpc)

    def enroll_full(uid):
        code = client.post("/api/android/full/code", headers=signed(uid),
                           json={"confirm_full_access": True}).json()["code"]
        device = client.post("/api/android/full/pair", json={"code":code,"name":"Telegram test"}).json()
        return device, {"Authorization": "Bearer " + device["token"]}, {
            "Cookie": A.FULL_COOKIE+"="+device["token"]}

    legacy, _ = enroll(client)
    device, bearer, cookie = enroll_full(D._ADMIN_USER_ID)
    other, other_bearer, other_cookie = enroll_full(12345)
    path = "/api/android/telegram/command"
    notify = "/api/android/telegram/notification-status"
    valid = {**cookie, "Origin": A.FULL_ORIGIN, "Sec-Fetch-Site":"same-origin"}
    for hdr in ({}, signed(), signed(12345), legacy, bearer, cookie,
                {**cookie, "Origin":"https://bad.invalid"},
                {**valid, "Sec-Fetch-Site":"cross-site"},
                {**other_cookie,"Origin":A.FULL_ORIGIN}):
        assert client.post(path, headers=hdr, json={"op":"catalog"}).status_code in (401,403)
    for hdr in ({}, signed(), cookie, legacy, other_bearer):
        assert client.post(notify, headers=hdr).status_code in (401,403)
    assert not calls
    assert "android/telegram/ui.js" in client.get("/android/app", headers=cookie).text
    assert "android/telegram/ui.js" not in client.get("/android/app", headers=other_cookie).text
    assert client.get("/api/android/telegram/ui.js", headers=cookie).status_code == 200
    assert client.get("/api/android/telegram/ui.js", headers=signed()).status_code == 403
    assert client.get("/api/android/telegram/ui.js", headers=other_cookie).status_code == 403
    def post(op, **kw):
        return client.post(path, headers=valid, json={"op":op, **kw})
    assert post("catalog").status_code == 200
    assert post("add",peer="12").status_code == 404
    assert post("add",peer="11").status_code == 200
    assert post("history",peer="12").status_code == 404
    assert post("history",peer="11").status_code == 200
    result = client.post(notify,headers=bearer)
    assert result.status_code == 200 and result.json() == {"chats":[{"peer_id":"11","last_id":8,"unread":2}]}
    assert result.headers["cache-control"] == "no-store"
    header = "X-NPCore-Notification-Preview"
    assert client.post(notify,headers={**bearer,header:"sender"}).json() == {"chats":[{"peer_id":"11","last_id":8,"unread":2,"title":"Synthetic"}]}
    assert client.post(notify,headers={**bearer,header:"full"}).json() == {"chats":[{"peer_id":"11","last_id":8,"unread":2,"title":"Synthetic","text":"Private text"}]}
    assert client.post(notify,headers={**bearer,header:"invalid"}).status_code == 422
    assert client.post(notify,headers={**other_bearer,header:"full"}).status_code == 403
    assert post("set_privacy",read_lock=False,hide_previews=False,notifications="none").status_code == 200
    assert client.post(notify,headers={**bearer,header:"full"}).json() == {"chats":[]}
    assert post("set_privacy",read_lock=False,hide_previews=False,notifications="hidden").status_code == 200
    assert post("notifications",peer="11",enabled=False).status_code == 200
    assert client.post(notify,headers=bearer).json() == {"chats":[]}
    assert post("remove",peer="11").status_code == 200
    assert post("send",peer="11",text="blocked").status_code == 404
    assert client.post("/api/android/revoke",headers=signed(),json={"device_id":device["device_id"]}).status_code == 200
    assert client.post(path,headers=valid,json={"op":"catalog"}).status_code == 401
    assert client.post(notify,headers=bearer).status_code == 401


def test_widget_summary_and_quick_script_scope(client, monkeypatch):
    import time
    import android_app_api as A
    legacy, _ = enroll(client)
    monkeypatch.setattr(D, "_USERS_ISOLATION_READY", True)
    monkeypatch.setenv("NPCORE_ANDROID_USERS_ENABLED", "1")
    now = int(time.time())
    async def tasks(request):
        assert D._cur_uid() == request.state.uid == D._ADMIN_USER_ID
        return [{"done":False,"text":"private"},{"done":True},{"done":False}]
    async def reminders(request):
        assert D._cur_uid() == request.state.uid == D._ADMIN_USER_ID
        return {"items":[{"status":"active","next_run_utc_ts":now-60,"text":"secret"},
                         {"status":"paused","next_run_utc_ts":now-60},
                         {"status":"active","next_run_utc_ts":now+172800}]}
    monkeypatch.setattr(D,"api_todos",tasks)
    monkeypatch.setattr(D,"api_reminders_list",reminders)
    def full(uid):
        code=client.post("/api/android/full/code",headers=signed(uid),json={"confirm_full_access":True}).json()["code"]
        return client.post("/api/android/full/pair",json={"code":code,"name":"widget test"}).json()
    owner=full(D._ADMIN_USER_ID)
    other=full(12345)
    bearer=lambda d: {"Authorization":"Bearer "+d["token"]}
    cookie=lambda d: {"Cookie":A.FULL_COOKIE+"="+d["token"]}
    path="/api/android/widget-summary"
    for headers in ({},signed(),legacy,cookie(owner),bearer(other)):
        assert client.get(path,headers=headers).status_code in (401,403)
    result=client.get(path,headers=bearer(owner))
    assert result.status_code==200
    assert result.headers["cache-control"]=="no-store"
    assert set(result.json())=={"tasks","reminders","updated"}
    assert result.json()["tasks"]==2 and result.json()["reminders"]==1
    assert "private" not in result.text and "secret" not in result.text
    script="/api/android/quick.js"
    assert client.get(script,headers=cookie(owner)).status_code==200
    assert client.get(script,headers=cookie(other)).status_code==403
    assert client.get(script,headers=signed()).status_code==403
    owner_page = client.get("/android/app",headers=cookie(owner))
    assert owner_page.status_code == 200 and script in owner_page.text
    assert "/api/android/assistant/" not in owner_page.text
    for removed_path in ("ui.js", "context", "ask", "reminder-lookup", "automation"):
        route = "/api/android/assistant/" + removed_path
        response = client.get(route, headers=cookie(owner)) if removed_path == "ui.js" else client.post(route, headers=cookie(owner), json={})
        assert response.status_code in (403, 404, 405)
    assert not any(getattr(route, "path", "").startswith("/api/android/assistant/") for route in D.app.routes)
    assert script not in client.get("/android/app",headers=cookie(other)).text
    assert client.post("/api/android/revoke",headers=signed(),json={"device_id":owner["device_id"]}).status_code==200
    assert client.get(path,headers=bearer(owner)).status_code==401


@pytest.mark.parametrize("hour,minute", [(0,0),(12,30),(23,59)])
def test_widget_counts_moscow_day_boundary(hour, minute):
    from datetime import datetime, timezone, timedelta
    from android_app_api import widget_counts
    zone = timezone(timedelta(hours=3))
    now = datetime(2027,1,15,hour,minute,tzinfo=zone)
    ts = int(now.timestamp())
    end = int(datetime(2027,1,16,tzinfo=zone).timestamp())
    records = [
        {"status":"active","next_run_utc_ts":ts-60},
        {"status":"active","next_run_utc_ts":end-1},
        {"status":"active","next_run_utc_ts":end},
        {"status":"active","next_run_utc_ts":end+1},
        {"status":"paused","next_run_utc_ts":ts},
        {"status":"completed","next_run_utc_ts":ts},
        {"status":"active","next_run_utc_ts":str(ts)},
        {"status":"active","next_run_utc_ts":True},
    ]
    assert widget_counts([{"done":False},{"done":True}],records,ts) == {
        "tasks":1,"reminders":2,"updated":ts}

def test_removed_android_assistant_does_not_leave_chat_actions_or_scheduler():
    root = Path(__file__).parent
    for name in ("android_assistant_ui.js", "npcore_assistant.py", "npcore_automation.py"):
        assert not (root / name).exists()
    source = (root / "android_telegram_ui.js").read_text(encoding="utf-8")
    assert "NPCoreAssistantOpenMessage" not in source
    assert "NPCoreAutomationMatch" not in source
    assert "Разобрать сообщение в NPCore AI" not in source
    assert "function createFromMessage(" in source
    assert "NPCoreNativeQuick" in source

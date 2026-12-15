"""Pilot for the complete existing user MiniApp UI, with synthetic accounts only."""
import json
import pytest
import android_app_api as A
import dashboard as D
from test_android_app_api import client, signed  # noqa: F401
from test_auth_signatures import keys  # noqa: F401


@pytest.fixture
def pilot(client, monkeypatch, tmp_path):
    monkeypatch.delenv("NPCORE_ANDROID_USERS_ENABLED", raising=False)
    monkeypatch.setenv("NPCORE_ANDROID_USER_PILOT", "12345,67890")
    monkeypatch.setattr(D, "_USERS_ISOLATION_READY", True)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (D._ADMIN_USER_ID, 12345, 67890, 45678))
    (tmp_path / "notes.json").write_text(json.dumps([
        {"id": 1, "user_id": D._ADMIN_USER_ID, "text": "owner-only"},
        {"id": 2, "user_id": 12345, "text": "user-one"},
        {"id": 3, "user_id": 67890, "text": "user-two"},
        {"id": 4, "text": "legacy-owner"}
    ]), encoding="utf-8")
    (tmp_path / "todos.json").write_text(json.dumps({
        str(D._ADMIN_USER_ID): {"list": [{"id": 1, "text": "owner-task"}]},
        "12345": {"list": [{"id": 2, "text": "one-task"}]},
        "67890": {"list": [{"id": 3, "text": "two-task"}]}
    }), encoding="utf-8")
    return client


def enroll_full(c, uid):
    response = c.post("/api/android/full/code", headers=signed(uid),
                      json={"confirm_full_access": True})
    assert response.status_code == 200
    code = response.json()["code"]
    body = {"code": code, "name": "Synthetic phone"}
    assert c.post("/api/android/pair", json=body).status_code == 401
    result = c.post("/api/android/full/pair", json=body)
    assert result.status_code == 200
    assert c.post("/api/android/full/pair", json=body).status_code == 401
    rec = result.json()
    bearer = {"Authorization": "Bearer " + rec["token"]}
    session = c.post("/api/android/full/web-session", headers=bearer)
    assert session.status_code == 200 and session.json()["uid"] == uid
    return rec, bearer, {"Cookie": A.FULL_COOKIE + "=" + rec["token"]}


def test_registered_default_allow_and_explicit_disable(pilot, monkeypatch):
    monkeypatch.delenv("NPCORE_ANDROID_USER_PILOT")
    assert pilot.get("/api/android/availability", headers=signed(12345)).json()["available"] is True
    assert pilot.get("/api/android/availability", headers=signed(45678)).json()["available"] is True
    monkeypatch.setenv("NPCORE_ANDROID_USERS_ENABLED", "0")
    assert pilot.get("/api/android/availability", headers=signed(12345)).json()["available"] is False
    assert pilot.post("/api/android/full/code", headers=signed(12345),
                      json={"confirm_full_access": True}).status_code == 403
    assert pilot.get("/api/android/availability", headers=signed()).json()["available"] is True


def test_pilot_registry_and_isolation_gate(pilot, monkeypatch):
    assert pilot.get("/api/android/availability", headers=signed(99999)).status_code == 403
    assert pilot.post("/api/android/full/code", headers=signed(99999),
                      json={"confirm_full_access": True}).status_code == 403
    monkeypatch.setattr(D, "_USERS_ISOLATION_READY", False)
    assert pilot.get("/api/android/availability", headers=signed(12345)).json()["available"] is False
    assert pilot.get("/api/android/availability", headers=signed()).json()["available"] is True


def test_user_full_account_and_private_data(pilot):
    one, bearer_one, cookie_one = enroll_full(pilot, 12345)
    two, bearer_two, cookie_two = enroll_full(pilot, 67890)
    owner, _, cookie_owner = enroll_full(pilot, D._ADMIN_USER_ID)
    for uid, cookie, note, task in (
        (12345, cookie_one, "user-one", "one-task"),
        (67890, cookie_two, "user-two", "two-task"),
    ):
        page = pilot.get("/android/app", headers=cookie)
        assert page.status_code == 200
        assert "window.NPCoreAndroidUid=" + str(uid) + ";" in page.text
        assert one["token"] not in page.text and two["token"] not in page.text
        assert [x["text"] for x in pilot.get("/api/notes", headers=cookie).json()] == [note]
        assert [x["text"] for x in pilot.get("/api/todos", headers=cookie).json()] == [task]
        for path in ("/api/system", "/api/users", "/api/monitor", "/api/vault/meta",
                     "/api/storage", "/api/words", "/api/dev/test", "/api/metrics",
                     "/api/aiops", "/api/doctor", "/restart/dashboard"):
            assert pilot.get(path, headers=cookie).status_code == 403, path
    assert {x["text"] for x in pilot.get("/api/notes", headers=cookie_owner).json()} == {"owner-only", "legacy-owner"}
    assert pilot.get("/api/android/notes", headers=bearer_one).status_code == 403
    assert pilot.post("/api/android/code", headers=signed(12345)).status_code == 403
    assert pilot.get("/api/notes", headers=bearer_two).status_code == 403
    devices = pilot.get("/api/android/devices", headers=cookie_one).json()["devices"]
    assert [d["id"] for d in devices] == [one["device_id"]]
    write = {**cookie_one, "Origin": A.FULL_ORIGIN, "Sec-Fetch-Site": "same-origin"}
    assert pilot.post("/api/android/revoke", headers=write,
                      json={"device_id": two["device_id"]}).json()["ok"] is False
    assert pilot.post("/api/android/revoke", headers=write,
                      json={"device_id": owner["device_id"]}).json()["ok"] is False
    assert pilot.get("/android/app", headers=cookie_two).status_code == 200
    assert pilot.post("/api/android/full/code", headers=write,
                      json={"confirm_full_access": True}).status_code == 403
    assert pilot.post("/api/android/revoke", headers={**cookie_one, "Origin": "https://evil.invalid"},
                      json={"device_id": one["device_id"]}).status_code == 403
    assert pilot.post("/api/android/revoke", headers=write,
                      json={"device_id": one["device_id"]}).json()["ok"] is True
    assert pilot.get("/android/app", headers=cookie_one).status_code == 401
    assert pilot.get("/android/app", headers=cookie_two).status_code == 200


def test_pilot_removal_revokes_access(pilot, monkeypatch):
    _, bearer, cookie = enroll_full(pilot, 12345)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (D._ADMIN_USER_ID, 67890))
    assert pilot.get("/android/app", headers=cookie).status_code == 401
    assert pilot.post("/api/android/full/web-session", headers=bearer).status_code == 401


def test_public_user_apk_is_separate(pilot, monkeypatch, tmp_path):
    owner = tmp_path / "owner.apk"
    user = tmp_path / "user.apk"
    monkeypatch.setattr(A, "APK_PATH", owner)
    monkeypatch.setattr(A, "USER_APK_PATH", user)
    owner.write_bytes(b"synthetic owner APK")
    assert pilot.get("/api/android/user.apk").status_code == 503
    user.write_bytes(b"synthetic user APK")
    result = pilot.get("/api/android/user.apk")
    assert result.status_code == 200 and result.content == b"synthetic user APK"
    assert "NPCore_User_1.0.10.apk" in result.headers["content-disposition"]
    assert pilot.head("/api/android/user.apk").status_code == 200
    assert pilot.get("/api/android/npcore.apk").content == b"synthetic owner APK"
    assert pilot.post("/api/android/user.apk").status_code == 403
    assert pilot.get("/api/android/user.apk/extra").status_code == 403


def test_user_edition_cannot_redeem_owner_code_or_session(pilot):
    code = pilot.post("/api/android/full/code", headers=signed(),
                      json={"confirm_full_access": True}).json()["code"]
    body = {"code": code, "name": "Synthetic phone"}
    assert pilot.post("/api/android/full/user-pair", json=body).status_code == 401
    owner = pilot.post("/api/android/full/pair", json=body)
    assert owner.status_code == 200
    owner_auth = {"Authorization": "Bearer " + owner.json()["token"]}
    assert pilot.post("/api/android/full/user-web-session", headers=owner_auth).status_code == 401
    assert pilot.post("/api/android/full/web-session", headers=owner_auth).status_code == 200
    user_code = pilot.post("/api/android/full/code", headers=signed(12345),
                           json={"confirm_full_access": True}).json()["code"]
    body["code"] = user_code
    user = pilot.post("/api/android/full/user-pair", json=body)
    assert user.status_code == 200
    assert pilot.post("/api/android/full/user-pair", json=body).status_code == 401
    user_auth = {"Authorization": "Bearer " + user.json()["token"]}
    assert pilot.post("/api/android/full/user-web-session", headers=user_auth).json()["uid"] == 12345
    cookie = {"Cookie": A.FULL_COOKIE + "=" + user.json()["token"]}
    assert pilot.get("/api/users", headers=cookie).status_code == 403


def test_registered_rollout_requires_isolation_and_registry(pilot, monkeypatch):
    monkeypatch.setenv("NPCORE_ANDROID_USERS_ENABLED", "1")
    assert pilot.get("/api/android/availability", headers=signed(45678)).json()["available"] is True
    assert pilot.get("/api/android/availability", headers=signed(99999)).status_code == 403
    monkeypatch.setattr(D, "_USERS_ISOLATION_READY", False)
    assert pilot.get("/api/android/availability", headers=signed(45678)).json()["available"] is False


def test_user_cannot_access_owner_android_extensions(pilot):
    _, bearer, cookie = enroll_full(pilot, 12345)
    page = pilot.get("/android/app", headers=cookie)
    assert page.status_code == 200
    for script in ("telegram/ui.js", "quick.js"):
        assert "/api/android/" + script not in page.text
        assert pilot.get("/api/android/" + script, headers=cookie).status_code == 403
    assert "/api/android/user-quick.js" in page.text
    assert pilot.get("/api/android/user-quick.js", headers=cookie).status_code == 200
    assert pilot.get("/api/android/user-quick.js", headers=bearer).status_code in (401, 403)
    assert "/api/android/assistant/" not in page.text
    assert pilot.get("/api/android/assistant/ui.js", headers=cookie).status_code == 404
    for path in ("widget-summary", "offline-snapshot"):
        assert pilot.get("/api/android/" + path, headers=bearer).status_code == 403
    write = {**cookie, "Origin": A.FULL_ORIGIN, "Sec-Fetch-Site": "same-origin"}
    assert pilot.post("/api/android/telegram/command", headers=write, json={}).status_code == 403
    for path in ("context", "ask", "automation", "reminder-lookup"):
        assert pilot.post("/api/android/assistant/" + path, headers=write, json={}).status_code in (403, 404, 405)
    assert not any(getattr(route, "path", "").startswith("/api/android/assistant/") for route in D.app.routes)
    for path in ("telegram/notification-status", "telegram/notification-watch", "offline-create"):
        assert pilot.post("/api/android/" + path, headers=bearer, json={}).status_code == 403


def test_user_link_signed_approval_retry_and_revocation(pilot, monkeypatch):
    import hashlib
    import secrets
    from test_auth_signatures import telegram, NOW
    prefix = "/api/android/full/user-link/"
    proof = secrets.token_urlsafe(32)
    challenge = hashlib.sha256(proof.encode("ascii")).hexdigest()
    body = {"proof":proof,"name":"Synthetic phone"}
    def launch(uid=12345, param="npuser_"+challenge, date=NOW):
        return {"X-Telegram-Init-Data":telegram(user=json.dumps({"id":uid}),start_param=param,auth_date=str(date))}
    assert pilot.post(prefix+"redeem",json=body).json() == {"pending":True}
    assert pilot.post(prefix+"approve",json={"confirm":True}).status_code == 403
    assert pilot.post(prefix+"approve",headers=signed(12345),json={"confirm":True}).status_code == 403
    assert pilot.post(prefix+"approve",headers=launch(D._ADMIN_USER_ID),json={"confirm":True}).status_code == 403
    assert pilot.post(prefix+"approve",headers=launch(99999),json={"confirm":True}).status_code == 403
    assert pilot.post(prefix+"approve",headers=launch(date=NOW-301),json={"confirm":True}).status_code == 403
    assert pilot.post(prefix+"approve",headers=launch(),json={"confirm":1}).status_code == 422
    forged = launch()
    forged["X-Telegram-Init-Data"] = forged["X-Telegram-Init-Data"].replace(challenge,"0"*64)
    assert pilot.post(prefix+"approve",headers=forged,json={"confirm":True}).status_code == 403
    assert pilot.post(prefix+"redeem",json=body).json() == {"pending":True}
    approved = pilot.post(prefix+"approve",headers=launch(),json={"confirm":True})
    assert approved.status_code == 200 and approved.json() == {"ok":True}
    assert approved.headers["cache-control"] == "no-store"
    assert pilot.post(prefix+"approve",headers=launch(67890),json={"confirm":True}).status_code == 401
    assert pilot.post(prefix+"redeem",json={"proof":secrets.token_urlsafe(32),"name":"Wrong phone"}).json() == {"pending":True}
    assert pilot.post(prefix+"redeem",json={"proof":challenge,"name":"Wrong phone"}).status_code == 401
    first = pilot.post(prefix+"redeem",json=body)
    assert first.status_code == 200 and first.headers["cache-control"] == "no-store"
    value = first.json()
    retry = pilot.post(prefix+"redeem",json=body).json()
    assert retry["token"] == value["token"] and retry["device_id"] == value["device_id"]
    assert len(pilot.get("/api/android/devices",headers=signed(12345)).json()["devices"]) == 1
    bearer = {"Authorization":"Bearer "+value["token"]}
    assert pilot.post("/api/android/full/user-web-session",headers=bearer).json()["uid"] == 12345
    cookie = {"Cookie": A.FULL_COOKIE+"="+value["token"]}
    assert pilot.get("/api/system",headers=cookie).status_code == 403
    assert [x["text"] for x in pilot.get("/api/notes",headers=cookie).json()] == ["user-one"]
    assert pilot.post(prefix+"approve",headers={**cookie,"Origin":A.FULL_ORIGIN},json={"confirm":True}).status_code == 403
    assert pilot.post("/api/android/revoke",headers=signed(12345),json={"device_id":value["device_id"]}).json()["ok"]
    assert pilot.post(prefix+"redeem",json=body).status_code == 401
    assert pilot.post("/api/android/full/user-web-session",headers=bearer).status_code == 401


def test_user_link_removal_during_approval(pilot, monkeypatch):
    import hashlib
    import secrets
    from test_auth_signatures import telegram
    proof = secrets.token_urlsafe(32)
    launch = "npuser_"+hashlib.sha256(proof.encode("ascii")).hexdigest()
    headers = {"X-Telegram-Init-Data":telegram(user=json.dumps({"id":12345}),start_param=launch)}
    prefix = "/api/android/full/user-link/"
    assert pilot.post(prefix+"approve",headers=headers,json={"confirm":True}).status_code == 200
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (D._ADMIN_USER_ID, 67890))
    assert pilot.post(prefix+"redeem",json={"proof":proof,"name":"Phone"}).status_code == 401

def test_new_registered_account_without_pilot_enrolls_via_telegram(pilot, monkeypatch):
    import hashlib
    import secrets
    from test_auth_signatures import telegram
    monkeypatch.delenv("NPCORE_ANDROID_USER_PILOT")
    proof = secrets.token_urlsafe(32)
    challenge = hashlib.sha256(proof.encode("ascii")).hexdigest()
    prefix = "/api/android/full/user-link/"
    body = {"proof": proof, "name": "New phone"}
    assert pilot.post(prefix+"redeem", json=body).json() == {"pending": True}
    headers = {"X-Telegram-Init-Data": telegram(user=json.dumps({"id":45678}), start_param="npuser_"+challenge)}
    assert pilot.post(prefix+"approve", headers=headers, json={"confirm": True}).status_code == 200
    result = pilot.post(prefix+"redeem", json=body)
    assert result.status_code == 200
    bearer = {"Authorization":"Bearer "+result.json()["token"]}
    assert pilot.post("/api/android/full/user-web-session", headers=bearer).json()["uid"] == 45678
    assert pilot.get("/api/android/notes", headers=bearer).status_code == 403
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (D._ADMIN_USER_ID, 12345, 67890))
    assert pilot.post("/api/android/full/user-web-session", headers=bearer).status_code == 401


def test_user_quick_script_remains_account_scoped(pilot, monkeypatch):
    record, bearer, cookie = enroll_full(pilot, 12345)
    _, _, owner_cookie = enroll_full(pilot, D._ADMIN_USER_ID)
    path = "/api/android/user-quick.js"
    assert pilot.get(path, headers=cookie).status_code == 200
    assert pilot.get(path, headers=owner_cookie).status_code == 403
    assert pilot.get(path, headers=bearer).status_code in (401,403)
    assert pilot.get(path, headers=signed(12345)).status_code in (401,403)
    assert pilot.get("/api/android/quick.js", headers=cookie).status_code == 403
    assert pilot.get("/api/vault/meta", headers=cookie).status_code == 403
    assert pilot.post("/api/android/revoke", headers=signed(12345), json={"device_id":record["device_id"]}).json()["ok"]
    assert pilot.get(path, headers=cookie).status_code in (401,403)


def test_widget_v2_counts_are_account_scoped_and_legacy_safe(pilot, monkeypatch, tmp_path):
    import time
    now = int(time.time())
    one, bearer_one, cookie_one = enroll_full(pilot,12345)
    two, bearer_two, _ = enroll_full(pilot,67890)
    owner, bearer_owner, _ = enroll_full(pilot,D._ADMIN_USER_ID)
    notes = [{"id":1,"user_id":D._ADMIN_USER_ID,"text":"owner only"},
             {"id":2,"user_id":12345,"text":"user one"},
             {"id":3,"user_id":12345,"text":"user one extra"},
             {"id":4,"user_id":12345,"collection":"memes","text":"not a note"},
             {"id":5,"user_id":67890,"text":"other user"},
             {"id":6,"text":"legacy owner"}]
    tasks = {str(D._ADMIN_USER_ID):{"list":[{"text":"owner"}]},
             "12345":{"list":[{"text":"one"},{"text":"done","done":True}]},
             "67890":{"list":[{"text":"other"},{"text":"other two"}]},
             "legacy":[{"text":"legacy owner"}]}
    note_path=tmp_path/"notes.json"
    task_path=tmp_path/"todos.json"
    note_path.write_text(json.dumps(notes))
    task_path.write_text(json.dumps(tasks))
    async def reminders(request):
        uid=request.state.uid
        assert D._cur_uid()==uid
        return {"items":[{"text":"private","status":"active","next_run_utc_ts":now-60}]
                         * (1 if uid==12345 else 3 if uid==67890 else 2)}
    monkeypatch.setattr(D,"api_reminders_list",reminders)
    user_path="/api/android/user-widget-summary"
    owner_path="/api/android/widget-summary-v2"
    for path,bearer,expected in [(user_path,bearer_one,(1,2,1)),(user_path,bearer_two,(2,1,3)),(owner_path,bearer_owner,(2,2,2))]:
        response=pilot.get(path,headers=bearer)
        assert response.status_code==200, response.text
        assert response.headers["cache-control"]=="no-store"
        row=response.json()
        assert set(row)=={"tasks","notes","active_reminders","reminders","updated"}
        assert (row["tasks"],row["notes"],row["active_reminders"])==expected
        assert all(type(v) is int for v in row.values())
    for path,bearer in [(user_path,bearer_owner),(owner_path,bearer_one),(user_path,cookie_one),(user_path,signed(12345)),(user_path,{})]:
        assert pilot.get(path,headers=bearer).status_code in (401,403)
    assert json.loads(note_path.read_text())==notes
    assert json.loads(task_path.read_text())==tasks
    for malformed in (b'[{"text":"legacy secret"}]', b'{"incomplete":'):
        task_path.write_bytes(malformed)
        for path, bearer in ((user_path,bearer_one),(owner_path,bearer_owner)):
            failed = pilot.get(path,headers=bearer)
            assert failed.status_code==503
            assert failed.headers["cache-control"]=="no-store"
            assert failed.json()=={"detail":"Счётчики недоступны"}
            assert "legacy secret" not in failed.text
        assert task_path.read_bytes()==malformed
    task_path.write_text(json.dumps(tasks))
    original_notes = note_path.read_bytes()
    note_path.write_bytes(b'{"invalid":"private note"}')
    for path,bearer in ((user_path,bearer_one),(owner_path,bearer_owner)):
        failed = pilot.get(path,headers=bearer)
        assert failed.status_code==503
        assert failed.headers["cache-control"]=="no-store"
        assert failed.json()=={"detail":"Счётчики недоступны"}
    assert note_path.read_bytes()==b'{"invalid":"private note"}'
    note_path.write_bytes(original_notes)
    assert pilot.get(user_path,headers=bearer_one).json()["tasks"]==1
    assert pilot.get(owner_path,headers=bearer_owner).json()["tasks"]==2
    assert pilot.post("/api/android/revoke",headers=signed(12345),json={"device_id":one["device_id"]}).json()["ok"]
    assert pilot.get(user_path,headers=bearer_one).status_code in (401,403)


def test_widget_unread_only_selected_chats_and_rechecks_selection(pilot, monkeypatch, tmp_path):
    import hashlib
    import android_telegram_api as owner_gateway
    import android_telegram_access as access
    import user_telegram_gateway as user_gateway
    uid=D._ADMIN_USER_ID
    one,bearer_one,_=enroll_full(pilot,12345)
    _,bearer_owner,_=enroll_full(pilot,uid)
    directory=tmp_path/"widget_selection"
    monkeypatch.setattr(access,"DEFAULT_DIR",directory)
    store=access.Selection(uid,uid,directory)
    for p in ("11","12","13","14"):
        store.add(p,{"11","12","13","14"})
    def dialogs(owner):
        return {"owner":owner,"dialogs":[
            {"peer_id":"11","unread":3,"title":"selected private"},
            {"peer_id":"12","unread":0,"unread_mark":True},
            {"peer_id":"13","unread":9},
            {"peer_id":"14","unread":0},
            {"peer_id":"99","unread":100,"title":"unselected private"}]}
    calls=[]
    async def owner_rpc(owner,op,**kw):
        assert owner==uid
        calls.append(("owner",op))
        if op=="identity":return {"owner":uid}
        assert op=="catalog"
        store.remove("13")
        return dialogs(uid)
    lists=0
    async def user_rpc(owner,device,payload):
        nonlocal lists
        assert owner==12345
        assert device==hashlib.sha256(one["token"].encode("ascii")).hexdigest()
        op=payload["op"]
        calls.append(("user",op))
        if op=="list":
            lists+=1
            return {"selected":[{"peer_id":p} for p in (("11","12","13","14") if lists==1 else ("11","12","14"))]}
        assert op=="catalog"
        return dialogs(owner)
    monkeypatch.setattr(owner_gateway,"rpc",owner_rpc)
    monkeypatch.setattr(user_gateway,"rpc",user_rpc)
    monkeypatch.setenv("NPCORE_USER_TELEGRAM_ENABLED","1")
    for path,bearer in [("/api/android/widget-unread",bearer_owner),("/api/android/user-widget-unread",bearer_one)]:
        result=pilot.get(path,headers=bearer)
        assert result.status_code==200, result.text
        assert set(result.json())=={"unread_chats","updated"}
        assert result.json()["unread_chats"]==2
        assert result.headers["cache-control"]=="no-store"
    assert calls==[("owner","identity"),("owner","catalog"),("user","list"),("user","catalog"),("user","list")]
    assert pilot.get("/api/android/widget-unread",headers=bearer_one).status_code in (401,403)
    assert pilot.get("/api/android/user-widget-unread",headers=bearer_owner).status_code in (401,403)
    monkeypatch.delenv("NPCORE_USER_TELEGRAM_ENABLED")
    assert pilot.get("/api/android/user-widget-unread",headers=bearer_one).status_code==503

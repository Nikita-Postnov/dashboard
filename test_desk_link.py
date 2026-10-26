"""Desktop companion link: real SQLite, real dashboard gate and the shared «done» handler."""
import json
import sqlite3
import time

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import dashboard as D
import desk_link as K
from test_auth_signatures import keys, telegram  # noqa: F401

OWNER, OTHER = D._ADMIN_USER_ID, 333444
def ALLOW(uid):
    return uid in (OWNER, OTHER)


def reminders_db(path, rows):
    with sqlite3.connect(path) as c:
        c.execute("CREATE TABLE reminders (id INTEGER PRIMARY KEY, chat_id INTEGER, user_id INTEGER, thread_id INTEGER,"
                  " text TEXT, kind TEXT, interval_seconds INTEGER, weekday_time_hhmm TEXT,"
                  " next_run_utc_ts INTEGER, enabled INTEGER, created_at_utc_ts INTEGER, source TEXT,"
                  " escalate_count INTEGER DEFAULT 0)")
        c.executemany("INSERT INTO reminders(id,chat_id,user_id,text,kind,interval_seconds,next_run_utc_ts,enabled,"
                      "created_at_utc_ts,source) VALUES(?,?,?,?,?,?,?,?,0,'tg')", rows)
    return path


@pytest.fixture
def store(tmp_path):
    return K.Store(tmp_path / "desk_link.db")


def device(store, uid=OWNER, now=1000.0, name="NP-LAPTOP"):
    code = K.issue(store, uid, now)["code"]
    return K.pair(store, code, name, ALLOW, now)["token"]


def test_pairing_is_single_use_hashed_and_expires(store):
    first = K.issue(store, OWNER, 1000)["code"]
    second = K.issue(store, OWNER, 1001)["code"]
    with pytest.raises(HTTPException):
        K.pair(store, first, "x", ALLOW, 1002)                 # a newer code replaces the old one
    token = K.pair(store, second, "Домашний\nноутбук\x00", ALLOW, 1002)["token"]
    with pytest.raises(HTTPException):
        K.pair(store, second, "x", ALLOW, 1003)                # single use
    late = K.issue(store, OWNER, 2000)["code"]
    with pytest.raises(HTTPException):
        K.pair(store, late, "x", ALLOW, 2000 + K.PAIR_TTL)     # expired
    with store.transaction() as c:
        raw = json.dumps([dict(r) for r in c.execute("SELECT * FROM desk_devices")] +
                         [dict(r) for r in c.execute("SELECT * FROM desk_codes")], ensure_ascii=False)
    assert token not in raw and second not in raw and K.digest(token) in raw
    assert K.devices(store, OWNER, 1003)["devices"][0]["name"] == "Домашний ноутбук"


@pytest.mark.parametrize("bad", [None, "", "x" * 24 + "!", "short", 42])
def test_malformed_codes_and_tokens_are_rejected(store, bad):
    with pytest.raises(HTTPException) as e:
        K.pair(store, bad, "x", ALLOW)
    assert e.value.status_code == 403
    with pytest.raises(HTTPException) as e:
        K.token_uid(store, bad, ALLOW)
    assert e.value.status_code == 401


def test_devices_are_limited_and_revocable(store):
    tokens = [device(store, now=1000 + i, name=f"PC{i}") for i in range(K.MAX_DEVICES + 1)]
    names = [d["name"] for d in K.devices(store, OWNER, 2000)["devices"]]
    assert len(names) == K.MAX_DEVICES and "PC0" not in names        # least recently used made room
    with pytest.raises(HTTPException):
        K.token_uid(store, tokens[0], ALLOW, 2000)
    assert K.token_uid(store, tokens[-1], ALLOW, 2000) == OWNER
    victim = K.devices(store, OWNER, 2000)["devices"][0]["id"]
    K.revoke(store, OTHER, victim)                                    # someone else's id: no effect
    assert len(K.devices(store, OWNER, 2000)["devices"]) == K.MAX_DEVICES
    K.revoke(store, OWNER, victim)
    assert len(K.devices(store, OWNER, 2000)["devices"]) == K.MAX_DEVICES - 1
    K.disconnect(store, tokens[-1], ALLOW, 2001)
    with pytest.raises(HTTPException):
        K.token_uid(store, tokens[-1], ALLOW, 2002)
    K.revoke(store, OWNER)
    assert K.devices(store, OWNER, 2003)["devices"] == []


def test_token_stops_when_account_loses_access_or_expires(store):
    token = device(store)
    with pytest.raises(HTTPException):
        K.token_uid(store, token, lambda uid: False, 1001)
    with pytest.raises(HTTPException):
        K.token_uid(store, token, ALLOW, 1000 + K.TOKEN_TTL)
    assert K.token_uid(store, token, ALLOW, 1001) == OWNER


def test_upcoming_reads_only_own_active_timed_reminders(tmp_path):
    now = 1_800_000_000
    db = reminders_db(tmp_path / "r.db", [
        (1, 1, OWNER, "через час", "once", None, now + 3600, 1),
        (2, 1, OWNER, "чужое не трогать", "once", None, now + 60, 0),
        (3, 1, OTHER, "напоминание другого", "once", None, now + 60, 1),
        (4, 1, OWNER, "гео", "geo", None, now + 60, 1),
        (5, 1, OWNER, "через двое суток", "once", None, now + 2 * 86400, 1),
        (6, 1, OWNER, "на паузе", "daily", None, now + 60, 2),
        (7, 1, OWNER, "x" * 900, "every", 600, now - 600, 1),
        (8, 1, OWNER, "давно прошло", "once", None, now - 2 * 3600, 1),
    ])
    items = K.upcoming(db, OWNER, now)
    assert [i["id"] for i in items] == [7, 1]
    assert len(items[0]["text"]) == K.TEXT_LEN and items[1] == {"id": 1, "text": "через час", "kind": "once",
                                                                 "ts": now + 3600}


@pytest.fixture
def app(monkeypatch, tmp_path):
    users = tmp_path / "users.json"
    users.write_text(json.dumps({str(OWNER): {"role": "owner"}}))
    monkeypatch.setattr(D, "_USERS_JSON_PATH", str(users))
    monkeypatch.setattr(D, "_NOTES_PATH", str(tmp_path / "notes.json"))
    now = int(time.time())
    db = reminders_db(tmp_path / "reminders.db", [
        (1, 1, OWNER, "Позвонить маме", "once", None, now + 1800, 1),
        (2, 1, OWNER, "Размяться", "every", 3600, now + 600, 1),
        (3, 1, OTHER, "Чужое", "once", None, now + 300, 1),
    ])
    monkeypatch.setattr(D, "DB_PATH", str(db))
    cleaned = []
    monkeypatch.setattr(D, "_tg_cleanup_rem_msgs", lambda rid: cleaned.append(rid) or 0)
    signed = {"X-Telegram-Init-Data": telegram(user=json.dumps({"id": OWNER}))}
    return TestClient(D.app), signed, db, cleaned


def pair_over_http(client, signed):
    code = client.post("/api/desk/code", headers=signed, json={}).json()["code"]
    r = client.post("/api/desk/pair", json={"code": code, "name": "NP-LAPTOP"})
    assert r.status_code == 200 and r.headers["Cache-Control"] == "no-store"
    return {"Authorization": "Bearer " + r.json()["token"]}


def test_http_flow_pairs_reads_and_marks_done_through_shared_handler(app):
    client, signed, db, cleaned = app
    bearer = pair_over_http(client, signed)
    d = client.get("/api/desk/reminders", headers=bearer).json()
    assert d["ok"] and abs(d["now"] - time.time()) < 5
    assert [(i["id"], i["text"]) for i in d["items"]] == [(2, "Размяться"), (1, "Позвонить маме")]
    devices = client.get("/api/desk/status", headers=signed).json()["devices"]
    assert [x["name"] for x in devices] == ["NP-LAPTOP"] and devices[0]["last_seen"] > 0

    assert client.post("/api/desk/reminders/1/done", headers=bearer).json()["ok"]
    assert client.post("/api/desk/reminders/3/done", headers=bearer).json() == {"ok": False, "error": "not found"}
    before = int(time.time())
    assert client.post("/api/desk/reminders/2/done", headers=bearer).json()["ok"]
    with sqlite3.connect(db) as c:
        rows = {r[0]: r[1:] for r in c.execute("SELECT id, enabled, next_run_utc_ts FROM reminders")}
    assert rows[1][0] == 0 and rows[3][0] == 1                         # once → off; another user's untouched
    assert rows[2][0] == 1 and rows[2][1] >= before + 3600              # recurring → moved on
    assert cleaned == [1, 2]
    left = client.get("/api/desk/reminders", headers=bearer).json()["items"]
    assert [(i["id"], i["ts"]) for i in left] == [(2, rows[2][1])]      # the done once-reminder is gone


def test_native_routes_need_the_desk_token_and_signed_routes_need_launch_data(app):
    client, signed, _db, _cleaned = app
    assert client.get("/api/desk/reminders").status_code == 401
    assert client.get("/api/desk/reminders", headers=signed).status_code == 401     # launch data is no token
    assert client.post("/api/desk/reminders/1/done", headers=signed).status_code == 401
    bearer = pair_over_http(client, signed)
    for method, path in [("GET", "/api/desk/status"), ("POST", "/api/desk/code"), ("POST", "/api/desk/revoke"),
                         ("GET", "/api/reminders"), ("POST", "/api/reminders/1/done"),
                         ("POST", "/api/desk/reminders/1/skip"), ("POST", "/api/desk/reminders/x/done")]:
        assert client.request(method, path, headers=bearer, json={}).status_code == 403, path
    assert client.post("/api/desk/revoke", headers=signed, json={}).json()["ok"]
    assert client.get("/api/desk/reminders", headers=bearer).status_code == 401


def test_native_route_matcher_is_exact():
    assert K.native_route("GET", "/api/desk/reminders") and K.native_route("POST", "/api/desk/reminders/12/done")
    for method, path in [("POST", "/api/desk/reminders"), ("GET", "/api/desk/reminders/12/done"),
                         ("POST", "/api/desk/reminders/0/done"), ("POST", "/api/desk/reminders/1/done/x"),
                         ("GET", "/api/desk/status"), ("POST", "/api/desk/code"), ("GET", "/api/desk/pair")]:
        assert not K.native_route(method, path), (method, path)

"""Desktop companion link: real SQLite, real dashboard gate and the shared «done» handler."""
import json
import sqlite3
import time
from pathlib import Path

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
                  " escalate_count INTEGER DEFAULT 0, precompleted_due_ts INTEGER)")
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



def test_upcoming_replays_latest_unacknowledged_delivery_after_bot_reschedules(tmp_path):
    now = 1_800_000_000
    db = reminders_db(tmp_path / "delivered.db", [
        (1, 100, OWNER, "ТЕСТ", "once", None, now + 600, 1),
        (2, 200, OTHER, "Чужое", "once", None, now + 600, 1),
        (3, 100, OWNER, "Уже сделано в Telegram", "once", None, now + 600, 1),
        (4, 100, OWNER, "Уже сделано в MiniApp", "once", None, now + 600, 1),
        (5, 100, OWNER, "Отключено", "once", None, now - 600, 0),
        (6, 100, OWNER, "Древнее сообщение", "once", None, now + 600, 1),
        (7, 100, OWNER, "Отправлено и автоматически выключено", "once", None, now - 50, 0),
    ])
    with sqlite3.connect(db) as c:
        c.execute("CREATE TABLE reminder_delivery_attempts "
                  "(reminder_id INTEGER, scheduled_ts INTEGER, state TEXT, "
                  "completed_ts INTEGER, telegram_message_id INTEGER)")
        c.execute("CREATE TABLE rem_msgs "
                  "(rem_id INTEGER, chat_id INTEGER, msg_id INTEGER, ts INTEGER)")
        c.execute("CREATE TABLE fired_action_claims "
                  "(rem_id INTEGER, chat_id INTEGER, msg_id INTEGER)")
        sends = [
            (1, now - 700, now - 660, 101),
            (1, now - 30, now - 20, 102),  # latest escalation: only this one
            (2, now - 60, now - 55, 201),
            (3, now - 60, now - 55, 301),
            (4, now - 60, now - 55, 401),
            (5, now - 60, now - 55, 501),
            (6, now - 7200, now - 7100, 601),
            (7, now - 50, now - 40, 701),
        ]
        for rid, scheduled, sent, mid in sends:
            c.execute("INSERT INTO reminder_delivery_attempts VALUES(?,?,?,?,?)",
                      (rid, scheduled, "sent", sent, mid))
            if rid != 4:  # MiniApp completion removes Telegram tracking
                c.execute("INSERT INTO rem_msgs VALUES(?,?,?,?)",
                          (rid, 200 if rid == 2 else 100, mid, sent))
        c.execute("INSERT INTO fired_action_claims VALUES(3,100,301)")

    own = K.upcoming(db, OWNER, now)
    due = [item for item in own if item["ts"] <= now]
    assert due == [
        {"id": 7, "text": "Отправлено и автоматически выключено", "kind": "once", "ts": now - 50},
        {"id": 1, "text": "ТЕСТ", "kind": "once", "ts": now - 30},
    ]
    assert [(item["id"], item["ts"]) for item in own if item["id"] == 1] == [
        (1, now - 30), (1, now + 600),
    ]
    assert all(item["id"] != 2 for item in own)
    assert all(item["id"] != 5 for item in own)



def test_acknowledge_auto_disabled_once_is_authorized_and_idempotent(tmp_path):
    now = 1_800_000_000
    db = reminders_db(tmp_path / "done.db", [
        (1, 100, OWNER, "ТЕСТ", "once", None, now - 30, 0),
        (2, 200, OTHER, "Чужое", "once", None, now - 30, 0),
        (3, 100, OWNER, "Отключено вручную", "once", None, now + 600, 0),
    ])
    with sqlite3.connect(db) as c:
        c.execute("CREATE TABLE reminder_delivery_attempts "
                  "(reminder_id INTEGER, scheduled_ts INTEGER, state TEXT, "
                  "completed_ts INTEGER, telegram_message_id INTEGER)")
        c.execute("CREATE TABLE rem_msgs "
                  "(rem_id INTEGER, chat_id INTEGER, msg_id INTEGER, ts INTEGER)")
        c.execute("CREATE TABLE fired_action_claims "
                  "(rem_id INTEGER, chat_id INTEGER, msg_id INTEGER, active INTEGER DEFAULT 1, "
                  "PRIMARY KEY(chat_id,msg_id))")
        for rid, chat, ts in [(1, 100, now - 30), (2, 200, now - 30),
                              (3, 100, now - 30)]:
            c.execute("INSERT INTO reminder_delivery_attempts VALUES(?,?,?,?,?)",
                      (rid, ts, "sent", now - 20, rid * 100))
            c.execute("INSERT INTO rem_msgs VALUES(?,?,?,?)",
                      (rid, chat, rid * 100, now - 20))
    assert not K.ack_delivered_once(db, OTHER, 1, now)
    assert not K.ack_delivered_once(db, OWNER, 2, now)
    assert not K.ack_delivered_once(db, OWNER, 3, now)
    assert K.ack_delivered_once(db, OWNER, 1, now)
    assert not K.ack_delivered_once(db, OWNER, 1, now)
    with sqlite3.connect(db) as c:
        assert c.execute("SELECT rem_id, chat_id, msg_id FROM fired_action_claims").fetchall() == [
            (1, 100, 100)]


def test_acknowledge_old_database_without_journal_is_safe(tmp_path):
    now = 1_800_000_000
    db = reminders_db(tmp_path / "legacy.db", [
        (1, 100, OWNER, "Разовое", "once", None, now - 30, 0),
    ])
    assert not K.ack_delivered_once(db, OWNER, 1, now)


def test_upcoming_never_replays_unsent_or_untracked_attempts(tmp_path):
    now = 1_800_000_000
    db = reminders_db(tmp_path / "uncertain.db", [
        (1, 100, OWNER, "Без подтверждения отправки", "once", None, now + 600, 1),
    ])
    with sqlite3.connect(db) as c:
        c.execute("CREATE TABLE reminder_delivery_attempts "
                  "(reminder_id INTEGER, scheduled_ts INTEGER, state TEXT, "
                  "completed_ts INTEGER, telegram_message_id INTEGER)")
        c.execute("CREATE TABLE rem_msgs "
                  "(rem_id INTEGER, chat_id INTEGER, msg_id INTEGER, ts INTEGER)")
        c.execute("CREATE TABLE fired_action_claims "
                  "(rem_id INTEGER, chat_id INTEGER, msg_id INTEGER)")
        c.execute("INSERT INTO reminder_delivery_attempts VALUES(?,?,?,?,?)",
                  (1, now - 10, "uncertain", now - 9, 100))
        c.execute("INSERT INTO rem_msgs VALUES(1,100,100,?)", (now - 9,))
    assert K.upcoming(db, OWNER, now) == [
        {"id": 1, "text": "Без подтверждения отправки",
         "kind": "once", "ts": now + 600}
    ]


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


def test_desk_translation_uses_paired_token_and_existing_ai_translator(app, monkeypatch):
    client, signed, _db, _cleaned = app
    calls = []
    monkeypatch.setattr(D, "_translator_call", lambda data: calls.append(data) or {
        "ok": True, "text": "Hello", "source": "Russian", "target": "English",
        "detected_language": "Russian"})
    path = "/api/desk/translate"
    body = {"text": "Привет", "source": "auto", "target": "en"}
    assert client.post(path, json=body).status_code == 401
    assert client.post(path, headers=signed, json=body).status_code == 401
    bearer = pair_over_http(client, signed)
    response = client.post(path, headers=bearer, json=body)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json()["text"] == "Hello"
    assert calls == [{"text": "Привет", "source": "auto", "target": "English"}]
    assert K.native_route("POST", path)
    assert not K.native_route("GET", path)
    assert not K.native_route("POST", path + "/extra")
    assert client.post(path, headers={"Authorization": "Bearer invalid"}, json=body).status_code == 401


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


def test_windows_intelligence_route_uses_desktop_token_not_telegram_launch(app):
    client, signed, _db, _cleaned = app
    path = "/api/desk/windows/interpret"
    request = {"text": "", "history": []}
    unauthenticated = client.post(path, json=request)
    assert unauthenticated.status_code == 401
    assert unauthenticated.headers.get("X-NPCore-Auth") != "reopen"
    assert client.post(path, headers=signed, json=request).status_code == 401
    bearer = pair_over_http(client, signed)
    assert client.post(path, headers=bearer, json=request).status_code == 422
    assert client.get(path, headers=bearer).status_code == 403


def test_native_route_matcher_is_exact():
    assert K.native_route("GET", "/api/desk/reminders") and K.native_route("POST", "/api/desk/reminders/12/done")
    assert K.native_route("POST", "/api/desk/windows/interpret")
    for method, path in [("POST", "/api/desk/reminders"), ("GET", "/api/desk/reminders/12/done"),
                         ("POST", "/api/desk/reminders/0/done"), ("POST", "/api/desk/reminders/1/done/x"),
                         ("GET", "/api/desk/status"), ("POST", "/api/desk/code"), ("GET", "/api/desk/pair")]:
        assert not K.native_route(method, path), (method, path)


def test_desk_items_keep_notes_and_reminders_and_fold_the_rest_into_notes():
    parsed = {"ok": True, "ai": True, "items": [
        {"type": "reminder", "text": "Позвонить", "when": "2030-01-01T10:00", "at_ts": 1893481200},
        {"type": "reminder", "text": "Без времени", "when": None, "at_ts": None},
        {"type": "note", "text": "  идея   для   поста "},
        {"type": "expense", "text": "кофе", "amount": 250.0},
        {"type": "shop", "text": "молоко"},
        {"type": "weird", "text": "x"}, {"type": "note", "text": ""}, "junk"]}
    out = K.desk_items(parsed, "исходный")
    assert out["ok"] and out["ai"] and "Mini App" in out["hint"]
    assert out["items"] == [
        {"type": "reminder", "text": "Позвонить", "when": "2030-01-01T10:00", "at_ts": 1893481200},
        {"type": "reminder", "text": "Без времени", "when": None, "at_ts": None},
        {"type": "note", "text": "идея для поста"},
        {"type": "note", "text": "Расход: кофе — 250 ₽"},
        {"type": "note", "text": "Купить: молоко"}]
    # direct MiniApp commands (shared lists, append to note) stay a plain note on the desktop
    direct = K.desk_items({"ok": True, "direct": True, "items": [{"type": "shared", "text": "хлеб"}]}, "Маше: хлеб")
    assert direct["items"] == [{"type": "note", "text": "Маше: хлеб"}] and "Mini App" in direct["hint"]
    recurring = K.desk_items({"ok": True, "direct": True, "items": [{"type": "reminder", "text": "План", "recurrence": {"kind":"monthly"}}]}, "Каждый месяц напомни про план")
    assert recurring["items"] == [{"type":"note","text":"Каждый месяц напомни про план"}] and "Mini App" in recurring["hint"]
    note = K.desk_items({"ok":True,"direct":True,"items":[{"type":"note","text":"Идея"}]}, "Запиши заметку: Идея")
    assert note["items"] == [{"type":"note","text":"Идея"}]
    assert K.desk_items({"ok": True, "items": []}, "текст")["items"] == [{"type": "note", "text": "текст"}]
    assert K.desk_items({"ok": False, "error": "пусто"}, "") == {"ok": False, "error": "пусто"}


def test_quick_text_is_trimmed_and_bounded():
    assert K.quick_text("  купить\n хлеб ") == "купить хлеб"
    for bad in (None, 5, "", "   ", "я" * (K.QUICK_LEN + 1)):
        with pytest.raises(HTTPException) as e:
            K.quick_text(bad)
        assert e.value.status_code == 422


def test_rate_window_slides():
    rate = K._Rate((2, 60))
    rate.check(1, 0.0)
    rate.check(1, 1.0)
    rate.check(2, 1.0)                                  # another user has their own window
    with pytest.raises(HTTPException) as e:
        rate.check(1, 2.0)
    assert e.value.status_code == 429
    rate.check(1, 60.5)                                 # the first hit has left the window


def test_quick_parse_and_save_go_through_miniapp_handlers(app, monkeypatch):
    client, signed, db, _cleaned = app
    woke = []
    monkeypatch.setattr(D, "_wake_bot", lambda: woke.append(1))
    at = int(time.time()) + 7200
    # The signed-auth fixture freezes time.time but not datetime.now.
    # The parser now computes the actual relative schedule, never the model's.
    # Freeze both clocks consistently and intentionally supply a wrong AI time.
    real_datetime = D.datetime
    class FrozenDateTime(real_datetime):
        @classmethod
        def now(cls, tz=None):
            return cls.fromtimestamp(time.time(), tz)
    monkeypatch.setattr(D, "datetime", FrozenDateTime)
    when = time.strftime("%Y-%m-%d %H:%M", time.localtime(at + 86400))
    prompts = []
    def fake_llm(prompt, validator=None):
        prompts.append(prompt)
        raw = json.dumps({"items": [{"type": "reminder", "text": "Позвонить врачу", "when": when}]})
        assert validator is not None and validator(raw)
        return raw

    monkeypatch.setattr(D, "_quick_llm", fake_llm)
    monkeypatch.setattr(D, "_quick_user_tz", lambda uid: D.datetime.now().astimezone().tzinfo)
    bearer = pair_over_http(client, signed)

    r = client.post("/api/desk/quick/parse", headers=bearer, json={"text": "через 2 часа позвонить врачу"}).json()
    assert r["ok"] and r["ai"] and r["items"][0]["type"] == "reminder" and r["items"][0]["text"] == "Позвонить врачу"
    assert abs(r["items"][0]["at_ts"] - at) < 60 and "через 2 часа позвонить врачу" in prompts[0]

    direct = client.post("/api/desk/quick/parse", headers=bearer,
                         json={"text": "Напомни через 2 часа позвонить врачу"}).json()
    assert direct["ok"] and not direct["ai"] and direct["items"][0]["type"] == "reminder"
    assert abs(direct["items"][0]["at_ts"] - at) < 60 and len(prompts) == 1
    partial = client.post("/api/desk/quick/parse", headers=bearer,
                          json={"text": "Напомни завтра позвонить врачу"}).json()
    assert partial["items"][0]["type"] == "reminder" and partial["items"][0]["at_ts"] is None

    saved = client.post("/api/desk/quick/save", headers=bearer,
                        json={"type": "reminder", "text": "Позвонить врачу", "at_ts": at, "request_id": "abcd1234"})
    assert saved.json()["ok"] and saved.json()["type"] == "reminder" and woke == [1]
    again = client.post("/api/desk/quick/save", headers=bearer,
                        json={"type": "reminder", "text": "Позвонить врачу", "at_ts": at, "request_id": "abcd1234"})
    assert again.json() == saved.json() and woke == [1]                    # a retry is not a duplicate
    with sqlite3.connect(db) as c:
        row = c.execute("SELECT user_id, text, kind, next_run_utc_ts, enabled FROM reminders WHERE id=?",
                        (saved.json()["id"],)).fetchone()
        assert c.execute("SELECT COUNT(*) FROM reminders WHERE text='Позвонить врачу'").fetchone()[0] == 1
    assert row == (OWNER, "Позвонить врачу", "once", at, D.ENABLED_ACTIVE)
    assert any(i["text"] == "Позвонить врачу" for i in client.get("/api/desk/reminders", headers=bearer).json()["items"])

    note = client.post("/api/desk/quick/save", headers=bearer, json={"type": "note", "text": " идея  для поста "}).json()
    assert note["ok"] and note["type"] == "note"
    notes = json.loads(Path(D._NOTES_PATH).read_text(encoding="utf-8"))
    assert [(n["id"], n["text"], n["user_id"]) for n in notes] == [(note["id"], "идея для поста", OWNER)]


def test_quick_routes_reject_bad_input_and_foreign_credentials(app, monkeypatch):
    client, signed, _db, _cleaned = app
    monkeypatch.setattr(D, "_wake_bot", lambda: None)
    def offline_llm(prompt, validator=None):
        raise RuntimeError("offline")

    monkeypatch.setattr(D, "_quick_llm", offline_llm)
    for path in ("/api/desk/quick/parse", "/api/desk/quick/save"):
        assert client.post(path, json={"text": "x"}).status_code == 401
        assert client.post(path, headers=signed, json={"text": "x", "type": "note"}).status_code == 401
    bearer = pair_over_http(client, signed)
    # AI offline → one note with the text, like MiniApp
    r = client.post("/api/desk/quick/parse", headers=bearer, json={"text": "купить хлеб"}).json()
    assert r == {"ok": True, "ai": False, "items": [{"type": "note", "text": "купить хлеб"}]}
    past = int(time.time()) - 60
    for body in ({"type": "reminder", "text": "x", "at_ts": past}, {"type": "reminder", "text": "x", "at_ts": "soon"},
                 {"type": "reminder", "text": "x"}, {"type": "expense", "text": "x"}, {"type": "note", "text": "  "},
                 {"type": "note", "text": "я" * (K.QUICK_LEN + 1)}):
        assert client.post("/api/desk/quick/save", headers=bearer, json=body).status_code == 422, body
    assert client.post("/api/desk/quick/parse", headers=bearer, json={}).status_code == 422
    far = int(time.time()) + 400 * 86400
    r = client.post("/api/desk/quick/save", headers=bearer, json={"type": "reminder", "text": "x", "at_ts": far}).json()
    assert r["ok"] is False and r["error"]
    assert K.native_route("POST", "/api/desk/quick/parse") and K.native_route("POST", "/api/desk/quick/save")
    assert not K.native_route("GET", "/api/desk/quick/parse") and not K.native_route("POST", "/api/desk/quick")


def test_weather_view_keeps_only_what_the_desktop_dresses_by():
    full = {"temp": "-3", "feels": "-8", "desc": "Небольшой снег", "code": 71,
            "today": {"min": "-6", "max": "-1"}, "forecast": [{"date": "2026-10-27"}], "lat": 55.7}
    assert K.weather_view(full) == {"ok": True, "temp": -3.0, "feels": -8.0, "code": 71, "desc": "Небольшой снег",
                                    "min": -6.0, "max": -1.0}
    old_cache = {"temp": "12", "feels": "10", "desc": "Дождь"}           # cached before «code» existed
    assert K.weather_view(old_cache)["code"] is None and K.weather_view(old_cache)["temp"] == 12.0
    for bad in (None, {}, {"temp": "—"}, {"temp": "500"}, "rain"):
        assert K.weather_view(bad) == {"ok": False, "error": "Погода сейчас недоступна"}
    assert K.weather_view({"temp": "5", "code": 300})["code"] is None
    assert K.weather_view({"temp": "5", "code": True})["code"] is None


def test_weather_route_needs_the_desk_token_and_survives_an_outage(app, monkeypatch):
    client, signed, _db, _cleaned = app
    calls = []
    monkeypatch.setattr(D, "_fetch_weather", lambda city=None: calls.append(1) or {
        "temp": "18", "feels": "17", "desc": "Ливень", "code": 81, "today": {"min": "12", "max": "20"}})
    assert client.get("/api/desk/weather").status_code == 401
    assert client.get("/api/desk/weather", headers=signed).status_code == 401
    bearer = pair_over_http(client, signed)
    r = client.get("/api/desk/weather", headers=bearer)
    assert r.status_code == 200 and r.json() == {"ok": True, "temp": 18.0, "feels": 17.0, "code": 81,
                                                 "desc": "Ливень", "min": 12.0, "max": 20.0}
    assert calls == [1]
    monkeypatch.setattr(D, "_fetch_weather", lambda city=None: (_ for _ in ()).throw(RuntimeError("proxy down")))
    assert client.get("/api/desk/weather", headers=bearer).json() == {"ok": False, "error": "Погода сейчас недоступна"}
    assert K.native_route("GET", "/api/desk/weather") and not K.native_route("POST", "/api/desk/weather")


def test_computers_paired_by_the_earlier_server_build_keep_their_keys(tmp_path):
    import hashlib
    import secrets
    legacy = tmp_path / "nicholas_desktop.db"
    token = secrets.token_urlsafe(32)
    with sqlite3.connect(legacy) as c:          # схема desk_reminders.py (серверная сборка 26.10)
        c.execute("CREATE TABLE devices (uid INTEGER NOT NULL, digest TEXT NOT NULL UNIQUE, name TEXT NOT NULL,"
                  " created INTEGER NOT NULL)")
        c.executemany("INSERT INTO devices VALUES(?,?,?,?)", [
            (OWNER, hashlib.sha256(token.encode()).hexdigest(), "NP-LAPTOP", 1000),
            (OWNER, "not-a-hash", "мусор", 1000)])
    store = K.Store(tmp_path / "desk_link.db", legacy=legacy)
    assert K.token_uid(store, token, ALLOW, now=2000.0) == OWNER
    assert [d["name"] for d in K.devices(store, OWNER, now=2000.0)["devices"]] == ["NP-LAPTOP"]
    K.revoke(store, OWNER)
    again = K.Store(tmp_path / "desk_link.db", legacy=legacy)      # перезапуск сервера: отзыв не воскресает
    with pytest.raises(HTTPException) as e:
        K.token_uid(again, token, ALLOW, now=2001.0)
    assert e.value.status_code == 401
    missing = K.Store(tmp_path / "fresh.db", legacy=tmp_path / "absent.db")
    assert K.devices(missing, OWNER)["devices"] == []


def test_plain_notes_route_for_older_nicholas_builds(app, monkeypatch):
    client, signed, _db, _cleaned = app
    assert K.native_route("POST", "/api/desk/notes") and not K.native_route("GET", "/api/desk/notes")
    assert client.post("/api/desk/notes", json={"text": "x"}).status_code == 401
    assert client.post("/api/desk/notes", headers=signed, json={"text": "x"}).status_code == 401
    bearer = pair_over_http(client, signed)
    r = client.post("/api/desk/notes", headers=bearer, json={"text": "  заметка со старой сборки  "}).json()
    assert r["ok"] and r["id"]
    notes = json.loads(Path(D._NOTES_PATH).read_text(encoding="utf-8"))
    assert [(n["text"], n["user_id"]) for n in notes] == [("заметка со старой сборки", OWNER)]
    assert client.post("/api/desk/notes", headers=bearer, json={"text": "  "}).status_code == 422
    assert client.post("/api/desk/notes", headers=bearer, json={"text": "я" * 20001}).status_code == 413

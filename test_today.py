"""Интеграционные тесты /api/today: агрегация напоминаний/задач/ДР на сегодня."""
import json, os, tempfile, sys, asyncio, sqlite3
from datetime import datetime, timedelta
import pytest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D

_SCHEMA = """CREATE TABLE reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, thread_id INTEGER NULL,
    text TEXT NOT NULL, kind TEXT NOT NULL, interval_seconds INTEGER NULL,
    weekday_time_hhmm TEXT NULL, next_run_utc_ts INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1, created_at_utc_ts INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'tg', vk_peer_id INTEGER NULL,
    attachment_file_id TEXT NULL, attachment_type TEXT NULL, cron_expr TEXT,
    geo_lat REAL, geo_lon REAL, geo_radius_m INTEGER DEFAULT 200,
    geo_place_name TEXT, trigger_type TEXT NOT NULL DEFAULT 'enter',
    was_in_zone INTEGER NOT NULL DEFAULT 0, not_before_local_hhmm TEXT,
    not_after_local_hhmm TEXT, checklist TEXT, cmd_msg_id INTEGER, card_msg_id INTEGER, attachments TEXT)"""

UID = D.ADMIN_USER_ID_FOR_REMINDERS


@pytest.fixture(autouse=True)
def isolate_external_sources(monkeypatch, tmp_path):
    notes = tmp_path / "empty-notes.json"
    notes.write_text("[]")
    monkeypatch.setattr(D, "_NOTES_PATH", str(notes))
    monkeypatch.setattr(D, "_fetch_weather", lambda: None)
    monkeypatch.setattr(D, "_fx_fetch", lambda: {"ok": False, "error": "Synthetic offline response"})


class Env:
    """Изолирует БД напоминаний, todos.json, birthdays.json."""
    def __init__(self, reminders=None, todos=None, bdays=None):
        # БД
        fd, self.db = tempfile.mkstemp(suffix=".db"); os.close(fd)
        conn = sqlite3.connect(self.db)
        conn.execute(_SCHEMA)
        for r in (reminders or []):
            conn.execute(
                "INSERT INTO reminders (chat_id, user_id, thread_id, text, kind, "
                "next_run_utc_ts, enabled, created_at_utc_ts, attachments) VALUES (?,?,?,?,?,?,?,?,?)",
                (-100, r.get("user_id", UID), None, r["text"], r.get("kind", "once"),
                 r["ts"], r.get("enabled", D.ENABLED_ACTIVE), 0, json.dumps(r.get("attachments", []))),
            )
        conn.commit(); conn.close()
        self._db_saved = D.DB_PATH; D.DB_PATH = self.db

        # todos
        fd, self.todos = tempfile.mkstemp(suffix=".json"); os.close(fd)
        json.dump(todos or {}, open(self.todos, "w", encoding="utf-8"), ensure_ascii=False)
        self._todos_saved = D._TODOS_PATH; D._TODOS_PATH = self.todos

        # birthdays
        fd, self.bday = tempfile.mkstemp(suffix=".json"); os.close(fd)
        json.dump(bdays or [], open(self.bday, "w", encoding="utf-8"), ensure_ascii=False)
        self._bday_saved = D._BDAY_PATH; D._BDAY_PATH = self.bday

    def teardown(self):
        D.DB_PATH = self._db_saved; D._TODOS_PATH = self._todos_saved; D._BDAY_PATH = self._bday_saved
        for f in (self.db, self.todos, self.bday):
            try: os.unlink(f)
            except OSError: pass


def _ts(dt):
    return int(dt.timestamp())


def T():
    return asyncio.run(D.api_today())


def test_reminder_today_only():
    now = datetime.now(D.MSK)
    today_noon = now.replace(hour=12, minute=0, second=0, microsecond=0)
    e = Env(reminders=[
        {"text": "сегодня", "ts": _ts(today_noon)},
        {"text": "завтра", "ts": _ts(today_noon + timedelta(days=1))},
        {"text": "вчера", "ts": _ts(today_noon - timedelta(days=1))},
    ])
    try:
        r = T()
        texts = [x["text"] for x in r["reminders"]]
        assert texts == ["сегодня"], texts
    finally:
        e.teardown()


def test_disabled_reminder_excluded():
    now = datetime.now(D.MSK)
    noon = now.replace(hour=12, minute=0, second=0, microsecond=0)
    e = Env(reminders=[
        {"text": "активное", "ts": _ts(noon), "enabled": D.ENABLED_ACTIVE},
        {"text": "выключено", "ts": _ts(noon), "enabled": 0},
    ])
    try:
        r = T()
        texts = [x["text"] for x in r["reminders"]]
        assert texts == ["активное"], texts
    finally:
        e.teardown()


def test_todos_only_undone():
    e = Env(todos={str(UID): {"главный": [
        {"id": 1, "text": "сделать", "done": False},
        {"id": 2, "text": "готово", "done": True},
    ]}})
    try:
        r = T()
        texts = [x["text"] for x in r["todos"]]
        assert texts == ["сделать"], texts
    finally:
        e.teardown()


def test_todos_owner_layer_unwrap():
    # owner-keyed: {uid: {list: [...]}}
    e = Env(todos={str(UID): {
        "дом": [{"id": 1, "text": "молоко", "done": False}],
        "работа": [{"id": 2, "text": "отчёт", "done": False}],
    }})
    try:
        r = T()
        texts = sorted(x["text"] for x in r["todos"])
        assert texts == ["молоко", "отчёт"], texts
        lists = {x["text"]: x["list"] for x in r["todos"]}
        assert lists["молоко"] == "дом" and lists["отчёт"] == "работа"
    finally:
        e.teardown()


def test_birthday_today():
    now = datetime.now(D.MSK)
    e = Env(bdays=[
        {"name": "Именинник", "day": now.day, "month": now.month, "birth_year": 1990,
         "user_id": D._ADMIN_USER_ID, "chat_id": -100, "thread_id": 1},
        {"name": "НеСегодня", "day": (now.day % 28) + 1, "month": now.month, "birth_year": None,
         "user_id": D._ADMIN_USER_ID, "chat_id": -100, "thread_id": 1},
    ])
    try:
        r = T()
        names = [x["name"] for x in r["birthdays"]]
        assert "Именинник" in names
        assert "НеСегодня" not in names
        by = [x for x in r["birthdays"] if x["name"] == "Именинник"][0]
        assert by["age"] == now.year - 1990
    finally:
        e.teardown()


def test_empty_today():
    e = Env()
    try:
        r = T()
        assert r["reminders"] == [] and r["todos"] == [] and r["birthdays"] == []
        assert "date" in r
    finally:
        e.teardown()


def test_today_includes_existing_image_attachments():
    now = datetime.now(D.MSK)
    when = now.replace(hour=12, minute=0, second=0, microsecond=0)
    rem_image = {"id": "r01", "name": "reminder.jpg", "mime": "image/jpeg"}
    todo_image = {"id": "t01", "name": "task.png", "mime": "image/png"}
    e = Env(reminders=[{"text": "С фото", "ts": _ts(when),
                        "attachments": [rem_image]}],
            todos={str(UID): {"работа": [
                {"id": 31, "text": "Задача с фото", "done": False,
                 "attachments": [todo_image]}
            ]}})
    try:
        result = T()
        assert result["reminders"][0]["attachments"] == [rem_image]
        assert result["todos"][0]["attachments"] == [todo_image]
    finally:
        e.teardown()


def test_upcoming_plans_projection_is_read_only_scoped_and_crosses_new_year(monkeypatch):
    from types import SimpleNamespace
    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            value = cls(2026, 12, 30, 18, 30, tzinfo=D.MSK)
            return value.astimezone(tz) if tz else value.replace(tzinfo=None)
    monkeypatch.setattr(D, "datetime", FixedDateTime)
    other = UID + 123
    e = Env(todos={str(UID): {"Планы на день": [
        {"id": 1, "text": "Today", "plan_day": "2026-12-30", "plan_time": "21:00", "done": False},
        {"id": 2, "text": "Tomorrow", "plan_day": "2026-12-31", "done": False},
        {"id": 3, "text": "New year", "plan_day": "2027-01-01", "plan_time": "10:00", "done": False},
        {"id": 4, "text": "End of range", "plan_day": "2027-01-06", "done": False},
        {"id": 5, "text": "Outside", "plan_day": "2027-01-07"},
        {"id": 6, "text": "Old", "plan_day": "2026-12-29"},
        {"id": 7, "text": "Done", "plan_day": "2026-12-31", "done": True},
        {"id": 8, "text": "Invalid", "plan_day": "2026-12-32"},
        {"id": 9, "text": "Ordinary task", "deadline_at": 1798732800},
        {"id": 10, "text": "New year early", "plan_day": "2027-01-01", "plan_time": "08:00"},
        {"id": 12, "text": "Legacy time", "plan_day": "2027-01-01", "plan_time": "bad"},
    ]}, str(other): {"Планы": [{"id": 11, "text": "Other owner", "plan_day": "2026-12-30"}]}})
    try:
        from pathlib import Path
        before=Path(e.todos).read_bytes()
        result=T()
        assert result["date"]=="2026-12-30"
        assert [x["id"] for x in result["upcoming_plans"]]==[1,2,10,3,12,4]
        assert result["upcoming_plans"][1]["plan_time"] is None
        assert result["upcoming_plans"][4]["plan_time"] is None
        by_id={row["id"]:row for row in result["todos"]}
        assert by_id[1]["plan_day"]=="2026-12-30"
        assert by_id[1]["plan_time"]=="21:00"
        assert "plan_day" not in by_id[9]
        assert len(result["todos"])==10
        assert "deadline_at" not in result["upcoming_plans"][0]
        second=asyncio.run(D.api_today(SimpleNamespace(state=SimpleNamespace(uid=other))))
        assert [x["id"] for x in second["upcoming_plans"]]==[11]
        assert Path(e.todos).read_bytes()==before
    finally:
        e.teardown()


def test_today_pinned_notes_owner_order_and_old_notes(monkeypatch, tmp_path):
    from types import SimpleNamespace
    owner = 111
    notes = tmp_path / "notes.json"
    data = [
        {"id": 1, "user_id": owner, "text": "old pin", "pinned": True, "pin_order": 2},
        {"id": 2, "user_id": owner, "text": "first pin", "pinned": True, "pin_order": 1, "attachments": [{"id": "a1", "name": "photo.png", "mime": "image/png", "path": "/private/file", "size": 20}, {"id": "../bad", "name": "invalid"}, {"id": "a1", "name": "duplicate"}, {"name": "x"}]},
        {"id": 3, "user_id": 333, "text": "foreign secret", "pinned": True, "pin_order": 1},
        {"id": 4, "text": "legacy admin only", "pinned": True},
        {"id": 5, "user_id": owner, "text": "memes", "pinned": True, "collection": "memes"},
        {"id": 6, "user_id": owner, "text": "x" * 1700, "pinned": True},
        {"id": True, "user_id": owner, "pinned": True},
    ] + [{"id": n, "user_id": owner, "text": "not pinned"} for n in range(10, 70)]
    notes.write_text(json.dumps(data))
    monkeypatch.setattr(D, "_NOTES_PATH", str(notes))
    req = SimpleNamespace(state=SimpleNamespace(uid=owner))
    e = Env()
    try:
        payload = asyncio.run(D.api_today(req))
        pins = payload["pinned_notes"]
        assert [p["id"] for p in pins] == [2, 1, 6]
        assert pins[0]["attachment_count"] == 4
        assert pins[-1]["text"] == "x" * 1600 + "…"
        assert pins[0]["attachments"] == [{"id": "a1", "name": "photo.png", "mime": "image/png"}]
        assert [p["id"] for p in asyncio.run(D.api_today(SimpleNamespace(state=SimpleNamespace(uid=333))))["pinned_notes"]] == [3]
        assert notes.read_text() == json.dumps(data)
    finally:
        e.teardown()


def test_explicit_pin_retry_and_unpin_today(monkeypatch, tmp_path):
    from types import SimpleNamespace
    notes = tmp_path / "notes.json"
    notes.write_text(json.dumps([
        {"id": 1, "user_id": 111, "text": "note", "tags": ["work"]},
        {"id": 2, "user_id": 111, "text": "first", "pinned": True, "pin_order": 4},
        {"id": 3, "user_id": 333, "text": "foreign", "pinned": True, "pin_order": 100}
    ]))
    monkeypatch.setattr(D, "_NOTES_PATH", str(notes))
    req = SimpleNamespace(state=SimpleNamespace(uid=111))
    def pin(rid, wanted):
        return asyncio.run(D.api_note_toggle_pin(rid, request=req, body={"pinned": wanted}))
    assert pin(1, True)["pin_order"] == 5
    first = notes.read_bytes()
    assert pin(1, True)["pinned"] is True
    assert notes.read_bytes() == first
    assert [r["id"] for r in D._today_pinned_notes(111)] == [2, 1]
    assert pin(3, False)["ok"] is False
    assert notes.read_bytes() == first
    assert pin(1, False)["pinned"] is False
    second = notes.read_bytes()
    assert pin(1, False)["pinned"] is False
    assert notes.read_bytes() == second
    assert [r["id"] for r in D._today_pinned_notes(111)] == [2]
    assert json.loads(notes.read_text())[0]["tags"] == ["work"]
    assert pin(1, "false").status_code == 422
    assert notes.read_bytes() == second


def test_today_pin_http_two_accounts(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient
    notes = tmp_path / "http-notes.json"
    notes.write_text(json.dumps([
        {"id": 11, "user_id": 111, "text": "first", "attachments": [{"id": "photo", "name": "img.png", "mime": "image/png"}]},
        {"id": 22, "user_id": 333, "text": "other", "pinned": True, "pin_order": 1}
    ]))
    monkeypatch.setattr(D, "_NOTES_PATH", str(notes))
    attach_dir = tmp_path / "attach"
    (attach_dir / "11").mkdir(parents=True)
    (attach_dir / "11" / "photo_img.png").write_bytes(b"synthetic-image")
    monkeypatch.setattr(D, "_ATTACH_DIR", str(attach_dir))
    monkeypatch.setattr(D, "_verify_init_data", lambda value: int(value[4:]) if value.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (111, 333))
    e = Env()
    client = TestClient(D.app)
    try:
        client.headers["X-Telegram-Init-Data"] = "uid:111"
        assert client.get("/api/today").json()["pinned_notes"] == []
        assert client.patch("/api/notes/11/pin", json={"pinned": True}).json()["pinned"] is True
        pinned = client.get("/api/today").json()["pinned_notes"]
        assert [x["id"] for x in pinned] == [11]
        assert pinned[0]["attachments"] == [{"id": "photo", "name": "img.png", "mime": "image/png"}]
        assert client.get("/api/notes/11/attach/photo").content == b"synthetic-image"
        assert client.patch("/api/notes/22/pin", json={"pinned": False}).json()["ok"] is False
        client.headers["X-Telegram-Init-Data"] = "uid:333"
        assert [x["id"] for x in client.get("/api/today").json()["pinned_notes"]] == [22]
        assert client.get("/api/notes/11/attach/photo").status_code == 404
        client.headers["X-Telegram-Init-Data"] = "uid:111"
        assert client.patch("/api/notes/11/pin", json={"pinned": False}).json()["pinned"] is False
        assert client.get("/api/today").json()["pinned_notes"] == []
    finally:
        client.close()
        e.teardown()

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
def isolate_external_sources(monkeypatch):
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

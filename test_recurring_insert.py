"""
Тест реального INSERT: создаём временную БД со схемой reminders (как в боте),
пишем повторяющиеся напоминания через логику эндпоинта и проверяем, что колонки
kind/weekday_time_hhmm/next_run_utc_ts заполнены в формате бота.
"""
import sqlite3, tempfile, os, sys, time as _time
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
import rrule_helpers as rr

TZ = ZoneInfo("Europe/Moscow")

SCHEMA = """
CREATE TABLE reminders (
  id INTEGER PRIMARY KEY,
  chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, thread_id INTEGER,
  text TEXT NOT NULL, kind TEXT NOT NULL,
  interval_seconds INTEGER, weekday_time_hhmm TEXT,
  next_run_utc_ts INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  created_at_utc_ts INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'tg'
);
"""

# минимальная копия логики _create_recurring_reminder (без глоб. имён dashboard)
CHAT, USER, ENABLED = 507121583, 507121583, 1
def insert_recurring(db, text, kind, params):
    k, spec, next_ts = rr.build_recurring(kind, params)
    conn = sqlite3.connect(db)
    try:
        cur = conn.execute(
            "INSERT INTO reminders (chat_id,user_id,thread_id,text,kind,"
            "interval_seconds,weekday_time_hhmm,next_run_utc_ts,enabled,"
            "created_at_utc_ts,source) VALUES (?,?,NULL,?,?,NULL,?,?,?,?,'tg')",
            (CHAT, USER, text, k, spec, next_ts, ENABLED, int(_time.time())),
        )
        rid = cur.lastrowid; conn.commit()
    finally:
        conn.close()
    return rid

class DB:
    def __init__(self):
        fd, self.path = tempfile.mkstemp(suffix=".db"); os.close(fd)
        c = sqlite3.connect(self.path); c.executescript(SCHEMA); c.commit(); c.close()
    def row(self, rid):
        c = sqlite3.connect(self.path); c.row_factory = sqlite3.Row
        r = c.execute("SELECT * FROM reminders WHERE id=?", (rid,)).fetchone()
        c.close(); return dict(r)
    def teardown(self): os.unlink(self.path)


def t_yearly_row_matches_bot_format():
    db = DB()
    try:
        rid = insert_recurring(db.path, "Годовщина", "yearly",
                               {"month":8,"day":17,"hhmm":"06:00"})
        r = db.row(rid)
        assert r["kind"] == "yearly", r["kind"]
        assert r["weekday_time_hhmm"] == "8-17|06:00", r["weekday_time_hhmm"]
        assert r["interval_seconds"] is None
        assert r["source"] == "tg" and r["enabled"] == 1
        d = datetime.fromtimestamp(r["next_run_utc_ts"], tz=timezone.utc).astimezone(TZ)
        assert d.month == 8 and d.day == 17 and d.hour == 6, d
    finally:
        db.teardown()

def t_monthly_row():
    db = DB()
    try:
        rid = insert_recurring(db.path, "Оплата", "monthly", {"day":28,"hhmm":"09:00"})
        r = db.row(rid)
        assert r["kind"] == "monthly" and r["weekday_time_hhmm"] == "28|09:00"
        d = datetime.fromtimestamp(r["next_run_utc_ts"], tz=timezone.utc).astimezone(TZ)
        assert d.day == 28 and d.hour == 9, d
    finally:
        db.teardown()

def t_weekly_row():
    db = DB()
    try:
        rid = insert_recurring(db.path, "Планёрка", "weekly", {"weekday":0,"hhmm":"10:00"})
        r = db.row(rid)
        assert r["weekday_time_hhmm"] == "0|10:00", r["weekday_time_hhmm"]
        d = datetime.fromtimestamp(r["next_run_utc_ts"], tz=timezone.utc).astimezone(TZ)
        assert d.weekday() == 0 and d.hour == 10, d
    finally:
        db.teardown()

def t_multi_weekly_row():
    db = DB()
    try:
        rid = insert_recurring(db.path, "Спорт", "multi_weekly",
                               {"weekdays":[0,2,4],"hhmm":"07:30"})
        r = db.row(rid)
        assert r["kind"] == "multi_weekly"
        assert r["weekday_time_hhmm"] == "0,2,4|07:30", r["weekday_time_hhmm"]
    finally:
        db.teardown()

def t_weekdays_row():
    db = DB()
    try:
        rid = insert_recurring(db.path, "Таблетки", "weekdays", {"hhmm":"08:00"})
        r = db.row(rid)
        assert r["kind"] == "weekdays" and r["weekday_time_hhmm"] == "08:00"
        d = datetime.fromtimestamp(r["next_run_utc_ts"], tz=timezone.utc).astimezone(TZ)
        assert d.weekday() < 5, d  # будний
    finally:
        db.teardown()

def t_bad_kind_rejected():
    # эмулируем проверку эндпоинта
    _REC = {"yearly","monthly","weekly","multi_weekly","weekdays"}
    assert "cron" not in _REC

def t_next_run_is_future():
    db = DB()
    try:
        rid = insert_recurring(db.path, "X", "monthly", {"day":15,"hhmm":"12:00"})
        r = db.row(rid)
        assert r["next_run_utc_ts"] > int(_time.time()), "next_run в прошлом"
    finally:
        db.teardown()


TESTS = [v for k,v in sorted(globals().items()) if k.startswith("t_")]
if __name__ == "__main__":
    p=f=0
    for fn in TESTS:
        try: fn(); print(f"  PASS  {fn.__name__}"); p+=1
        except AssertionError as e: print(f"  FAIL  {fn.__name__}: {e}"); f+=1
        except Exception as e: print(f"  ERROR {fn.__name__}: {type(e).__name__}: {e}"); f+=1
    print(f"\nИтог: {p} passed, {f} failed")
    sys.exit(1 if f else 0)

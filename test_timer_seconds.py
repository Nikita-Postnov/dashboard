"""Таймер MiniApp → напоминание в TG точно в конец таймера, а не в начало минуты.

Раньше время уходило как «HH:MM» и секунды срезались: таймер 25:00, запущенный
в 12:00:40, слал «готово» в 12:25:00 — на 40 с раньше. Теперь есть at_ts.
"""
import os
import sqlite3
import sys
import tempfile
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O = 111
SCHEMA = """CREATE TABLE reminders (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
 thread_id INTEGER, text TEXT NOT NULL, kind TEXT NOT NULL, interval_seconds INTEGER, weekday_time_hhmm TEXT,
 next_run_utc_ts INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at_utc_ts INTEGER NOT NULL,
 source TEXT NOT NULL DEFAULT 'tg');"""


@pytest.fixture
def cl(monkeypatch):
    fd, db = tempfile.mkstemp(suffix=".db"); os.close(fd)
    c = sqlite3.connect(db); c.executescript(SCHEMA); c.close()
    monkeypatch.setattr(D, "DB_PATH", db)
    monkeypatch.setattr(D, "_wake_bot", lambda: None)
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u == O)
    t = TestClient(D.app)

    def post(body):
        return t.post("/api/reminders", json=body, headers={"X-Telegram-Init-Data": f"uid:{O}"}).json()

    def ts(rid):
        c = sqlite3.connect(db)
        try:
            return c.execute("SELECT next_run_utc_ts, user_id FROM reminders WHERE id=?", (rid,)).fetchone()
        finally:
            c.close()
    post.ts = ts
    yield post
    os.unlink(db)


def _hhmm(ts):
    return time.strftime("%Y-%m-%dT%H:%M", time.localtime(ts))


def test_timer_fires_at_exact_second(cl):
    end = int(time.time()) + 25 * 60 + 37          # конец не на границе минуты
    d = cl({"text": "⏳ Таймер 1", "datetime": _hhmm(end), "at_ts": end})
    assert d["ok"], d
    nxt, uid = cl.ts(d["id"])
    assert nxt == end and uid == O                 # ровно конец таймера, не HH:MM:00


def test_plain_datetime_still_works(cl):
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo
    t = datetime.now(ZoneInfo("Europe/Moscow")).replace(second=0, microsecond=0) + timedelta(hours=2)
    d = cl({"text": "обычное", "datetime": t.strftime("%Y-%m-%dT%H:%M")})
    assert d["ok"], d
    assert cl.ts(d["id"])[0] == int(t.timestamp())


def test_at_ts_in_past_or_absurd_rejected(cl):
    now = int(time.time())
    assert not cl({"text": "x", "datetime": _hhmm(now + 3600), "at_ts": now - 5})["ok"]
    assert not cl({"text": "x", "datetime": _hhmm(now + 3600), "at_ts": now + 400 * 86400})["ok"]

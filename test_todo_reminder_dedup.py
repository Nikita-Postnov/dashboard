# Постнов Никита
# Проверяем защиту от повторного создания завершённых напоминаний.
import sqlite3
import time

import todo_auto_reminders as M


def test_completed_reminder_not_recreated(tmp_path):
    database = tmp_path / "reminders.db"

    with sqlite3.connect(database) as db:
        db.execute("""
            CREATE TABLE reminders (
                id INTEGER PRIMARY KEY,
                chat_id INTEGER,
                user_id INTEGER,
                thread_id INTEGER,
                text TEXT,
                kind TEXT,
                interval_seconds INTEGER,
                weekday_time_hhmm TEXT,
                next_run_utc_ts INTEGER,
                enabled INTEGER,
                created_at_utc_ts INTEGER,
                source TEXT,
                escalate_count INTEGER DEFAULT 0
            )
        """)

    todo = {
        "id": 7,
        "record_uid": "dedup-task",
        "text": "Проверочная задача",
        "deadline_at": int(time.time()) + 3600,
        "done": False,
    }

    def sync():
        return M.sync(
            111, todo, database, lambda uid: (uid, None)
        )

    rid, created, changed = sync()
    assert created and changed

    with sqlite3.connect(database) as db:
        db.execute(
            "UPDATE reminders SET enabled=0 WHERE id=?",
            (rid,),
        )

    for _ in range(3):
        assert sync() == (rid, False, False)

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 1

    todo["deadline_at"] += 1800
    new_id, created, changed = sync()

    assert created and changed
    assert new_id != rid

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 2


def test_other_user_reminder_untouched(tmp_path):
    database = tmp_path / "reminders.db"

    with sqlite3.connect(database) as db:
        db.execute("""
            CREATE TABLE reminders (
                id INTEGER PRIMARY KEY,
                chat_id INTEGER,
                user_id INTEGER,
                thread_id INTEGER,
                text TEXT,
                kind TEXT,
                interval_seconds INTEGER,
                weekday_time_hhmm TEXT,
                next_run_utc_ts INTEGER,
                enabled INTEGER,
                created_at_utc_ts INTEGER,
                source TEXT,
                escalate_count INTEGER DEFAULT 0
            )
        """)
        db.execute("""
            INSERT INTO reminders
            (id, chat_id, user_id, text, kind, enabled)
            VALUES (1,222,222,'Чужое напоминание','once',1)
        """)

    todo = {
        "id": 1,
        "record_uid": "dedup-owner",
        "text": "Моя задача",
        "deadline_at": int(time.time()) + 3600,
        "done": False,
    }

    M.sync(111, todo, database, lambda uid: (uid, None))

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT text, enabled FROM reminders WHERE id=1"
        ).fetchone() == ("Чужое напоминание", 1)

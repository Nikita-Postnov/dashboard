# Постнов Никита
# Проверяем восстановление напоминаний после частичных сбоев.
import sqlite3
import time

import pytest
import todo_auto_reminders as M


@pytest.fixture
def database(tmp_path):
    path = tmp_path / "reminders.db"
    with sqlite3.connect(path) as db:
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
    return path


def task(key, deadline, done=False):
    return {
        "id": 7,
        "record_uid": key,
        "text": "Проверочная задача",
        "deadline_at": deadline,
        "done": done,
    }


def reconcile(data, database, links=None):
    return M.reconcile(
        data, database,
        lambda uid: (uid, None),
        links,
    )


def test_missing_reminder_created_once(database):
    due = int(time.time()) + 3600
    data = {"111": {"default": [task("first", due)]}}

    reconcile(data, database)
    reconcile(data, database)

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 1


def test_deleted_task_disables_reminder(database):
    due = int(time.time()) + 3600
    data = {"111": {"default": [task("delete-me", due)]}}

    reconcile(data, database)
    reconcile({"111": {"default": []}}, database)

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT enabled FROM reminders"
        ).fetchone()[0] == 0
        assert db.execute(
            "SELECT COUNT(*) FROM todo_auto_reminders"
        ).fetchone()[0] == 0


def test_sent_reminder_not_recreated(database):
    due = int(time.time()) + 3600
    data = {"111": {"default": [task("sent", due)]}}

    reconcile(data, database)

    with sqlite3.connect(database) as db:
        db.execute("UPDATE reminders SET enabled=0")

    reconcile(data, database)
    reconcile(data, database)

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 1
        assert db.execute(
            "SELECT enabled FROM reminders"
        ).fetchone()[0] == 0


def test_manual_reminder_untouched(database):
    with sqlite3.connect(database) as db:
        db.execute("""
            INSERT INTO reminders
            (id, user_id, chat_id, text, kind, enabled)
            VALUES (30,111,111,'Вручную','once',1)
        """)

    reconcile({"111": {"default": []}}, database)

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT text, enabled FROM reminders WHERE id=30"
        ).fetchone() == ("Вручную", 1)


def test_link_failure_retry(database):
    due = int(time.time()) + 3600
    data = {"111": {"default": [task("link", due)]}}

    def fail(*args):
        raise RuntimeError("Сбой создания связи")

    with pytest.raises(RuntimeError):
        reconcile(data, database, fail)

    calls = []
    reconcile(
        data, database,
        lambda uid, todo_id, rid: calls.append(
            (uid, todo_id, rid)
        ),
    )

    assert len(calls) == 1

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 1


def test_invalid_snapshot_does_not_change_database(database):
    with pytest.raises(ValueError):
        reconcile({"111": {"default": "invalid"}}, database)

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 0

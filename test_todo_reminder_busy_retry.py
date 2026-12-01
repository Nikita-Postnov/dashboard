import json
import sqlite3
import time
from types import SimpleNamespace

import pytest
import todo_auto_reminders as M
import todo_reminder_reconcile_job as J

from test_todo_reminder_reconciliation import database, task


def configure(tmp_path, monkeypatch):
    path = tmp_path / "todos.json"
    due = int(time.time()) + 3600

    path.write_text(json.dumps({
        "111": {
            "default": [
                task("first", due),
                task("second", due + 60),
            ]
        }
    }), encoding="utf-8")

    def connect(path, **kwargs):
        kwargs["timeout"] = 0
        return sqlite3.connect(path, **kwargs)

    monkeypatch.setattr(
        M, "sqlite3",
        SimpleNamespace(connect=connect)
    )

    return path


def test_partial_busy_recovery(
    database, tmp_path, monkeypatch
):
    path = configure(tmp_path, monkeypatch)

    writer = sqlite3.connect(database)
    original = M.sync
    calls = []
    delays = []

    def sync(*args, **kwargs):
        calls.append(1)

        if len(calls) == 2:
            writer.execute("BEGIN IMMEDIATE")

        return original(*args, **kwargs)

    def sleep(seconds):
        delays.append(seconds)
        writer.rollback()

    monkeypatch.setattr(M, "sync", sync)
    monkeypatch.setattr(
        J, "time", SimpleNamespace(sleep=sleep)
    )

    try:
        chat = lambda uid: (uid, None)

        J.run(path, database, chat)
        J.run(path, database, chat)

        assert delays == [2]

        assert writer.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 2

        assert writer.execute(
            "SELECT COUNT(DISTINCT reminder_id) "
            "FROM todo_auto_reminders"
        ).fetchone()[0] == 2

    finally:
        writer.rollback()
        writer.close()


def test_persistent_busy_is_not_hidden(
    database, tmp_path, monkeypatch
):
    path = configure(tmp_path, monkeypatch)

    writer = sqlite3.connect(database)
    delays = []

    monkeypatch.setattr(
        J, "time",
        SimpleNamespace(sleep=delays.append)
    )

    try:
        writer.execute("BEGIN IMMEDIATE")

        with pytest.raises(
            sqlite3.OperationalError
        ) as result:
            J.run(
                path, database,
                lambda uid: (uid, None)
            )

        assert (
            result.value.sqlite_errorcode & 255
        ) == sqlite3.SQLITE_BUSY

        assert delays == [2, 5]

        writer.rollback()

        assert writer.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 0

    finally:
        writer.rollback()
        writer.close()

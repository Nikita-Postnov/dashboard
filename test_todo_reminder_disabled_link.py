# Постнов Никита
# Проверяем, что отключённые уведомления не передаются на привязку.
import json
import sqlite3
import time

from test_todo_reminder_reconciliation import database, task
from todo_reminder_reconcile_job import run


def test_disabled_reminder_does_not_relink(database, tmp_path):
    path = tmp_path / "todos.json"
    due = int(time.time()) + 3600

    path.write_text(
        json.dumps({
            "111": {"default": [task("disabled-link", due)]}
        }),
        encoding="utf-8",
    )

    calls = []

    def link(uid, todo_id, rid, key):
        calls.append((uid, todo_id, rid, key))

    chat = lambda uid: (uid, None)

    run(path, database, chat, link)
    assert len(calls) == 1

    with sqlite3.connect(database) as db:
        db.execute("UPDATE reminders SET enabled=0")

    calls.clear()
    run(path, database, chat, link)

    assert calls == []

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 1


def test_active_reminder_link_still_restored(database, tmp_path):
    path = tmp_path / "todos.json"
    due = int(time.time()) + 3600

    path.write_text(
        json.dumps({
            "111": {"default": [task("active-link", due)]}
        }),
        encoding="utf-8",
    )

    calls = []

    run(
        path,
        database,
        lambda uid: (uid, None),
        lambda uid, todo_id, rid, key:
            calls.append((uid, todo_id, rid, key)),
    )

    assert len(calls) == 1
    assert calls[0][3] == "active-link"

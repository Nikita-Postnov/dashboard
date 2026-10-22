# Постнов Никита
# Проверяем сохранение состояния приостановленного напоминания.
import sqlite3
import time

from test_todo_reminder_reconciliation import database, task
import todo_auto_reminders as M


def test_paused_reminder_not_recreated(database):
    due = int(time.time()) + 3600
    todo = task("paused-task", due)
    data = {"111": {"default": [todo]}}
    chat = lambda uid: (uid, None)

    M.reconcile(data, database, chat)

    with sqlite3.connect(database) as db:
        rid = db.execute(
            "SELECT id FROM reminders"
        ).fetchone()[0]
        db.execute(
            "UPDATE reminders SET enabled=2 WHERE id=?",
            (rid,),
        )

    M.reconcile(data, database, chat)

    with sqlite3.connect(database) as db:
        rows = db.execute(
            "SELECT id, enabled FROM reminders ORDER BY id"
        ).fetchall()

    assert rows == [(rid, 2)]

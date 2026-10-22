# Постнов Никита
# Проверяем сохранение приостановки после редактирования задачи.
import sqlite3
import time

from test_todo_reminder_reconciliation import database, task
import todo_auto_reminders as M


def test_paused_reminder_preserved_after_text_edit(database):
    due = int(time.time()) + 3600
    todo = task("paused-edit", due)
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
        before = db.execute(
            "SELECT next_run_utc_ts FROM reminders WHERE id=?",
            (rid,),
        ).fetchone()[0]

    todo["text"] = "Изменённая задача"
    M.reconcile(data, database, chat)

    with sqlite3.connect(database) as db:
        rows = db.execute(
            "SELECT id, enabled, next_run_utc_ts "
            "FROM reminders ORDER BY id"
        ).fetchall()

    assert rows == [(rid, 2, before)]

# Постнов Никита
# Проверяем сохранение отложенного уведомления при прошедшем сроке задачи.
import sqlite3
import time

from test_todo_reminder_reconciliation import database, task
import todo_auto_reminders as M


def test_past_deadline_does_not_cancel_snooze(database):
    due = int(time.time()) + 3600
    todo = task("past-deadline", due)
    data = {"111": {"default": [todo]}}
    chat = lambda uid: (uid, None)

    M.reconcile(data, database, chat)

    with sqlite3.connect(database) as db:
        rid = db.execute(
            "SELECT id FROM reminders"
        ).fetchone()[0]
        postponed = int(time.time()) + 7200
        db.execute(
            "UPDATE reminders SET next_run_utc_ts=? WHERE id=?",
            (postponed, rid),
        )

    # Постнов Никита
    # Исходный срок истёк, но пользователь уже отложил уведомление.
    todo["deadline_at"] = int(time.time()) - 60

    M.reconcile(data, database, chat)

    with sqlite3.connect(database) as db:
        row = db.execute(
            "SELECT enabled, next_run_utc_ts FROM reminders WHERE id=?",
            (rid,),
        ).fetchone()

    assert row == (1, postponed)


def test_deleted_past_deadline_task_is_cancelled(database):
    due = int(time.time()) + 3600
    todo = task("past-deleted", due)
    chat = lambda uid: (uid, None)

    M.reconcile(
        {"111": {"default": [todo]}}, database, chat
    )

    M.reconcile(
        {"111": {"default": []}}, database, chat
    )

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT enabled FROM reminders"
        ).fetchone()[0] == 0

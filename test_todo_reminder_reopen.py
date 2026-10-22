# Постнов Никита
# Проверяем повторное открытие задачи и историю автоматических напоминаний.
import sqlite3
import time

from test_todo_reminder_reconciliation import database, task
import todo_auto_reminders as M


def test_completed_task_reopened_gets_reminder(database):
    due = int(time.time()) + 3600
    todo = task("reopened-task", due)

    def sync():
        return M.sync(111, todo, database, lambda uid: (uid, None))

    first, created, _ = sync()
    assert created

    # Постнов Никита
    # Выполнение задачи отменяет ожидающее уведомление.
    todo["done"] = True
    sync()

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT enabled FROM reminders WHERE id=?", (first,)
        ).fetchone()[0] == 0

    # Постнов Никита
    # Повторное открытие задачи снова включает уведомление.
    todo["done"] = False
    second, created, changed = sync()

    assert created and changed
    assert second != first
    assert sync() == (second, False, False)


def test_fired_reminder_stays_disabled(database):
    due = int(time.time()) + 3600
    todo = task("fired-task", due)

    def sync():
        return M.sync(111, todo, database, lambda uid: (uid, None))

    rid, created, _ = sync()
    assert created

    with sqlite3.connect(database) as db:
        db.execute(
            "UPDATE reminders SET enabled=0 WHERE id=?", (rid,)
        )

    assert sync() == (rid, False, False)
    assert sync() == (rid, False, False)

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 1

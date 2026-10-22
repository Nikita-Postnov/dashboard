# Постнов Никита
# Проверяем восстановление после прерывания частичной синхронизации.
import json
import sqlite3
import time

import pytest

from test_todo_reminder_reconciliation import database, task
from todo_reminder_reconcile_job import run


def test_partial_failure_recovered_without_duplicates(database, tmp_path):
    path = tmp_path / "todos.json"
    due = int(time.time()) + 3600

    path.write_text(
        json.dumps({
            "111": {
                "default": [
                    task("first-crash", due),
                    task("second-crash", due + 60),
                ]
            }
        }),
        encoding="utf-8",
    )

    calls = 0

    def interrupted_chat(uid):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise RuntimeError("Искусственный сбой создания напоминания")
        return uid, None

    # Постнов Никита
    # Первая запись сохранится, на второй операция прервётся.
    with pytest.raises(RuntimeError):
        run(path, database, interrupted_chat)

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 1

    # Постнов Никита
    # Повторная сверка восстановит вторую запись без дублирования первой.
    chat = lambda uid: (uid, None)
    run(path, database, chat)
    run(path, database, chat)

    with sqlite3.connect(database) as db:
        rows = db.execute(
            "SELECT record_uid, reminder_id "
            "FROM todo_auto_reminders"
        ).fetchall()

        assert len(rows) == 2
        assert {row[0] for row in rows} == {
            "first-crash", "second-crash"
        }
        assert len({row[1] for row in rows}) == 2

        assert db.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 2

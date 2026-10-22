# Постнов Никита
# Проверяем повторяемость восстановления связей.
import json
import sqlite3
import time

from test_todo_reminder_reconciliation import database, task
from todo_reminder_reconcile_job import run


def test_link_recovery_is_repeatable(database, tmp_path):
    path = tmp_path / "todos.json"
    due = int(time.time()) + 3600

    path.write_text(
        json.dumps({
            "111": {
                "default": [task("link-recovery", due)]
            }
        }),
        encoding="utf-8",
    )

    calls = []

    def link(uid, todo_id, rid, key):
        calls.append((uid, todo_id, rid))

    for _ in range(2):
        run(path, database, lambda uid: (uid, None), link)

    assert len(calls) == 2
    assert calls[0] == calls[1]

    with sqlite3.connect(database) as connection:
        assert connection.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 1

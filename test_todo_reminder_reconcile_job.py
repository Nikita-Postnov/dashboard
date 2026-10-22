# Постнов Никита
# Проверяем запуск сверки и сохранение результатов.
import json
import sqlite3
import time

from test_todo_reminder_reconciliation import database, task
import todo_reminder_reconcile_job as J


def test_reconcile_job_repeated(database, tmp_path):
    path = tmp_path / "todos.json"
    due = int(time.time()) + 3600

    path.write_text(
        json.dumps({
            "111": {
                "default": [task("job-task", due)]
            }
        }),
        encoding="utf-8",
    )

    chat = lambda uid: (uid, None)

    first = J.run(path, database, chat)
    second = J.run(path, database, chat)

    assert first["updated"] == 1
    assert second["updated"] == 0

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 1

    path.write_text(
        json.dumps({"111": {"default": []}}),
        encoding="utf-8",
    )

    result = J.run(path, database, chat)
    assert result["cancelled"] == 1

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT enabled FROM reminders"
        ).fetchone()[0] == 0

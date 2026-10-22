# Постнов Никита
# Проверяем восстановление связей с настоящей SQLite-таблицей.
import json
import sqlite3
import time

from test_todo_reminder_reconciliation import database, task
from todo_reminder_reconcile_job import run


def test_link_recovery_real_sqlite(database, tmp_path):
    path = tmp_path / "todos.json"
    due = int(time.time()) + 3600
    path.write_text(
        json.dumps({"111": {"default": [task("real-link", due)]}}),
        encoding="utf-8",
    )

    links = tmp_path / "links.db"

    with sqlite3.connect(links) as db:
        db.execute("""
            CREATE TABLE links (
                uid INTEGER,
                a TEXT,
                b TEXT,
                created_at INTEGER,
                UNIQUE(uid,a,b)
            )
        """)

    def link(uid, todo_id, rid, key):
        with sqlite3.connect(links) as db:
            db.execute(
                "INSERT OR IGNORE INTO links VALUES (?,?,?,?)",
                (
                    uid,
                    f"todo:{todo_id}:real-link",
                    f"reminder:{rid}",
                    int(time.time()),
                ),
            )

    for _ in range(3):
        run(path, database, lambda uid: (uid, None), link)

    with sqlite3.connect(links) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM links"
        ).fetchone()[0] == 1

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 1

# Постнов Никита
# Проверяем настоящую интеграцию автоматических напоминаний и связей.
import json
import sqlite3
import time

import pytest
from fastapi import HTTPException

from record_features import Records
from todo_reminder_reconcile_job import run
from test_todo_reminder_reconciliation import database, task


def make_records(tmp_path, todos_path, reminders_path):
    notes = tmp_path / "notes.json"
    notes.write_text("[]", encoding="utf-8")

    def read_json(path):
        with open(path, encoding="utf-8") as file:
            return json.load(file)

    return Records({
        "_NOTES_PATH": str(notes),
        "_TODOS_PATH": str(todos_path),
        "DB_PATH": str(reminders_path),
        "_ADMIN_USER_ID": 999,
        "_read_json": read_json,
        "_todos_container": lambda data, uid: data.get(str(uid), {}),
        "ENABLED_ACTIVE": 1,
        "ENABLED_PAUSED": 2,
    })


def link_callback(records):
    def link(uid, todo_id, rid, key):
        return records.link(
            uid,
            {
                "type": "todo",
                "id": todo_id,
                "key": f"todo:{todo_id}:{key}",
            },
            {"type": "reminder", "id": rid},
        )
    return link


def test_real_record_features_link(database, tmp_path):
    path = tmp_path / "todos.json"
    due = int(time.time()) + 3600
    path.write_text(
        json.dumps({
            "111": {"default": [task("original-uid", due)]}
        }),
        encoding="utf-8",
    )

    records = make_records(tmp_path, path, database)
    callback = link_callback(records)

    for _ in range(3):
        run(path, database, lambda uid: (uid, None), callback)

    links_db = tmp_path / "miniapp_records.db"
    with sqlite3.connect(links_db) as db:
        rows = db.execute(
            "SELECT uid,a,b FROM links"
        ).fetchall()

    assert len(rows) == 1
    assert rows[0][0] == 111
    assert "todo:7:original-uid" in rows[0][1:]


def test_reused_task_id_rejected(database, tmp_path):
    path = tmp_path / "todos.json"
    due = int(time.time()) + 3600

    path.write_text(
        json.dumps({
            "111": {"default": [task("old-uid", due)]}
        }),
        encoding="utf-8",
    )

    records = make_records(tmp_path, path, database)
    run(path, database, lambda uid: (uid, None))

    # Постнов Никита
    # Имитируем замену задачи после чтения исходного снимка.
    path.write_text(
        json.dumps({
            "111": {"default": [task("new-uid", due)]}
        }),
        encoding="utf-8",
    )

    with sqlite3.connect(database) as db:
        rid = db.execute(
            "SELECT reminder_id FROM todo_auto_reminders "
            "WHERE record_uid='old-uid'"
        ).fetchone()[0]

    with pytest.raises(HTTPException) as error:
        link_callback(records)(111, 7, rid, "old-uid")

    assert error.value.status_code == 409

    # Постнов Никита
    # Отклонённая связь не должна создавать запись или таблицу связей.
    links_db = tmp_path / "miniapp_records.db"
    with sqlite3.connect(links_db) as db:
        exists = db.execute(
            "SELECT 1 FROM sqlite_master "
            "WHERE type='table' AND name='links'"
        ).fetchone()
        if exists:
            assert db.execute(
                "SELECT COUNT(*) FROM links"
            ).fetchone()[0] == 0

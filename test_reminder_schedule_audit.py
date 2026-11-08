"""НП: Проверки журнала в изолированной SQLite без чтения живой базы."""
import ast
import asyncio
import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest

import reminder_schedule_audit as audit


@pytest.fixture()
def database(tmp_path):
    path = tmp_path / "reminders.sqlite"
    with sqlite3.connect(path) as conn:
        conn.executescript(
            "CREATE TABLE reminders ("
            "id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, text TEXT, "
            "next_run_utc_ts INTEGER NOT NULL, enabled INTEGER NOT NULL, "
            "pause_until_utc_ts INTEGER, escalate_count INTEGER DEFAULT 0);"
            "CREATE TABLE reminder_delivery_attempts ("
            "reminder_id INTEGER, scheduled_ts INTEGER, state TEXT);"
            "INSERT INTO reminders VALUES (24,10,'Частное напоминание',1000,1,NULL,0);"
            "INSERT INTO reminders VALUES (25,20,'Чужое напоминание',2000,1,NULL,0);"
        )
        audit.install(conn)
        audit.install(conn)
    return path


def rows(db, rid=24):
    with sqlite3.connect(db) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(x) for x in conn.execute(
            "SELECT * FROM reminder_schedule_audit "
            "WHERE reminder_id=? ORDER BY id", (rid,)
        )]


def test_no_snapshot_or_private_content(database):
    with sqlite3.connect(database) as conn:
        assert conn.execute(
            "SELECT count(*) FROM reminder_schedule_audit"
        ).fetchone()[0] == 0
        conn.execute("UPDATE reminders SET text='Секрет' WHERE id=24")
        conn.execute("UPDATE reminders SET next_run_utc_ts=1000 WHERE id=24")
    assert rows(database) == []


def test_explicit_done_without_schedule_change_is_visible(database):
    with sqlite3.connect(database) as conn:
        tagged = audit.tag(conn, 24, "done", "dashboard", 10)
        assert tagged
        conn.execute("UPDATE reminders SET next_run_utc_ts=1000 WHERE id=24")
        audit.clear(conn, 24, tagged)
        assert conn.execute(
            "SELECT count(*) FROM reminder_schedule_audit_context"
        ).fetchone()[0] == 0
    history = rows(database)
    assert len(history) == 1
    assert history[0]["action"] == "done"
    assert history[0]["source"] == "dashboard"
    assert history[0]["actor_user_id"] == 10
    assert history[0]["old_next_run_utc_ts"] == 1000
    assert history[0]["new_next_run_utc_ts"] == 1000
    assert "Секрет" not in str(history)


@pytest.mark.parametrize("action,values", [
    ("skip", (1000, 604800 + 1000)),
    ("edit", (1000, 3000)),
    ("pause", (1000, 1000)),
    ("resume", (1000, 1000)),
])
def test_explicit_action_and_times(database, action, values):
    with sqlite3.connect(database) as conn:
        tagged = audit.tag(conn, 24, action, "dashboard", 10)
        if action == "pause":
            conn.execute(
                "UPDATE reminders SET enabled=2,pause_until_utc_ts=5000 WHERE id=24"
            )
        elif action == "resume":
            conn.execute(
                "UPDATE reminders SET enabled=2 WHERE id=24"
            )
            conn.execute(
                "UPDATE reminders SET enabled=1 WHERE id=24"
            )
        else:
            conn.execute(
                "UPDATE reminders SET next_run_utc_ts=? WHERE id=24", (values[1],)
            )
        audit.clear(conn, 24, tagged)
    history = rows(database)
    assert history[-1]["action"] == action
    assert history[-1]["source"] == "dashboard"
    assert history[-1]["new_next_run_utc_ts"] == values[1]


def test_automatic_reschedule_after_confirmed_telegram_delivery(database):
    with sqlite3.connect(database) as conn:
        conn.execute(
            "INSERT INTO reminder_delivery_attempts VALUES (24,1000,'sent')"
        )
        conn.execute(
            "UPDATE reminders SET next_run_utc_ts=2000 WHERE id=24"
        )
    history = rows(database)
    assert len(history) == 1
    assert history[0]["action"] == "automatic_reschedule"
    assert history[0]["source"] == "telegram_delivery"
    assert history[0]["old_next_run_utc_ts"] == 1000
    assert history[0]["new_next_run_utc_ts"] == 2000


def test_unknown_change_never_claims_it_was_automatic(database):
    with sqlite3.connect(database) as conn:
        conn.execute(
            "UPDATE reminders SET next_run_utc_ts=1500 WHERE id=24"
        )
    assert rows(database)[0]["action"] == "unclassified_change"


def test_pause_and_resume_default_classification(database):
    with sqlite3.connect(database) as conn:
        conn.execute("UPDATE reminders SET enabled=2 WHERE id=24")
        conn.execute("UPDATE reminders SET enabled=1 WHERE id=24")
    assert [event["action"] for event in rows(database)] == ["pause", "resume"]


def test_failed_transaction_has_no_log_and_no_context(database):
    with pytest.raises(RuntimeError):
        with sqlite3.connect(database) as conn:
            tagged = audit.tag(conn, 24, "skip", "dashboard", 10)
            conn.execute(
                "UPDATE reminders SET next_run_utc_ts=5000 WHERE id=24"
            )
            audit.clear(conn, 24, tagged)
            raise RuntimeError("rollback")
    assert rows(database) == []
    with sqlite3.connect(database) as conn:
        assert conn.execute(
            "SELECT count(*) FROM reminder_schedule_audit_context"
        ).fetchone()[0] == 0
        assert conn.execute(
            "SELECT next_run_utc_ts FROM reminders WHERE id=24"
        ).fetchone()[0] == 1000


def test_user_isolation_even_when_numeric_id_known(database):
    with sqlite3.connect(database) as conn:
        conn.execute("UPDATE reminders SET next_run_utc_ts=3000 WHERE id=24")
        conn.execute("UPDATE reminders SET next_run_utc_ts=4000 WHERE id=25")
        assert len(audit.list_for_user(conn, 24, 10)) == 1
        assert len(audit.list_for_user(conn, 25, 20)) == 1
        assert audit.list_for_user(conn, 24, 20) == []
        assert audit.list_for_user(conn, 25, 10) == []
        assert audit.list_for_user(conn, 24, 10, limit=0)


def test_readonly_endpoint_denies_another_user(database):
    source = (Path(__file__).parent / "dashboard.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    selected = [
        item for item in tree.body
        if isinstance(item, ast.AsyncFunctionDef)
        and item.name == "api_reminder_audit"
    ]
    assert len(selected) == 1
    selected[0].decorator_list = []
    from fastapi.responses import JSONResponse
    scope = {
        "sqlite3": sqlite3, "DB_PATH": str(database), "_rem_audit": audit,
        "JSONResponse": JSONResponse, "Request": object,
        "ADMIN_USER_ID_FOR_REMINDERS": 10,
    }
    exec(compile(ast.Module(body=selected, type_ignores=[]), "dashboard.py", "exec"), scope)

    def request(uid):
        return SimpleNamespace(state=SimpleNamespace(uid=uid))

    with sqlite3.connect(database) as conn:
        conn.execute("UPDATE reminders SET next_run_utc_ts=3000 WHERE id=24")

    own = asyncio.run(scope["api_reminder_audit"](24, request(10)))
    data = json.loads(own.body)
    assert own.status_code == 200
    assert own.headers["cache-control"] == "no-store"
    assert data["ok"] and len(data["items"]) == 1
    foreign = asyncio.run(scope["api_reminder_audit"](24, request(20)))
    assert foreign.status_code == 404
    assert json.loads(foreign.body)["ok"] is False

"""НП: Предварительное выполнение одного срабатывания без отключения повторов."""
import ast
import asyncio
import sqlite3
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from starlette.responses import JSONResponse

import reminder_schedule_audit as audit


@pytest.fixture()
def api(tmp_path):
    code = (Path(__file__).parent / "dashboard.py").read_text(encoding="utf-8")
    tree = ast.parse(code)
    func = next(
        node for node in tree.body
        if isinstance(node, ast.AsyncFunctionDef)
        and node.name == "api_reminder_precomplete"
    )
    func.decorator_list = []
    db = tmp_path / "reminders.db"
    with sqlite3.connect(db) as con:
        con.execute(
            "CREATE TABLE reminders("
            "id INTEGER PRIMARY KEY, user_id INTEGER, kind TEXT, "
            "weekday_time_hhmm TEXT, interval_seconds INTEGER, "
            "next_run_utc_ts INTEGER NOT NULL, enabled INTEGER NOT NULL, "
            "escalate_count INTEGER NOT NULL DEFAULT 0, "
            "pause_until_utc_ts INTEGER, precompleted_due_ts INTEGER)"
        )
        con.execute(
            "CREATE TABLE reminder_delivery_attempts("
            "reminder_id INTEGER, scheduled_ts INTEGER, state TEXT)"
        )
        audit.install(con)
    woken = []
    ns = {
        "Request": object,
        "_RemPrecompleteBody": object,
        "ADMIN_USER_ID_FOR_REMINDERS": 10,
        "DB_PATH": str(db),
        "sqlite3": sqlite3,
        "time": time,
        "JSONResponse": JSONResponse,
        "_rem_audit": audit,
        "_wake_bot": lambda: woken.append("wake"),
        "_compute_skip_ts": lambda kind, spec, interval, due: (
            (False, "unsupported") if kind in ("geo", "cron")
            else (True, int(due) + (
                int(interval) if kind == "every" else 604800
            ))
        ),
        "ENABLED_ACTIVE": 1,
        "ENABLED_PAUSED": 2,
        "ENABLED_DISABLED": 0,
    }
    exec(compile(ast.Module(body=[func], type_ignores=[]), str(db), "exec"), ns)
    return db, ns["api_reminder_precomplete"], woken


def add(db, *, id=7, user=10, kind="weekly", due=None, enabled=1, interval=None):
    due = due if due is not None else int(time.time()) + 604800
    with sqlite3.connect(db) as con:
        con.execute(
            "INSERT INTO reminders (id,user_id,kind,weekday_time_hhmm,"
            "interval_seconds,next_run_utc_ts,enabled) VALUES(?,?,?,?,?,?,?)",
            (id, user, kind, "5|10:00", interval, due, enabled),
        )
    return due


def read(db, id=7):
    with sqlite3.connect(db) as con:
        return con.execute(
            "SELECT next_run_utc_ts,enabled,precompleted_due_ts "
            "FROM reminders WHERE id=?", (id,),
        ).fetchone()


def run(fn, *, checked, due, prev=None, user=10, id=7):
    body = SimpleNamespace(
        completed=checked, expected_next_run_utc_ts=due,
        expected_precompleted_due_ts=prev,
    )
    request = SimpleNamespace(state=SimpleNamespace(uid=user))
    return asyncio.run(fn(id, body, request))


def assert_conflict(response, status=409):
    assert isinstance(response, JSONResponse)
    assert response.status_code == status


def test_once_complete_before_deadline_then_undo(api):
    db, fn, wakes = api
    due = add(db, kind="once")
    result = run(fn, checked=True, due=due)
    assert result["ok"] and result["precompleted_due_ts"] == due
    assert read(db) == (due, 0, due)
    restored = run(fn, checked=False, due=due, prev=due)
    assert restored["ok"] and restored["precompleted_due_ts"] is None
    assert read(db) == (due, 1, None)
    assert wakes == ["wake", "wake"]


@pytest.mark.parametrize("kind,interval", [
    ("weekly", None), ("weekdays", None), ("monthly", None),
    ("yearly", None), ("multi_weekly", None), ("every", 120),
])
def test_recurring_complete_only_nearest_occurrence(api, kind, interval):
    db, fn, wakes = api
    due = add(db, kind=kind, interval=interval)
    delta = interval or 604800
    result = run(fn, checked=True, due=due)
    assert result == {
        "ok": True,
        "completed": True,
        "next_run": due + delta,
        "precompleted_due_ts": due,
    }
    assert read(db) == (due + delta, 1, due)
    assert wakes == ["wake"]
    uncheck = run(fn, checked=False, due=due + delta, prev=due)
    assert uncheck["ok"]
    assert read(db) == (due, 1, None)


def test_completion_and_undo_logged_without_text(api):
    db, fn, _ = api
    due = add(db)
    run(fn, checked=True, due=due)
    run(fn, checked=False, due=due + 604800, prev=due)
    with sqlite3.connect(db) as con:
        history = con.execute(
            "SELECT action, old_next_run_utc_ts, new_next_run_utc_ts "
            "FROM reminder_schedule_audit ORDER BY id"
        ).fetchall()
    assert history == [
        ("precomplete", due, due + 604800),
        ("undo_precomplete", due + 604800, due),
    ]


def test_other_user_cannot_complete(api):
    db, fn, wakes = api
    due = add(db, user=20)
    assert_conflict(run(fn, checked=True, due=due), status=404)
    assert read(db) == (due, 1, None)
    assert wakes == []


def test_overdue_cannot_be_precompleted(api):
    db, fn, _ = api
    due = add(db, due=int(time.time()) - 3)
    assert_conflict(run(fn, checked=True, due=due))
    assert read(db) == (due, 1, None)


def test_paused_cannot_be_precompleted(api):
    db, fn, _ = api
    due = add(db, enabled=2)
    assert_conflict(run(fn, checked=True, due=due))
    assert read(db) == (due, 2, None)


def test_delivery_already_claimed_is_never_suppressed(api):
    db, fn, _ = api
    due = add(db)
    with sqlite3.connect(db) as con:
        con.execute(
            "INSERT INTO reminder_delivery_attempts VALUES(?,?,?)",
            (7, due, "sending"),
        )
    assert_conflict(run(fn, checked=True, due=due))
    assert read(db) == (due, 1, None)


def test_double_click_cannot_skip_two_periods(api):
    db, fn, wakes = api
    due = add(db)
    run(fn, checked=True, due=due)
    assert_conflict(run(fn, checked=True, due=due))
    assert read(db) == (due + 604800, 1, due)
    assert wakes == ["wake"]


def test_stale_client_cannot_restore_outdated_schedule(api):
    db, fn, _ = api
    due = add(db)
    run(fn, checked=True, due=due)
    assert_conflict(run(fn, checked=False, due=due, prev=due))
    with sqlite3.connect(db) as con:
        con.execute(
            "UPDATE reminders SET next_run_utc_ts=? WHERE id=7",
            (due + 604800 * 2,),
        )
    assert_conflict(run(fn, checked=False, due=due + 604800 * 2, prev=due))
    assert read(db) == (due + 604800 * 2, 1, due)


def test_expired_mark_cannot_be_undone(api):
    db, fn, wakes = api
    due = add(db)
    run(fn, checked=True, due=due)
    with sqlite3.connect(db) as con:
        con.execute(
            "UPDATE reminders SET precompleted_due_ts=? WHERE id=7",
            (int(time.time()) - 1,),
        )
    assert_conflict(run(fn, checked=False, due=due + 604800,
                        prev=int(time.time()) - 1))
    assert wakes == ["wake"]


def test_cron_not_silently_marked_as_completed(api):
    db, fn, _ = api
    due = add(db, kind="cron")
    assert_conflict(run(fn, checked=True, due=due))
    assert read(db) == (due, 1, None)

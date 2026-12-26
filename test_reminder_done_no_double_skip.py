"""НП: Регрессия — «Готово» не пропускает следующий цикл повторов после доставки."""
import ast
import asyncio
import sqlite3
import time
from pathlib import Path
from types import SimpleNamespace

import pytest


@pytest.fixture()
def reminder_done_api(tmp_path):
    source = (Path(__file__).parent / "dashboard.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    keep = {"api_reminder_done", "api_reminder_skip"}
    funcs = []
    for node in tree.body:
        if isinstance(node, ast.AsyncFunctionDef) and node.name in keep:
            node.decorator_list = []
            funcs.append(node)
    assert {node.name for node in funcs} == keep

    db_path = tmp_path / "reminders.sqlite"
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "CREATE TABLE reminders ("
            "id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, "
            "kind TEXT NOT NULL, weekday_time_hhmm TEXT, interval_seconds INTEGER, "
            "next_run_utc_ts INTEGER NOT NULL, enabled INTEGER NOT NULL, "
            "escalate_count INTEGER NOT NULL DEFAULT 0, "
            "precompleted_due_ts INTEGER)"
        )
    cleanup = []
    skip_calls = []

    def skip(kind, spec, interval, current):
        skip_calls.append((kind, int(current)))
        return True, int(current) + 604800

    import reminder_schedule_audit as _audit
    scope = {
        "_rem_audit": _audit,
        "app": SimpleNamespace(post=lambda *args, **kwargs: (lambda fn: fn)),
        "sqlite3": sqlite3,
        "DB_PATH": str(db_path),
        "time": time,
        "asyncio": asyncio,
        "_compute_skip_ts": skip,
        "_SKIP_CALENDAR_KINDS": {
            "weekly", "monthly", "yearly", "weekdays", "multi_weekly"
        },
        "_tg_cleanup_rem_msgs": lambda rid: cleanup.append(rid) or 1,
        "ENABLED_ACTIVE": 1,
        "ENABLED_PAUSED": 2,
        "ENABLED_DISABLED": 0,
        "ADMIN_USER_ID_FOR_REMINDERS": 10,
        "Request": object,
    }
    exec(compile(ast.Module(body=funcs, type_ignores=[]), str(db_path), "exec"), scope)
    return scope, db_path, cleanup, skip_calls


def add(path, rid, *, kind="weekly", due=None, user=10, enabled=1, interval=None):
    if due is None:
        due = int(time.time()) + 7 * 86400
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO reminders (id,user_id,kind,weekday_time_hhmm,"
            "interval_seconds,next_run_utc_ts,enabled,escalate_count)"
            "VALUES (?,?,?,?,?,?,?,3)",
            (rid, user, kind, "6|16:00", interval, due, enabled),
        )
    return due


def read(path, rid):
    with sqlite3.connect(path) as conn:
        return conn.execute(
            "SELECT next_run_utc_ts,enabled,escalate_count "
            "FROM reminders WHERE id=?", (rid,)
        ).fetchone()


def request(user=10):
    return SimpleNamespace(state=SimpleNamespace(uid=user))


@pytest.mark.parametrize("kind", ["weekly", "monthly", "yearly", "multi_weekly", "weekdays"])
def test_done_preserves_future_occurrence_after_delivery(reminder_done_api, kind):
    scope, path, cleanup, skipped = reminder_done_api
    due = add(path, 24, kind=kind)
    result = asyncio.run(scope["api_reminder_done"](24, request()))
    assert result == {"ok": True, "next_run": due, "removed": 1}
    assert read(path, 24) == (due, 1, 0)
    assert cleanup == [24]
    assert skipped == []


def test_done_is_idempotent_for_already_advanced_recurring(reminder_done_api):
    scope, path, cleanup, skipped = reminder_done_api
    due = add(path, 24)
    for _ in range(2):
        assert asyncio.run(scope["api_reminder_done"](24, request()))["ok"]
    assert read(path, 24)[0] == due
    assert skipped == []


def test_skip_explicitly_advances_future_weekly(reminder_done_api):
    scope, path, cleanup, skipped = reminder_done_api
    due = add(path, 24)
    response = asyncio.run(scope["api_reminder_skip"](24, request()))
    assert response == {"ok": True, "next_run": due + 604800}
    assert read(path, 24)[0] == due + 604800
    assert skipped == [("weekly", due)]
    assert cleanup == []


def test_done_does_not_leave_overdue_recurring_active(reminder_done_api):
    scope, path, cleanup, skipped = reminder_done_api
    due = add(path, 24, due=int(time.time()) - 120)
    result = asyncio.run(scope["api_reminder_done"](24, request()))
    assert result["ok"]
    assert result["next_run"] == due + 604800
    assert read(path, 24)[0] == due + 604800
    assert skipped == [("weekly", due)]


def test_every_confirmation_still_schedules_from_now(reminder_done_api):
    scope, path, cleanup, skipped = reminder_done_api
    due = add(path, 24, kind="every", interval=600)
    before = int(time.time())
    result = asyncio.run(scope["api_reminder_done"](24, request()))
    after = int(time.time())
    assert result["ok"]
    assert before + 600 <= result["next_run"] <= after + 600
    assert result["next_run"] != due


def test_once_is_disabled_without_changing_original_due(reminder_done_api):
    scope, path, cleanup, skipped = reminder_done_api
    due = add(path, 24, kind="once")
    result = asyncio.run(scope["api_reminder_done"](24, request()))
    assert result["ok"] and result["next_run"] is None
    assert read(path, 24) == (due, 0, 0)
    assert cleanup == [24]


def test_other_user_cannot_change_reminder(reminder_done_api):
    scope, path, cleanup, skipped = reminder_done_api
    due = add(path, 24, user=20)
    result = asyncio.run(scope["api_reminder_done"](24, request(10)))
    assert result["ok"] is False
    assert read(path, 24) == (due, 1, 3)
    assert cleanup == []


def test_concurrent_change_refuses_to_overwrite_next_run(reminder_done_api):
    scope, path, cleanup, skipped = reminder_done_api
    due = add(path, 24, due=int(time.time()) - 120)

    def concurrent_skip(kind, spec, interval, current):
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE reminders SET next_run_utc_ts=? WHERE id=24", (due + 1200,))
        return True, due + 604800

    scope["_compute_skip_ts"] = concurrent_skip
    result = asyncio.run(scope["api_reminder_done"](24, request()))
    assert result["ok"] is False
    assert read(path, 24)[0] == due + 1200
    assert cleanup == []


def test_skip_guard_rejects_repeated_request_for_same_occurrence(reminder_done_api):
    scope, path, _, skipped = reminder_done_api
    due = add(path, 24)
    assert asyncio.run(scope["api_reminder_skip"](24, request(), due))["ok"]
    second = asyncio.run(scope["api_reminder_skip"](24, request(), due))
    assert not second["ok"] and second["conflict"]
    assert read(path, 24)[0] == due + 604800
    assert skipped == [("weekly", due)]


def test_skip_guard_does_not_resume_a_paused_reminder_or_cancel_precompletion(reminder_done_api):
    scope, path, _, skipped = reminder_done_api
    due = add(path, 24, enabled=2)
    result = asyncio.run(scope["api_reminder_skip"](24, request(), due))
    assert not result["ok"] and result["conflict"]
    assert read(path, 24)[:2] == (due, 2)
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE reminders SET enabled=1,precompleted_due_ts=? WHERE id=24", (due,))
    result = asyncio.run(scope["api_reminder_skip"](24, request(), due))
    assert not result["ok"] and result["conflict"] and not skipped

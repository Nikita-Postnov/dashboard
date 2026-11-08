"""Изолированная проверка HTTP-обработчиков паузы MiniApp на временной SQLite."""
import ast
import asyncio
import json
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest


@pytest.fixture()
def pause_api(tmp_path):
    source = (Path(__file__).parent / "dashboard.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    keep = {"_rem_local_to_utc_ts", "api_reminders_pause", "api_reminders_resume"}
    nodes = []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in keep:
            node.decorator_list = []
            nodes.append(node)
    assert len(nodes) == len(keep)
    db_path = tmp_path / "reminders.sqlite"
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "CREATE TABLE reminders (id INTEGER PRIMARY KEY, user_id INTEGER, "
            "enabled INTEGER, next_run_utc_ts INTEGER, pause_until_utc_ts INTEGER)"
        )
        conn.execute(
            "INSERT INTO reminders VALUES (42, 10, 1, ?, NULL)",
            (int(time.time()) + 120,),
        )
        conn.execute(
            "INSERT INTO reminders VALUES (43, 20, 1, ?, NULL)",
            (int(time.time()) + 120,),
        )
    import reminder_schedule_audit as _audit
    scope = {
        "_rem_audit": _audit,
        "app": SimpleNamespace(post=lambda *args, **kwargs: (lambda f: f)),
        "sqlite3": sqlite3,
        "DB_PATH": str(db_path),
        "ENABLED_ACTIVE": 1,
        "ENABLED_PAUSED": 0,
        "time": time,
        "_json": json,
        "_rem_dt": datetime,
        "_rem_tz": timezone,
        "ADMIN_USER_ID_FOR_REMINDERS": 1,
        "Request": object,
    }
    scope["ENABLED_PAUSED"] = 2
    exec(compile(ast.Module(body=nodes, type_ignores=[]), str(db_path), "exec"), scope)
    return scope, db_path


class FakeRequest:
    def __init__(self, uid, payload=None):
        self.state = SimpleNamespace(uid=uid)
        self.payload = payload

    async def body(self):
        return json.dumps(self.payload).encode() if self.payload is not None else b""


def _row(path, rid):
    with sqlite3.connect(path) as conn:
        return conn.execute(
            "SELECT enabled, next_run_utc_ts, pause_until_utc_ts "
            "FROM reminders WHERE id=?", (rid,)
        ).fetchone()


def test_pause_until_saves_deadline_and_ownership(pause_api):
    scope, path = pause_api
    target = datetime.now(timezone(timedelta(hours=3))) + timedelta(days=3)
    until = target.strftime("%Y-%m-%dT%H:%M")
    expected = scope["_rem_local_to_utc_ts"](until)
    result = asyncio.run(scope["api_reminders_pause"](42, FakeRequest(10, {"until": until})))
    assert result == {"ok": True, "pause_until_utc_ts": expected}
    assert _row(path, 42)[0] == 2 and _row(path, 42)[2] == expected
    denied = asyncio.run(scope["api_reminders_pause"](43, FakeRequest(10, {"until": until})))
    assert not denied["ok"]
    assert _row(path, 43)[0] == 1


def test_legacy_pause_remains_indefinite(pause_api):
    scope, path = pause_api
    result = asyncio.run(scope["api_reminders_pause"](42, FakeRequest(10)))
    assert result["ok"] and result["pause_until_utc_ts"] is None
    assert _row(path, 42)[0] == 2 and _row(path, 42)[2] is None


def test_reject_past_and_invalid_dates_without_writing(pause_api):
    scope, path = pause_api
    for value in ("2000-01-01T09:00", "2026-02-31T09:00", "not a date"):
        result = asyncio.run(scope["api_reminders_pause"](42, FakeRequest(10, {"until": value})))
        assert result["ok"] is False
        assert _row(path, 42)[0] == 1


def test_manual_resume_clears_pause_expiration(pause_api):
    scope, path = pause_api
    future = (datetime.now(timezone(timedelta(hours=3))) + timedelta(days=4))
    until = future.strftime("%Y-%m-%dT%H:%M")
    asyncio.run(scope["api_reminders_pause"](42, FakeRequest(10, {"until": until})))
    response = asyncio.run(scope["api_reminders_resume"](42, FakeRequest(10)))
    assert response["ok"]
    assert _row(path, 42)[0] == 1 and _row(path, 42)[2] is None

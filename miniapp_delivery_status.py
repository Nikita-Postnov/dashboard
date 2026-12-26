"""Read-only, account-scoped reminder delivery evidence for MiniApp.

Telegram 'sent' means accepted by the Telegram API, not read by a device.
VK may delete its delivery rows on completion, so absence is never failure.
"""
from __future__ import annotations

import asyncio
from contextlib import closing
import re
import sqlite3
import time
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse

_ERROR_TYPE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,63}$")


def read_delivery(db_path, uid: int, limit: int = 15, reminder_id: int | None = None) -> dict:
    """No schema changes, network calls, retries, or message mutations."""
    target = Path(db_path)
    if not target.is_file():
        raise sqlite3.OperationalError("reminder database unavailable")
    limit = max(1, min(40, int(limit)))
    if reminder_id is not None and (type(reminder_id) is not int or reminder_id <= 0):
        raise ValueError("invalid reminder id")
    with closing(sqlite3.connect(
        f"file:{target.as_posix()}?mode=ro", uri=True, timeout=3
    )) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA query_only=ON")
        tables = {r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' "
            "AND name IN ('reminders','reminder_delivery_attempts','rem_vk_msgs')"
        )}
        if not {"reminders", "reminder_delivery_attempts"} <= tables:
            raise sqlite3.OperationalError("delivery journal unavailable")
        vk_sql = (
            "EXISTS(SELECT 1 FROM rem_vk_msgs v "
            "WHERE v.rem_id=a.reminder_id "
            "AND v.ts >= a.created_ts-30 "
            "AND v.ts <= COALESCE(a.completed_ts,a.created_ts+120)+120)"
            if "rem_vk_msgs" in tables else "0"
        )
        rows = conn.execute(
            "SELECT a.reminder_id, a.scheduled_ts, a.state, a.created_ts, "
            "a.completed_ts, a.error_type, r.text, r.vk_peer_id, "
            f"{vk_sql} AS vk_recorded "
            "FROM reminder_delivery_attempts a "
            "JOIN reminders r ON r.id=a.reminder_id "
            "WHERE r.user_id=? AND (? IS NULL OR a.reminder_id=?) "
            "ORDER BY a.created_ts DESC, a.id DESC LIMIT ?",
            (int(uid), reminder_id, reminder_id, limit),
        ).fetchall()

    items = []
    for row in rows:
        state = row["state"]
        if state not in ("sending", "sent", "failed", "uncertain"):
            state = "uncertain"
        vk_status = ("not_configured" if not row["vk_peer_id"]
                     else "recorded" if row["vk_recorded"] else "unknown")
        error = row["error_type"] or ""
        items.append({
            "id": int(row["reminder_id"]),
            "text": str(row["text"] or "")[:160],
            "scheduled_ts": int(row["scheduled_ts"]),
            "attempted_ts": int(row["created_ts"]),
            "completed_ts": row["completed_ts"],
            "telegram": state,
            "vk": vk_status,
            "error_type": error if _ERROR_TYPE.fullmatch(error) else None,
        })
    return {"ok": True, "items": items, "checked_at": int(time.time()),
            "scope": "existing_reminders_only"}


def register(app, db_path):
    @app.get("/api/delivery/reminders")
    async def api_reminder_delivery(request: Request, limit: int = 15, reminder_id: int | None = None):
        uid = getattr(request.state, "uid", None)
        if type(uid) is not int or uid <= 0:
            return JSONResponse({"ok": False, "error": "unauthorized"},
                                status_code=403,
                                headers={"Cache-Control": "no-store"})
        if reminder_id is not None and reminder_id <= 0:
            return JSONResponse({"ok": False, "error": "invalid_reminder_id"}, status_code=422, headers={"Cache-Control": "no-store"})
        try:
            data = await asyncio.to_thread(read_delivery, db_path, uid, limit, reminder_id)
        except (sqlite3.Error, OSError, ValueError):
            return JSONResponse(
                {"ok": False, "error": "delivery_log_unavailable"},
                status_code=503,
                headers={"Cache-Control": "no-store"},
            )
        return JSONResponse(data, headers={"Cache-Control": "no-store"})

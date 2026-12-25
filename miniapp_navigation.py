"""Account-scoped navigation preferences and lightweight aggregate counters."""
import asyncio
import sqlite3
import time
from contextlib import closing
from pathlib import Path
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

PIN_LIMIT = 12
DEFAULT_PINS = ["today", "reminders", "todos", "calendar"]


def register(app, env):
    def uid_for(request):
        uid = getattr(request.state, "uid", None)
        if type(uid) is not int or uid <= 0 or not env["_gate_uid_ok"](uid):
            raise HTTPException(403, "Нет подтверждённого пользователя")
        return uid

    def current(uid):
        data = env["_read_json"](env["_UI_PREFS_PATH"])
        user = data.get(str(uid), {}) if isinstance(data, dict) else {}
        value = user.get("navigation", {}) if isinstance(user, dict) else {}
        value = value if isinstance(value, dict) else {}
        revision = value.get("revision")
        pins = value.get("pins")
        allowed = env["_HIDEABLE_TABS"] | {"today", "system", "android-telegram"}
        if (type(revision) is not int or revision < 1 or not isinstance(pins, list)
                or len(pins) > PIN_LIMIT or any(not isinstance(p, str) or p not in allowed for p in pins)
                or len(set(pins)) != len(pins)):
            return {"pins": DEFAULT_PINS[:], "revision": 0}
        return {"pins": pins[:], "revision": revision}

    def response(data, status=200):
        return JSONResponse(data, status_code=status, headers={"Cache-Control": "no-store"})

    @app.get("/api/ui_prefs/navigation")
    async def get_navigation(request: Request):
        uid = uid_for(request)
        return response({"ok": True, **current(uid)})

    @app.put("/api/ui_prefs/navigation")
    async def put_navigation(body: dict, request: Request):
        uid = uid_for(request)
        pins, revision = body.get("pins"), body.get("revision")
        allowed = env["_HIDEABLE_TABS"] | {"today", "system", "android-telegram"}
        if (set(body) != {"pins", "revision"} or type(revision) is not int or revision < 0
                or not isinstance(pins, list) or len(pins) > PIN_LIMIT
                or any(not isinstance(p, str) or p not in allowed for p in pins)
                or len(set(pins)) != len(pins)):
            raise HTTPException(422, "Некорректный набор закреплений")
        previous = current(uid)
        if revision != previous["revision"]:
            return response({"ok": False, "current": previous}, 409)
        if previous["revision"] and pins == previous["pins"]:
            return response({"ok": True, **previous})
        value = {"pins": pins, "revision": revision + 1}
        # Existing atomic JSON preference writer; no await between read and write.
        env["_ui_prefs_update"](uid, "navigation", value)
        return response({"ok": True, **value})

    @app.get("/api/ui_prefs/navigation-counts")
    async def get_navigation_counts(request: Request):
        uid = uid_for(request)
        counts = {}
        # Return only counts, not texts, titles, IDs or other records.
        try:
            data = env["_read_json"](env["_TODOS_PATH"])
            if isinstance(data, dict):
                items = data.get(str(uid))
                if not isinstance(items, dict):
                    items = env["_todos_container"](data, uid) if uid == env["_ADMIN_USER_ID"] else {}
                counts["todos"] = sum(1 for rows in items.values() if isinstance(rows, list)
                                      for item in rows if isinstance(item, dict) and not item.get("done"))
        except Exception:
            pass
        try:
            if "_inbox_notes" in env:
                counts["inbox"] = len(env["_inbox_notes"](uid))
        except Exception:
            pass
        def overdue():
            uri = Path(env["DB_PATH"]).resolve().as_uri() + "?mode=ro"
            with closing(sqlite3.connect(uri, uri=True, timeout=3)) as db:
                return db.execute(
                    "SELECT count(*) FROM reminders WHERE user_id=? AND enabled=? AND next_run_utc_ts>0 AND next_run_utc_ts<?",
                    (uid, env["ENABLED_ACTIVE"], int(time.time()))).fetchone()[0]
        try:
            counts["reminders"] = await asyncio.to_thread(overdue)
        except (sqlite3.Error, OSError):
            pass
        try:
            ok, data = await env["_shared_call"](env["_shared"]().lists_for, uid)
            if ok and isinstance(data.get("lists"), list):
                counts["shared"] = sum(max(0, item["open"]) for item in data["lists"]
                                       if item.get("kind") == "shop" and type(item.get("open")) is int)
        except Exception:
            pass
        return response({"ok": True, "counts": counts})

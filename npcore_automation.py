"""Opt-in owner schedules. Only numerical summaries enter the private journal."""
import asyncio
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import json
import logging
import os
from pathlib import Path
import re
import sqlite3
import stat
import time
import task_fields
from types import SimpleNamespace

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

import android_app_api as android
import android_telegram_access as access
from npcore_assistant import body_json

MSK = timezone(timedelta(hours=3))
KINDS = ("daily", "weekly", "overdue")
LIMIT = 60


def defaults():
    return {"daily": {"enabled": False, "time": "08:00"},
            "weekly": {"enabled": False, "time": "09:00", "weekday": 0},
            "overdue": {"enabled": False, "time": "18:00"}}


def normalize(value):
    if type(value) is not dict or set(value) != set(KINDS):
        raise ValueError()
    clean = {}
    for kind in KINDS:
        row = value[kind]
        keys = {"enabled", "time"} | ({"weekday"} if kind == "weekly" else set())
        if type(row) is not dict or set(row) != keys or type(row["enabled"]) is not bool:
            raise ValueError()
        if type(row["time"]) is not str or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", row["time"]):
            raise ValueError()
        if kind == "weekly" and (type(row["weekday"]) is not int or not 0 <= row["weekday"] <= 6):
            raise ValueError()
        clean[kind] = dict(row)
    return clean


def due_slots(rules, now):
    dt = datetime.fromtimestamp(now, MSK)
    for kind in KINDS:
        row = rules[kind]
        if not row["enabled"] or dt.strftime("%H:%M") < row["time"]:
            continue
        if kind == "weekly":
            if dt.weekday() != row["weekday"]:
                continue
            iso = dt.isocalendar()
            yield kind, f"{iso.year}-W{iso.week:02d}"
        else:
            yield kind, dt.date().isoformat()


def counts(tasks, reminders, now, kind):
    if not isinstance(tasks, list) or not isinstance(reminders, list):
        raise ValueError()
    dt = datetime.fromtimestamp(now, MSK)
    end = int((dt.replace(hour=0, minute=0, second=0, microsecond=0)
               + timedelta(days=7 if kind == "weekly" else 1)).timestamp())
    opened = [dict(x, deadline_at=task_fields.timestamp(x.get("deadline_at"))) for x in tasks if isinstance(x, dict) and not x.get("done")]
    overdue = sum(type(x.get("deadline_at")) is int and x["deadline_at"] < now for x in opened)
    result = {"overdue": overdue}
    if kind != "overdue":
        result.update(open=len(opened), high_priority=sum(x.get("priority") == "high" for x in opened),
                      task_deadlines=sum(type(x.get("deadline_at")) is int and now <= x["deadline_at"] < end for x in opened),
                      reminders_due=sum(isinstance(x, dict) and x.get("status") == "active"
                                        and type(x.get("next_run_utc_ts")) is int and x["next_run_utc_ts"] < end for x in reminders))
    return result


class Store:
    def __init__(self, path, owner):
        self.path = Path(path)
        self.owner = int(owner)

    @contextmanager
    def db(self, create=False):
        if not create and not self.path.exists() and not self.path.is_symlink():
            yield None
            return
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        st = self.path.parent.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
            raise OSError("Unsafe automation directory")
        fd = os.open(self.path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
                raise OSError("Unsafe automation database")
        finally:
            os.close(fd)
        conn = sqlite3.connect(self.path, timeout=5)
        try:
            with conn:
                conn.execute("CREATE TABLE IF NOT EXISTS settings(owner INTEGER PRIMARY KEY, version INTEGER NOT NULL, rules TEXT NOT NULL)")
                conn.execute("CREATE TABLE IF NOT EXISTS events(owner INTEGER, kind TEXT, slot TEXT, created INTEGER, counts TEXT, PRIMARY KEY(owner,kind,slot))")
                yield conn
        finally:
            conn.close()

    def config(self, conn):
        row = conn.execute("SELECT version,rules FROM settings WHERE owner=?", (self.owner,)).fetchone() if conn else None
        return {"version": int(row[0]), "rules": normalize(json.loads(row[1]))} if row else {"version": 0, "rules": defaults()}

    def state(self):
        with self.db() as conn:
            result = self.config(conn)
            result["events"] = [{"kind": k, "slot": s, "created": t, "counts": json.loads(c)}
                                for k, s, t, c in conn.execute(
                                    "SELECT kind,slot,created,counts FROM events WHERE owner=? ORDER BY created DESC,kind LIMIT ?",
                                    (self.owner, LIMIT))] if conn else []
            return result

    def save(self, version, rules):
        rules = normalize(rules)
        if type(version) is not int or version < 0:
            raise ValueError()
        with self.db(create=True) as conn:
            conn.execute("BEGIN IMMEDIATE")
            current = self.config(conn)
            if current["version"] != version:
                return False
            conn.execute("INSERT INTO settings VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET version=excluded.version,rules=excluded.rules",
                         (self.owner, version+1, json.dumps(rules, separators=(",", ":"))))
            return True

    def pending(self, now):
        with self.db() as conn:
            config = self.config(conn)
            if conn is None:
                return config, []
            slots = [(kind, slot) for kind, slot in due_slots(config["rules"], now)
                     if not conn.execute("SELECT 1 FROM events WHERE owner=? AND kind=? AND slot=?",
                                         (self.owner, kind, slot)).fetchone()]
            return config, slots

    def publish(self, version, slot, kind, now, value):
        with self.db() as conn:
            if conn is None:
                return False
            conn.execute("BEGIN IMMEDIATE")
            config = self.config(conn)
            if config["version"] != version or (kind, slot) not in set(due_slots(config["rules"], now)):
                return False
            inserted = conn.execute("INSERT OR IGNORE INTO events VALUES(?,?,?,?,?)",
                                    (self.owner, kind, slot, now, json.dumps(value, separators=(",", ":")))).rowcount
            conn.execute("DELETE FROM events WHERE owner=? AND rowid NOT IN "
                         "(SELECT rowid FROM events WHERE owner=? ORDER BY created DESC,rowid DESC LIMIT ?)",
                         (self.owner, self.owner, LIMIT))
            return inserted == 1


def store_for(ns, owner):
    return Store(Path(ns["_NOTES_PATH"]).parent / ".npcore-automation" / "rules.sqlite3", owner)


async def run_due(ns, now=None):
    owner = ns["_ADMIN_USER_ID"]
    if not android.owner_allowed(ns, owner):
        return 0
    now = int(time.time()) if now is None else now
    store = store_for(ns, owner)
    config, slots = await asyncio.to_thread(store.pending, now)
    if not slots:
        return 0
    request = SimpleNamespace(state=SimpleNamespace(uid=owner))
    variable = ns["_REQ_UID"]
    reset = variable.set(owner)
    try:
        tasks = await ns["api_todos"](request=request)
        reminders = await ns["api_reminders_list"](request=request) if any(k != "overdue" for k, _ in slots) else {"items": []}
        if not isinstance(reminders, dict):
            raise ValueError()
        if not android.owner_allowed(ns, owner):
            return 0
        total = 0
        for kind, slot in slots:
            data = counts(tasks, reminders["items"], now, kind)
            total += await asyncio.to_thread(store.publish, config["version"], slot, kind, now, data)
        return total
    finally:
        variable.reset(reset)


def register(app, ns):
    @app.post("/api/android/assistant/automation")
    async def automation(request: Request):
        owner = await access.require_owner(request, ns)
        body = await body_json(request, 4096)
        store = store_for(ns, owner)
        try:
            if body == {"op": "get"}:
                result = await asyncio.to_thread(store.state)
            elif type(body) is dict and set(body) == {"op", "version", "rules"} and body["op"] == "save":
                rules = normalize(body["rules"])
                if await access.require_owner(request, ns) != owner:
                    raise HTTPException(403, "Только для владельца")
                saved = await asyncio.to_thread(store.save, body["version"], rules)
                if not saved:
                    return JSONResponse({"ok": False, "conflict": True}, status_code=409, headers={"Cache-Control": "no-store"})
                result = await asyncio.to_thread(store.state)
            else:
                raise ValueError()
            if await access.require_owner(request, ns) != owner:
                raise HTTPException(403, "Только для владельца")
            return JSONResponse(result, headers={"Cache-Control": "no-store"})
        except (ValueError, TypeError):
            raise HTTPException(422, "Некорректное расписание") from None
        except (OSError, sqlite3.Error):
            raise HTTPException(503, "Журнал временно недоступен") from None

    task = None

    async def loop():
        while True:
            try:
                await run_due(ns)
            except Exception:
                logging.getLogger("npcore.automation").warning("Scheduled summary failed")
            await asyncio.sleep(60)

    @app.on_event("startup")
    async def start():
        nonlocal task
        if task is None or task.done():
            task = asyncio.create_task(loop())

    @app.on_event("shutdown")
    async def stop():
        nonlocal task
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            task = None

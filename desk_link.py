"""Paired desktop companion (Nicholas.py): upcoming personal reminders and «Готово».

The desktop program never sees Telegram launch data. MiniApp issues a one-time
code (10 minutes); the program exchanges it for its own revocable token. Only
SHA-256 hashes of codes and tokens are stored. A token reads the owner's active
timed reminders for the next 36 hours and can mark one of them done through the
same handler as MiniApp; nothing else is reachable with it.
"""
from __future__ import annotations

import hashlib
import re
import secrets
import sqlite3
import threading
import time
from contextlib import closing, contextmanager
from pathlib import Path
from types import SimpleNamespace

from fastapi import HTTPException, Request

PAIR_TTL = 600
TOKEN_TTL = 365 * 86400
MAX_DEVICES = 5
AHEAD = 36 * 3600          # how far ahead the desktop caches reminders
BEHIND = 3600              # still-active reminders that are a little overdue (escalation)
MAX_ITEMS = 100
TEXT_LEN = 500
NAME_LEN = 40
_DONE = re.compile(r"/api/desk/reminders/[1-9][0-9]{0,17}/done")
_NATIVE = {("POST", "/api/desk/pair"), ("GET", "/api/desk/reminders"), ("POST", "/api/desk/disconnect")}
_SCHEMA = """
CREATE TABLE IF NOT EXISTS desk_codes (
 uid INTEGER PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, expires REAL NOT NULL);
CREATE TABLE IF NOT EXISTS desk_devices (
 id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE,
 name TEXT NOT NULL, created REAL NOT NULL, expires REAL NOT NULL,
 last_seen REAL NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS desk_devices_uid ON desk_devices(uid, revoked);
"""


def native_route(method, path):
    """Routes that authenticate with the desktop token instead of signed launch data."""
    return (method, path) in _NATIVE or (method == "POST" and _DONE.fullmatch(path) is not None)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def clean_name(value):
    if not isinstance(value, str):
        return "Компьютер"
    name = " ".join("".join(ch if ch.isprintable() else " " for ch in value).split())
    return name[:NAME_LEN] or "Компьютер"


_LOCKS: dict[str, threading.Lock] = {}


class Store:
    """desk_link.db next to the MiniApp databases; one lock per file for BEGIN IMMEDIATE."""

    def __init__(self, path):
        self.path = Path(path)
        self._lock = _LOCKS.setdefault(str(self.path), threading.Lock())

    def _connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        c = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        c.row_factory = sqlite3.Row
        return c

    @contextmanager
    def transaction(self):
        with self._lock, closing(self._connect()) as c:
            c.executescript(_SCHEMA)
            c.execute("BEGIN IMMEDIATE")
            try:
                yield c
            except BaseException:
                c.execute("ROLLBACK")
                raise
            c.execute("COMMIT")


def issue(store, uid, now=None):
    now = time.time() if now is None else now
    code = secrets.token_urlsafe(18)
    with store.transaction() as c:
        c.execute("INSERT OR REPLACE INTO desk_codes VALUES(?,?,?)", (uid, digest(code), now + PAIR_TTL))
    return {"code": code, "expires_in": PAIR_TTL}


def pair(store, code, name, allowed, now=None):
    now = time.time() if now is None else now
    if not isinstance(code, str) or not re.fullmatch(r"[A-Za-z0-9_-]{24}", code):
        raise HTTPException(403, "Код недействителен или истёк")
    with store.transaction() as c:
        row = c.execute("SELECT * FROM desk_codes WHERE code_hash=?", (digest(code),)).fetchone()
        if not row or row["expires"] <= now or not allowed(row["uid"]):
            raise HTTPException(403, "Код недействителен или истёк")
        uid = row["uid"]
        c.execute("DELETE FROM desk_codes WHERE uid=?", (uid,))
        live = c.execute("SELECT id FROM desk_devices WHERE uid=? AND revoked=0 AND expires>? "
                         "ORDER BY MAX(last_seen, created) DESC, id DESC", (uid, now)).fetchall()
        for old in live[MAX_DEVICES - 1:]:
            # Several computers are allowed; the least recently used one makes room.
            c.execute("UPDATE desk_devices SET revoked=1 WHERE id=?", (old["id"],))
        token = secrets.token_urlsafe(32)
        c.execute("INSERT INTO desk_devices(uid,token_hash,name,created,expires,last_seen) VALUES(?,?,?,?,?,?)",
                  (uid, digest(token), clean_name(name), now, now + TOKEN_TTL, now))
    return {"ok": True, "token": token, "expires_in": TOKEN_TTL}


def authenticate(c, token, allowed, now):
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        raise HTTPException(401, "Подключи Николаса заново")
    row = c.execute("SELECT * FROM desk_devices WHERE token_hash=?", (digest(token),)).fetchone()
    if not row or row["revoked"] or row["expires"] <= now or not allowed(row["uid"]):
        raise HTTPException(401, "Подключи Николаса заново")
    c.execute("UPDATE desk_devices SET last_seen=? WHERE id=?", (now, row["id"]))
    return row["uid"]


def token_uid(store, token, allowed, now=None):
    now = time.time() if now is None else now
    with store.transaction() as c:
        return authenticate(c, token, allowed, now)


def devices(store, uid, now=None):
    now = time.time() if now is None else now
    with store.transaction() as c:
        rows = c.execute("SELECT id,name,created,last_seen FROM desk_devices WHERE uid=? AND revoked=0 "
                         "AND expires>? ORDER BY id", (uid, now)).fetchall()
    return {"devices": [dict(r) for r in rows]}


def revoke(store, uid, device_id=None):
    with store.transaction() as c:
        if device_id is None:
            c.execute("UPDATE desk_devices SET revoked=1 WHERE uid=?", (uid,))
            c.execute("DELETE FROM desk_codes WHERE uid=?", (uid,))
            return
        if type(device_id) is not int or device_id <= 0:
            raise HTTPException(422, "Неверное устройство")
        c.execute("UPDATE desk_devices SET revoked=1 WHERE uid=? AND id=?", (uid, device_id))


def disconnect(store, token, allowed, now=None):
    now = time.time() if now is None else now
    with store.transaction() as c:
        uid = authenticate(c, token, allowed, now)
        c.execute("UPDATE desk_devices SET revoked=1 WHERE token_hash=? AND uid=?", (digest(token), uid))
    return {"ok": True}


def upcoming(reminders_db, uid, now=None):
    """Active timed reminders of this user only: id, text, kind, due time (UTC seconds)."""
    now = int(time.time() if now is None else now)
    with closing(sqlite3.connect(f"file:{reminders_db}?mode=ro", uri=True, timeout=5)) as c:
        rows = c.execute("SELECT id, text, kind, next_run_utc_ts FROM reminders WHERE user_id=? AND enabled=1 "
                         "AND kind!='geo' AND next_run_utc_ts BETWEEN ? AND ? "
                         "ORDER BY next_run_utc_ts, id LIMIT ?",
                         (uid, now - BEHIND, now + AHEAD, MAX_ITEMS)).fetchall()
    return [{"id": r[0], "text": (r[1] or "")[:TEXT_LEN], "kind": r[2], "ts": int(r[3])} for r in rows]


def install(app, store, reminders_db, get_uid, allowed, mark_done):
    """store/reminders_db — callables, so tests and deployments can point them elsewhere.
    mark_done(rid, request_like) — the MiniApp «done» handler (uses request.state.uid)."""
    import asyncio

    def bearer(request):
        value = request.headers.get("Authorization", "")
        return value[7:] if value.startswith("Bearer ") else ""

    def signed(request):
        uid = get_uid(request)
        if not allowed(uid):
            raise HTTPException(403, "Нет доступа")
        return uid

    @app.get("/api/desk/status")
    async def desk_status(request: Request):
        return {"ok": True, **(await asyncio.to_thread(devices, store(), signed(request)))}

    @app.post("/api/desk/code")
    async def desk_code(request: Request):
        return {"ok": True, **(await asyncio.to_thread(issue, store(), signed(request)))}

    @app.post("/api/desk/revoke")
    async def desk_revoke(request: Request, body: dict | None = None):
        await asyncio.to_thread(revoke, store(), signed(request), (body or {}).get("id"))
        return {"ok": True}

    @app.post("/api/desk/pair")
    async def desk_pair(body: dict):
        return await asyncio.to_thread(pair, store(), body.get("code"), body.get("name"), allowed)

    @app.post("/api/desk/disconnect")
    async def desk_disconnect(request: Request):
        return await asyncio.to_thread(disconnect, store(), bearer(request), allowed)

    @app.get("/api/desk/reminders")
    async def desk_reminders(request: Request):
        uid = await asyncio.to_thread(token_uid, store(), bearer(request), allowed)
        items = await asyncio.to_thread(upcoming, reminders_db(), uid)
        return {"ok": True, "now": int(time.time()), "items": items}

    @app.post("/api/desk/reminders/{rid}/done")
    async def desk_done(rid: int, request: Request):
        uid = await asyncio.to_thread(token_uid, store(), bearer(request), allowed)
        # Same handler as MiniApp: ownership check, once/recurring logic, Telegram cleanup.
        return await mark_done(rid, SimpleNamespace(state=SimpleNamespace(uid=uid)))

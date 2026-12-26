"""Paired desktop companion (Nicholas.py): upcoming personal reminders and «Готово».

The desktop program never sees Telegram launch data. MiniApp issues a one-time
code (10 minutes); the program exchanges it for its own revocable token. Only
SHA-256 hashes of codes and tokens are stored. A token reads the owner's active
timed reminders for the next 36 hours, mark one of them done, and add a note or a
timed reminder typed on the desktop (parsed by the same /api/quick_parse as MiniApp,
saved by the same handlers), and read the current weather at home (the same cached
Open-Meteo answer as the MiniApp widget, so Nicholas can dress for it); nothing else is
reachable with it.
"""
from __future__ import annotations

import hashlib
import re
import secrets
import sqlite3
import threading
import time
from collections import deque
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
QUICK_LEN = 1000           # desktop quick input: one thought, not a document
PARSE_LIMIT = (30, 600)    # AI parses per user per 10 minutes
SAVE_LIMIT = (60, 600)
_DONE = re.compile(r"/api/desk/reminders/[1-9][0-9]{0,17}/done")
_TODO_DONE = re.compile(r"/api/desk/todos/[1-9][0-9]{0,17}/done")
_NATIVE = {("POST", "/api/desk/pair"), ("GET", "/api/desk/reminders"), ("POST", "/api/desk/disconnect"),
           ("POST", "/api/desk/quick/parse"), ("POST", "/api/desk/quick/save"), ("GET", "/api/desk/weather"),
           ("POST", "/api/desk/notes"), ("GET", "/api/desk/todos"), ("POST", "/api/desk/todos"),
           ("POST", "/api/desk/chat"), ("POST", "/api/desk/voice"), ("POST", "/api/desk/translate"),
           ("POST", "/api/desk/windows/interpret"), ("POST", "/api/desk/records/preview"),
           ("POST", "/api/desk/records/delete"), ("GET", "/api/desk/nicholas/update"),
           ("POST", "/api/desk/screenshots/upload"), ("GET", "/api/desk/screenshots/list")}
LEGACY_NOTE_LEN = 20000    # POST /api/desk/notes — для Николаса старой сборки
# What the desktop cannot save itself becomes a note that keeps the meaning.
_AS_NOTE = {"todo": "Задача: ", "shop": "Купить: ", "expense": "Расход: "}
_SCHEMA = """
CREATE TABLE IF NOT EXISTS desk_codes (
 uid INTEGER PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, expires REAL NOT NULL);
CREATE TABLE IF NOT EXISTS desk_devices (
 id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE,
 name TEXT NOT NULL, created REAL NOT NULL, expires REAL NOT NULL,
 last_seen REAL NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS desk_devices_uid ON desk_devices(uid, revoked);
CREATE TABLE IF NOT EXISTS desk_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""


def native_route(method, path):
    """Routes that authenticate with the desktop token instead of signed launch data."""
    return (method, path) in _NATIVE or (method == "POST" and
        (_DONE.fullmatch(path) is not None or _TODO_DONE.fullmatch(path) is not None))


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def clean_name(value):
    if not isinstance(value, str):
        return "Компьютер"
    name = " ".join("".join(ch if ch.isprintable() else " " for ch in value).split())
    return name[:NAME_LEN] or "Компьютер"


_LOCKS: dict[str, threading.Lock] = {}


class Store:
    """desk_link.db next to the MiniApp databases; one lock per file for BEGIN IMMEDIATE.
    legacy — nicholas_desktop.db of the earlier server-only build (desk_reminders): its computers are
    imported once with the same token hashes, so an already paired Nicholas keeps working."""

    def __init__(self, path, legacy=None):
        self.path = Path(path)
        self.legacy = Path(legacy) if legacy else None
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
                self._import_legacy(c)
                yield c
            except BaseException:
                c.execute("ROLLBACK")
                raise
            c.execute("COMMIT")


    def _import_legacy(self, c):
        if self.legacy is None or c.execute("SELECT 1 FROM desk_meta WHERE key='legacy_import'").fetchone():
            return
        rows = []
        if self.legacy.is_file():
            try:
                with closing(sqlite3.connect(f"file:{self.legacy}?mode=ro", uri=True, timeout=5)) as old:
                    rows = old.execute("SELECT uid, digest, name, created FROM devices").fetchall()
            except sqlite3.Error:
                return                                   # retry on the next transaction
        now = time.time()
        for uid, token_hash, name, created in rows:
            if type(uid) is int and isinstance(token_hash, str) and re.fullmatch(r"[0-9a-f]{64}", token_hash):
                c.execute("INSERT OR IGNORE INTO desk_devices(uid,token_hash,name,created,expires,last_seen) "
                          "VALUES(?,?,?,?,?,?)", (uid, token_hash, clean_name(name),
                                                  float(created or now), now + TOKEN_TTL, float(created or now)))
        c.execute("INSERT INTO desk_meta VALUES('legacy_import', ?)", (str(len(rows)),))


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
    """Upcoming reminders plus recent *unacknowledged Telegram deliveries*.

    The bot advances next_run_utc_ts immediately after sending (or disables a
    one-off reminder when escalation is off). Reading only the current schedule
    makes a short-lived reminder disappear between Nicholas's polls. Replay the
    latest sent occurrence (including automatically disabled one-offs) from the delivery
    journal; never replay confirmed/acted-on Telegram messages.
    """
    now = int(time.time() if now is None else now)
    with closing(sqlite3.connect(f"file:{reminders_db}?mode=ro", uri=True, timeout=5)) as c:
        rows = c.execute("SELECT id, text, kind, next_run_utc_ts FROM reminders WHERE user_id=? AND enabled=1 "
                         "AND kind!='geo' AND next_run_utc_ts BETWEEN ? AND ? "
                         "ORDER BY next_run_utc_ts, id LIMIT ?",
                         (uid, now - BEHIND, now + AHEAD, MAX_ITEMS)).fetchall()
        # Older databases do not have the bot's delivery journal. Keep their
        # existing schedule-only behavior without writing/migrating the DB.
        tables = {r[0] for r in c.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name IN "
            "('reminder_delivery_attempts','rem_msgs','fired_action_claims')")}
        recent = []
        if len(tables) == 3:
            recent = c.execute(
                "SELECT r.id, r.text, r.kind, a.scheduled_ts "
                "FROM reminders AS r "
                "JOIN reminder_delivery_attempts AS a ON a.reminder_id=r.id "
                "JOIN rem_msgs AS m ON m.rem_id=r.id AND m.chat_id=r.chat_id "
                "AND m.msg_id=a.telegram_message_id "
                "WHERE r.user_id=? AND (r.enabled=1 OR (r.enabled=0 AND r.kind='once' AND r.next_run_utc_ts=a.scheduled_ts)) AND r.kind!='geo' "
                "AND a.state='sent' AND a.completed_ts BETWEEN ? AND ? "
                "AND a.scheduled_ts <= ? "
                "AND NOT EXISTS (SELECT 1 FROM fired_action_claims AS f "
                "WHERE f.rem_id=m.rem_id AND f.chat_id=m.chat_id AND f.msg_id=m.msg_id) "
                "ORDER BY a.completed_ts DESC LIMIT ?",
                (uid, now - BEHIND, now, now, MAX_ITEMS * 3),
            ).fetchall()

    def item(row):
        return {"id": row[0], "text": (row[1] or "")[:TEXT_LEN],
                "kind": row[2], "ts": int(row[3])}

    # Keep only the most recently sent occurrence of each reminder, avoiding
    # a burst of every 10-minute escalation after Nicholas starts up.
    latest = {}
    for row in recent:
        latest.setdefault(row[0], item(row))
    merged = {(int(r[0]), int(r[3])): item(r) for r in rows}
    for it in latest.values():
        merged.setdefault((it["id"], it["ts"]), it)
    return sorted(merged.values(), key=lambda it: (it["ts"], it["id"]))[:MAX_ITEMS]


def ack_delivered_once(reminders_db, uid, rid, now=None):
    """Acknowledge a bot-delivered one-off that the poller already disabled.

    The normal shared Done handler processes active reminders. If escalation is
    disabled, the bot disables a one-off *before* Nicholas gets to its next poll.
    A recent, confirmed Telegram delivery is sufficient to let the desktop
    acknowledge that occurrence, but not an arbitrary manually disabled record.
    """
    now = int(time.time() if now is None else now)
    with closing(sqlite3.connect(reminders_db, timeout=10)) as c:
        c.execute("BEGIN IMMEDIATE")
        try:
            match = c.execute(
                "SELECT m.rem_id, m.chat_id, m.msg_id "
                "FROM reminders AS r "
                "JOIN reminder_delivery_attempts AS a ON a.reminder_id=r.id "
                "JOIN rem_msgs AS m ON m.rem_id=r.id AND m.chat_id=r.chat_id "
                "AND m.msg_id=a.telegram_message_id "
                "WHERE r.id=? AND r.user_id=? AND r.kind='once' AND r.enabled=0 "
                "AND r.next_run_utc_ts=a.scheduled_ts AND a.state='sent' "
                "AND a.completed_ts BETWEEN ? AND ? "
                "AND NOT EXISTS (SELECT 1 FROM fired_action_claims AS f "
                "WHERE f.rem_id=m.rem_id AND f.chat_id=m.chat_id AND f.msg_id=m.msg_id) "
                "ORDER BY a.completed_ts DESC LIMIT 1",
                (rid, uid, now - BEHIND, now),
            ).fetchone()
            if match is None:
                return False
            inserted = c.execute(
                "INSERT OR IGNORE INTO fired_action_claims "
                "(rem_id,chat_id,msg_id,active) VALUES(?,?,?,1)", match,
            )
            if inserted.rowcount == 1:
                import reminder_tg_cleanup
                reminder_tg_cleanup.stage(c, rid)
            c.commit()
            return inserted.rowcount == 1
        except sqlite3.OperationalError as e:
            # Legacy DBs may not have the bot's delivery journal yet.
            if "no such table" in str(e):
                return False
            raise


def quick_text(value):
    if not isinstance(value, str):
        raise HTTPException(422, "Пустой текст")
    text = " ".join(value.split())
    if not text:
        raise HTTPException(422, "Пустой текст")
    if len(text) > QUICK_LEN:
        raise HTTPException(422, f"Слишком длинно: максимум {QUICK_LEN} символов")
    return text


def desk_items(result, original):
    """quick_parse answer → only notes and timed reminders, which the desktop saves itself."""
    if not isinstance(result, dict) or not result.get("ok"):
        error = result.get("error") if isinstance(result, dict) else ""
        return {"ok": False, "error": str(error or "Не удалось разобрать текст")[:200]}
    raw = [it for it in result.get("items") or [] if isinstance(it, dict)]
    # Deterministic creation of ordinary notes/tasks/one-off reminders is
    # supported by the same desktop preview as model-created records. Keep
    # special direct commands and calendar repeats in the MiniApp workflow.
    if result.get("direct") and (not raw or any(
            it.get("type") not in {"note", "todo", "reminder"} or it.get("recurrence")
            for it in raw)):
        return {"ok": True, "ai": False, "items": [{"type": "note", "text": original}],
                "hint": "Повторы и специальные команды — в Mini App"}
    items, other = [], False
    for it in raw[:10]:
        typ, text = it.get("type"), " ".join(str(it.get("text") or "").split())[:QUICK_LEN]
        if not text:
            continue
        if typ == "reminder":
            at = it.get("at_ts")
            items.append({"type": "reminder", "text": text, "when": it.get("when") if type(at) is int else None,
                          "at_ts": at if type(at) is int else None})
        elif typ == "note":
            items.append({"type": "note", "text": text})
        elif typ in _AS_NOTE:
            other = True
            if typ == "expense" and isinstance(it.get("amount"), (int, float)):
                text = f"{text} — {it['amount']:g} ₽"
            items.append({"type": "note", "text": _AS_NOTE[typ] + text})
    if not items:
        items = [{"type": "note", "text": original}]
    out = {"ok": True, "ai": bool(result.get("ai")), "items": items}
    if other:
        out["hint"] = "Задачи, покупки и расходы пока сохраняю заметкой — разложишь в Mini App"
    return out


def _num(value):
    try:
        x = float(value)
    except (TypeError, ValueError):
        return None
    return x if -100.0 <= x <= 70.0 else None


def weather_view(data):
    """The MiniApp weather dict → only what the desktop dresses by: temperature, feels-like,
    WMO code and the Russian description. No coordinates, no place name."""
    if not isinstance(data, dict) or _num(data.get("temp")) is None:
        return {"ok": False, "error": "Погода сейчас недоступна"}
    code = data.get("code")
    today = data.get("today") if isinstance(data.get("today"), dict) else {}
    return {"ok": True, "temp": _num(data.get("temp")), "feels": _num(data.get("feels")),
            "code": code if type(code) is int and 0 <= code <= 99 else None,
            "desc": str(data.get("desc") or "")[:60],
            "min": _num(today.get("min")), "max": _num(today.get("max"))}


class _Rate:
    """Sliding window per user (in memory: a restart only forgives a few requests)."""

    def __init__(self, limit):
        self.count, self.window = limit
        self.hits: dict[int, deque] = {}
        self.lock = threading.Lock()

    def check(self, uid, now=None):
        now = time.time() if now is None else now
        with self.lock:
            q = self.hits.setdefault(uid, deque())
            while q and q[0] <= now - self.window:
                q.popleft()
            if len(q) >= self.count:
                raise HTTPException(429, "Слишком часто — подожди пару минут")
            q.append(now)


class _Once:
    """Retries of the same save (lost answer, flaky Wi-Fi) return the first result instead of a duplicate."""

    def __init__(self, ttl=900, size=500):
        self.ttl, self.size, self.done, self.lock = ttl, size, {}, threading.Lock()

    def get(self, key, now):
        with self.lock:
            hit = self.done.get(key)
            return hit[1] if hit and hit[0] > now else None

    def put(self, key, value, now):
        with self.lock:
            if len(self.done) >= self.size:
                for k in [k for k, v in self.done.items() if v[0] <= now] or list(self.done)[: self.size // 2]:
                    self.done.pop(k, None)
            self.done[key] = (now + self.ttl, value)


def install(app, store, reminders_db, get_uid, allowed, mark_done, quick=None, weather=None, translate=None, cleanup_delivery=None):
    """store/reminders_db — callables, so tests and deployments can point them elsewhere.
    mark_done(rid, request_like) — the MiniApp «done» handler (uses request.state.uid).
    quick — {"parse": (text, req), "note": (text, req), "reminder": (text, at_ts, req)}: MiniApp handlers.
    weather — () → the MiniApp weather dict (blocking, cached by the caller) or None."""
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
        result = await mark_done(rid, SimpleNamespace(state=SimpleNamespace(uid=uid)))
        if (isinstance(result, dict) and result.get("error") == "not found"
                and await asyncio.to_thread(ack_delivered_once, reminders_db(), uid, rid)):
            removed = (await asyncio.to_thread(cleanup_delivery, rid)
                       if cleanup_delivery is not None else 0)
            return {"ok": True, "next_run": None, "removed": removed}
        return result

    if weather is not None:
        @app.get("/api/desk/weather")
        async def desk_weather(request: Request):
            await asyncio.to_thread(token_uid, store(), bearer(request), allowed)
            try:
                data = await asyncio.to_thread(weather)
            except Exception:                          # noqa: BLE001 — a weather outage is not the client's fault
                data = None
            return weather_view(data)

    if translate is not None:
        translate_rate = _Rate((30, 600))

        @app.post("/api/desk/translate")
        async def desk_translate(request: Request, body: dict | None = None):
            from fastapi.responses import JSONResponse
            uid = await asyncio.to_thread(token_uid, store(), bearer(request), allowed)
            translate_rate.check(uid)
            try:
                result = await asyncio.to_thread(translate, body or {})
            except ValueError as failure:
                status = getattr(failure, "status", 422)
                return JSONResponse({"ok": False, "error": str(failure)}, status_code=status,
                                    headers={"Cache-Control": "no-store"})
            return JSONResponse(result, headers={"Cache-Control": "no-store"})

    if quick is None:
        return
    parse_rate, save_rate, once = _Rate(PARSE_LIMIT), _Rate(SAVE_LIMIT), _Once()

    @app.post("/api/desk/notes")
    async def desk_note(request: Request, body: dict | None = None):
        """A plain note — what the earlier server-only build accepted; kept for older Nicholas builds."""
        uid = await asyncio.to_thread(token_uid, store(), bearer(request), allowed)
        text = (body or {}).get("text")
        if not isinstance(text, str) or not text.strip():
            raise HTTPException(422, "Текст заметки обязателен")
        if len(text) > LEGACY_NOTE_LEN:
            raise HTTPException(413, "Слишком длинная заметка")
        save_rate.check(uid)
        result = await quick["note"](text.strip(), SimpleNamespace(state=SimpleNamespace(uid=uid)))
        out = {"ok": bool(result.get("ok")), "id": result.get("id")}
        if not out["ok"]:
            out["error"] = str(result.get("error") or "Не удалось сохранить")[:200]
        return out

    @app.post("/api/desk/quick/parse")
    async def desk_quick_parse(request: Request, body: dict | None = None):
        uid = await asyncio.to_thread(token_uid, store(), bearer(request), allowed)
        text = quick_text((body or {}).get("text"))
        parse_rate.check(uid)
        result = await quick["parse"](text, SimpleNamespace(state=SimpleNamespace(uid=uid)))
        return desk_items(result, text)

    @app.post("/api/desk/quick/save")
    async def desk_quick_save(request: Request, body: dict | None = None):
        uid = await asyncio.to_thread(token_uid, store(), bearer(request), allowed)
        body = body or {}
        kind, text, at = body.get("type"), quick_text(body.get("text")), body.get("at_ts")
        rid = body.get("request_id")
        key = (uid, rid) if isinstance(rid, str) and re.fullmatch(r"[A-Za-z0-9_-]{8,64}", rid) else None
        now = time.time()
        if key and (hit := once.get(key, now)) is not None:
            return hit
        if kind == "reminder":
            if type(at) is not int or at <= now + 5:
                raise HTTPException(422, "Время уже прошло — выбери другое")
        elif kind != "note":
            raise HTTPException(422, "Можно сохранить заметку или напоминание")
        save_rate.check(uid)
        req = SimpleNamespace(state=SimpleNamespace(uid=uid))
        result = await (quick["reminder"](text, at, req) if kind == "reminder" else quick["note"](text, req))
        out = {"ok": bool(result.get("ok")), "type": kind, "id": result.get("id")}
        if not out["ok"]:
            out["error"] = str(result.get("error") or "Не удалось сохранить")[:200]
        elif key:
            once.put(key, out, now)
        return out

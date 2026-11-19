"""Private GPT history synchronization and unified search for NPCore MiniApp.

All endpoints rely on dashboard's signed Telegram/VK authentication middleware.
The caller's user ID is taken only from request.state.uid.
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import sqlite3
import time
from pathlib import Path

from fastapi import HTTPException, Request

CHAT_DB = Path("/root/telegram_bot/Data/miniapp_gpt_chats.sqlite3")
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{2,96}$")
_MAX_CHATS = 20
_MAX_MESSAGE_CHARS = 8000
_MAX_SYNC_BYTES = 600_000
_GROUPS = ("notes", "todos", "checks", "reminders", "expenses", "calendar", "gpt")
_LABELS = {"notes": "Заметки", "todos": "Задачи",
           "checks": "Чек-листы", "reminders": "Напоминания",
           "expenses": "Расходы", "calendar": "Календарь", "gpt": "GPT-чаты"}


def _db(path=CHAT_DB):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    # A private database even if the service runs with a permissive umask.
    descriptor = os.open(str(path), os.O_RDWR | os.O_CREAT, 0o600)
    os.close(descriptor)
    connection = sqlite3.connect(str(path), timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA busy_timeout=8000")
    connection.execute(
        "CREATE TABLE IF NOT EXISTS np_gpt_chats ("
        "user_id INTEGER NOT NULL, chat_id TEXT NOT NULL,"
        "ts INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,"
        "payload TEXT NOT NULL DEFAULT '{}',"
        "PRIMARY KEY(user_id,chat_id))"
    )
    connection.commit()
    return connection


def _stamp(value):
    try:
        n = int(value)
    except (ValueError, TypeError, OverflowError):
        return 0
    return max(0, min(n, int(time.time() * 1000) + 120_000))


def _clean_chat(value):
    if not isinstance(value, dict):
        raise ValueError("Некорректный чат")
    cid = value.get("id")
    if not isinstance(cid, str) or not _ID_RE.fullmatch(cid):
        raise ValueError("Некорректный идентификатор чата")
    msgs = value.get("msgs")
    if not isinstance(msgs, list) or len(msgs) > 80:
        raise ValueError("Слишком много сообщений")
    clean = []
    for msg in msgs:
        if not isinstance(msg, dict) or msg.get("role") not in ("user", "assistant"):
            raise ValueError("Некорректное сообщение")
        content = msg.get("content")
        if not isinstance(content, str) or len(content) > _MAX_MESSAGE_CHARS:
            raise ValueError("Слишком длинное сообщение")
        entry = {"role": msg["role"], "content": content, "ts": _stamp(msg.get("ts"))}
        if isinstance(msg.get("meta"), dict):
            meta = msg["meta"]
            entry["meta"] = {"model": str(meta.get("model", ""))[:120],
                             "elapsed": meta.get("elapsed")
                             if isinstance(meta.get("elapsed"), (int, float)) else 0}
        clean.append(entry)
    return {"id": cid, "title": str(value.get("title") or "Чат")[:120],
            "ts": _stamp(value.get("ts")), "msgs": clean}


def _clean_input(chats, deleted):
    if not isinstance(chats, list) or len(chats) > _MAX_CHATS:
        raise ValueError("Некорректный список чатов")
    if not isinstance(deleted, list) or len(deleted) > 400:
        raise ValueError("Некорректный список удалений")
    clean_chats = [_clean_chat(chat) for chat in chats]
    clean_deleted = []
    for item in deleted:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not _ID_RE.fullmatch(item["id"]):
            raise ValueError("Некорректное удаление")
        clean_deleted.append({"id": item["id"], "ts": _stamp(item.get("ts"))})
    if len({chat["id"] for chat in clean_chats}) != len(clean_chats):
        raise ValueError("Повторяющиеся идентификаторы")
    size = len(json.dumps({"chats": clean_chats, "deleted": clean_deleted}, ensure_ascii=False).encode())
    if size > _MAX_SYNC_BYTES:
        raise ValueError("История превышает лимит синхронизации")
    return clean_chats, clean_deleted


def sync_store(path, user_id, chats, deleted):
    clean_chats, clean_deleted = _clean_input(chats, deleted)
    conn = _db(path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        for chat in clean_chats:
            row = conn.execute(
                "SELECT ts,deleted,payload FROM np_gpt_chats WHERE user_id=? AND chat_id=?",
                (user_id, chat["id"])).fetchone()
            incoming_count = len(chat["msgs"])
            existing_count = 0
            if row is not None and not row["deleted"]:
                try:
                    existing_count = len(json.loads(row["payload"]).get("msgs", []))
                except (TypeError, ValueError):
                    pass
            if row is not None and (chat["ts"] < row["ts"]
                    or chat["ts"] == row["ts"] and
                    (row["deleted"] or incoming_count <= existing_count)):
                continue
            conn.execute(
                "INSERT INTO np_gpt_chats(user_id,chat_id,ts,deleted,payload)"
                "VALUES(?,?,?,?,?) ON CONFLICT(user_id,chat_id) DO UPDATE SET "
                "ts=excluded.ts,deleted=0,payload=excluded.payload",
                (user_id, chat["id"], chat["ts"], 0, json.dumps(chat, ensure_ascii=False)))
        for item in clean_deleted:
            row = conn.execute(
                "SELECT ts FROM np_gpt_chats WHERE user_id=? AND chat_id=?",
                (user_id, item["id"])).fetchone()
            if row is not None and item["ts"] < row["ts"]:
                continue
            conn.execute(
                "INSERT INTO np_gpt_chats(user_id,chat_id,ts,deleted,payload)"
                "VALUES(?,?,?,?,?) ON CONFLICT(user_id,chat_id) DO UPDATE SET "
                "ts=excluded.ts,deleted=1,payload='{}'",
                (user_id, item["id"], item["ts"], 1, "{}"))
        conn.commit()
        rows = conn.execute(
            "SELECT chat_id,ts,deleted,payload FROM np_gpt_chats "
            "WHERE user_id=? ORDER BY ts DESC", (user_id,)).fetchall()
        live = []
        tombstones = []
        for row in rows:
            if row["deleted"]:
                if len(tombstones) < 400:
                    tombstones.append({"id": row["chat_id"], "ts": row["ts"]})
            elif len(live) < _MAX_CHATS:
                try:
                    live.append(json.loads(row["payload"]))
                except (ValueError, TypeError):
                    pass
        return {"ok": True, "chats": live, "deleted": tombstones}
    finally:
        conn.close()


def _fold(value):
    return str(value or "").casefold().replace("ё", "е")


def _snippet(text, query, length=260):
    text = " ".join(str(text or "").split())
    at = _fold(text).find(_fold(query))
    if at < 0:
        at = 0
    start = max(0, at - 65)
    return ("…" if start else "") + text[start:start + length] + (
        "…" if start + length < len(text) else "")


def _hit(kind, rid, text, query, **more):
    return {"kind": kind, "id": rid, "text": _snippet(text, query),
            "full_text": str(text or "")[:4000], **more}


def unified_search(uid, query, env, path=CHAT_DB, limit=12):
    query = " ".join(query.split())
    if not 2 <= len(query) <= 150:
        raise ValueError("Запрос: от 2 до 150 символов")
    groups = {name: [] for name in _GROUPS}
    records = env["_record_features"].search(uid, query)
    for kind in ("notes", "todos", "checks", "reminders"):
        for item in (records.get(kind) or [])[:limit]:
            groups[kind].append(_hit(kind, item.get("id"), item.get("text", ""), query,
                                      date=item.get("datetime_local") or item.get("created_at") or "",
                                      list=item.get("list") or ""))
    main_path = env["DB_PATH"]
    # Other categories use the same per-user SQLite models as their existing routes.
    conn = sqlite3.connect(str(main_path), timeout=8)
    conn.row_factory = sqlite3.Row
    try:
        try:
            rows = conn.execute(
                "SELECT id,category,note,amount,day FROM expenses WHERE user_id=? "
                "ORDER BY id DESC LIMIT 15000", (uid,)).fetchall()
            for row in rows:
                desc = str(row["note"] or "") + " " + str(row["category"] or "") + " " + str(row["amount"])
                if _fold(query) in _fold(desc):
                    groups["expenses"].append(_hit("expenses", row["id"], desc, query, date=row["day"]))
                    if len(groups["expenses"]) >= limit:
                        break
        except sqlite3.OperationalError as exc:
            if "no such table" not in str(exc):
                raise
        try:
            rows = conn.execute(
                "SELECT id,text,datetime_local FROM np_personal_calendar_events "
                "WHERE user_id=? ORDER BY datetime_local DESC LIMIT 15000", (uid,)).fetchall()
            for row in rows:
                if _fold(query) in _fold(row["text"]):
                    groups["calendar"].append(
                        _hit("calendar", row["id"], row["text"], query, date=row["datetime_local"]))
                    if len(groups["calendar"]) >= limit:
                        break
        except sqlite3.OperationalError as exc:
            if "no such table" not in str(exc):
                raise
    finally:
        conn.close()
    conn = _db(path)
    try:
        rows = conn.execute(
            "SELECT chat_id,payload FROM np_gpt_chats "
            "WHERE user_id=? AND deleted=0 ORDER BY ts DESC LIMIT 20", (uid,)).fetchall()
        for row in rows:
            chat = json.loads(row["payload"])
            texts = [chat.get("title", "")] + [
                str(m.get("content") or "") for m in chat.get("msgs", []) if isinstance(m, dict)]
            match = next((text for text in texts if _fold(query) in _fold(text)), None)
            if match is not None:
                groups["gpt"].append(_hit("gpt", chat["id"], match, query, title=chat.get("title", "Чат")))
                if len(groups["gpt"]) >= limit:
                    break
    finally:
        conn.close()
    return {"ok": True, "q": query, "groups": groups,
            "labels": _LABELS,
            "total": sum(len(items) for items in groups.values())}


def register(app, env):
    @app.post("/api/gpt/chats/sync")
    async def gpt_chat_sync(body: dict, request: Request):
        try:
            return await asyncio.to_thread(
                sync_store, CHAT_DB, request.state.uid,
                body.get("chats", []), body.get("deleted", []))
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/api/miniapp/unified-search")
    async def miniapp_unified_search(q: str, request: Request):
        try:
            return await asyncio.to_thread(unified_search, request.state.uid, q, env)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

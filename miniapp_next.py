"""Private GPT history synchronization and unified search for NPCore MiniApp.

All endpoints rely on dashboard's signed Telegram/VK authentication middleware.
The caller's user ID is taken only from request.state.uid.
"""
from __future__ import annotations

import asyncio
from datetime import date, datetime
import json
import os
import re
import sqlite3
import time
from pathlib import Path

from fastapi import HTTPException, Request

import record_features as record_search
import task_fields

CHAT_DB = Path("/root/telegram_bot/Data/miniapp_gpt_chats.sqlite3")
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{2,96}$")
_MAX_CHATS = 20
_MAX_MESSAGE_CHARS = 8000
_MAX_SYNC_BYTES = 600_000
_GROUPS = ("notes", "todos", "checks", "reminders", "expenses", "calendar", "gpt", "subs", "colleagues")
_LABELS = {"notes": "Заметки", "todos": "Задачи",
           "checks": "Чек-листы", "reminders": "Напоминания",
           "expenses": "Расходы", "calendar": "Календарь", "gpt": "GPT-чаты",
           "subs": "Подписки", "colleagues": "Коллеги"}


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
    return record_search.folded(value)


_EN_KEYS = "qwertyuiop[]asdfghjkl;'zxcvbnm,."
_RU_KEYS = "йцукенгшщзхъфывапролджэячсмитьбю"
_EN_TO_RU = str.maketrans(_EN_KEYS, _RU_KEYS)
_RU_TO_EN = str.maketrans(_RU_KEYS, _EN_KEYS)
_WORDS = re.compile(r"[^\W_]+", re.UNICODE)


def _query_forms(query):
    original = _fold(query)
    latin = sum("a" <= ch <= "z" for ch in original)
    russian = sum("а" <= ch <= "я" for ch in original)
    converted = (original.translate(_EN_TO_RU) if latin >= 2 and latin > russian
                 else original.translate(_RU_TO_EN) if russian >= 2 and russian > latin
                 else original)
    return (original, converted) if converted != original else (original,)


def _near_word(source, target):
    if not (source.isalpha() and target.isalpha()):
        return False
    if len(source) < 4 or len(target) < 4 or max(len(source), len(target)) > 32:
        return False
    allowed = 1 if max(len(source), len(target)) <= 5 else 2
    if abs(len(source) - len(target)) > allowed:
        return False
    previous, before_previous = list(range(len(target) + 1)), None
    for i, a in enumerate(source, 1):
        current = [i]
        for j, b in enumerate(target, 1):
            cost = 0 if a == b else 1
            distance = min(current[j - 1] + 1, previous[j] + 1,
                           previous[j - 1] + cost)
            if (before_previous is not None and i > 1 and j > 1
                    and a == target[j - 2] and source[i - 2] == b):
                distance = min(distance, before_previous[j - 2] + 1)
            current.append(distance)
        if min(current) > allowed:
            return False
        before_previous, previous = previous, current
    return previous[-1] <= allowed


def _match_score(text, forms):
    hay = _fold(text)
    for index, query in enumerate(forms):
        if not query:
            return 1
        if query in hay:
            return 100 - index * 10
    words = _WORDS.findall(hay)
    if not words:
        return 0
    for index, query in enumerate(forms):
        parts = _WORDS.findall(query)
        if not parts:
            continue
        if all(any(part in word for word in words) for part in parts):
            return 75 - index * 10
    for index, query in enumerate(forms):
        parts = _WORDS.findall(query)
        if parts and all(any(part in word or _near_word(part, word)
                             for word in words) for part in parts):
            return 35 - index * 5
    return 0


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


def unified_search(uid, query, env, path=CHAT_DB, limit=12, after="", before="", kind=""):
    query = " ".join(query.split())
    if kind not in ("", *_GROUPS):
        raise ValueError("Неверный тип записи")
    if len(query) > 150 or (len(query) < 2 and not (kind or after or before)):
        raise ValueError("Запрос: от 2 до 150 символов")
    for value in (after, before):
        if value:
            try:
                if date.fromisoformat(value).isoformat() != value:
                    raise ValueError()
            except ValueError:
                raise ValueError("Неверная дата фильтра")
    if after and before and after > before:
        raise ValueError("Начальная дата позже конечной")

    words, tags, day = record_search.query_parts(query)
    def top(ranked):
        def in_range(hit):
            if not (after or before or search_day):
                return True
            day = str(hit.get("date") or "")[:10]
            return bool(re.fullmatch(r"\d{4}-\d{2}-\d{2}", day)) and (not after or day >= after) and (not before or day <= before) and (not search_day or day == search_day)
        return [hit for _, hit in sorted(ranked, key=lambda x: x[0], reverse=True) if in_range(hit)][:limit]

    search_day = day
    forms = _query_forms(words)
    groups = {name: [] for name in _GROUPS}
    store = env["_record_features"]
    fallback = None
    if not callable(getattr(store, "collection", None)):
        fallback = store.search(uid, query)
    selected = kind
    for group, singular in (("notes", "note"), ("todos", "todo"),
                           ("checks", "check"), ("reminders", "reminder")):
        if selected and selected != group:
            continue
        records = (store.collection(uid, singular) if fallback is None
                   else fallback.get(group) or [])
        ranked = []
        for item in records:
            text = str(item.get("text") or "")
            if tags and not tags <= record_search.record_tags(item):
                continue
            matched = record_search.matching_date(record_search.record_dates(item, singular), after, before, day)
            if (after or before or day) and not matched:
                continue
            strength = _match_score(record_search.searchable(item), forms)
            if strength:
                ranked.append((strength, _hit(
                    group, item.get("id"), text, words,
                    date=matched[1] if matched else "", date_label=matched[0] if matched else "",
                    list=item.get("list") or "", tags=sorted(record_search.record_tags(item)) if tags else item.get("tags") or [])))
        groups[group] = top(ranked)

    # No tags exist in the other collections; exact hashtag matches are supported
    # on records, not guessed from unrelated semantic text.
    if tags or selected in ("notes", "todos", "checks", "reminders"):
        return {"ok": True, "q": query, "groups": groups, "labels": _LABELS,
                "total": sum(len(items) for items in groups.values())}

    main_path = env["DB_PATH"]
    conn = sqlite3.connect(str(main_path), timeout=8)
    conn.row_factory = sqlite3.Row
    try:
        try:
            rows = conn.execute(
                "SELECT id,category,note,amount,day FROM expenses WHERE user_id=? "
                "AND (?='' OR day>=?) AND (?='' OR day<=?) AND (?='' OR day=?) "
                "ORDER BY id DESC LIMIT 15000", (uid, after, after, before, before, day, day)).fetchall() if selected in ('', 'expenses') else []
            ranked = []
            for row in rows:
                desc = str(row["note"] or "") + " " + str(row["category"] or "") + " " + str(row["amount"])
                strength = _match_score(desc, forms)
                if strength:
                    ranked.append((strength, _hit("expenses", row["id"], desc, query, date=row["day"], date_label="Расход")))
            ranked.sort(key=lambda item: item[0], reverse=True)
            groups["expenses"] = top(ranked)
        except sqlite3.OperationalError as exc:
            if "no such table" not in str(exc):
                raise
        try:
            rows = conn.execute(
                "SELECT id,text,datetime_local FROM np_personal_calendar_events "
                "WHERE user_id=? AND (?='' OR substr(datetime_local,1,10)>=?) "
                "AND (?='' OR substr(datetime_local,1,10)<=?) AND (?='' OR substr(datetime_local,1,10)=?) "
                "ORDER BY datetime_local DESC LIMIT 15000", (uid, after, after, before, before, day, day)).fetchall() if selected in ('', 'calendar') else []
            ranked = []
            for row in rows:
                strength = _match_score(row["text"], forms)
                if strength:
                    ranked.append((strength, _hit("calendar", row["id"], row["text"],
                                                  words, date=row["datetime_local"], date_label="Событие")))
            ranked.sort(key=lambda item: item[0], reverse=True)
            groups["calendar"] = top(ranked)
        except sqlite3.OperationalError as exc:
            if "no such table" not in str(exc):
                raise
    finally:
        conn.close()
    try:
        subs = env.get("_subs")
        if callable(subs) and selected in ('', 'subs'):
            ranked = []
            for item in subs().db_list(uid):
                text = " ".join(str(item.get(k) or "") for k in ("name", "amount", "currency", "next_charge"))
                strength = _match_score(text, forms)
                if strength:
                    ranked.append((strength, _hit("subs", item["id"], text, words, date=item.get("next_charge") or "", date_label="Следующее списание")))
            groups["subs"] = top(ranked)
    except HTTPException as exc:
        if exc.status_code != 503:
            raise
    except sqlite3.OperationalError as exc:
        if "no such table" not in str(exc):
            raise
    conn = sqlite3.connect(str(main_path), timeout=8)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute("SELECT id,name,position,contact,notes FROM colleague_contacts WHERE uid=? ORDER BY id DESC LIMIT 15000", (uid,)) if selected in ('', 'colleagues') and not (after or before or day) else []
        ranked = []
        for row in rows:
            text = " ".join(str(row[k] or "") for k in ("name", "position", "contact", "notes"))
            strength = _match_score(text, forms)
            if strength:
                ranked.append((strength, _hit("colleagues", row["id"], text, query)))
        groups["colleagues"] = top(ranked)
    except sqlite3.OperationalError as exc:
        if "no such table" not in str(exc):
            raise
    finally:
        conn.close()
    if selected and selected != "gpt":
        return {"ok": True, "q": query, "groups": groups, "labels": _LABELS,
                "total": sum(len(items) for items in groups.values())}
    conn = _db(path)
    try:
        rows = conn.execute(
            "SELECT chat_id,payload,ts FROM np_gpt_chats "
            "WHERE user_id=? AND deleted=0 ORDER BY ts DESC LIMIT 20", (uid,)).fetchall() if selected in ('', 'gpt') else []
        ranked = []
        for row in rows:
            chat = json.loads(row["payload"])
            texts = [chat.get("title", "")] + [
                str(m.get("content") or "") for m in chat.get("msgs", []) if isinstance(m, dict)]
            candidates = [(score, text) for text in texts
                          if (score := _match_score(text, forms))]
            if candidates:
                strength, match = max(candidates, key=lambda item: item[0])
                ranked.append((strength, _hit("gpt", chat["id"], match, query,
                                              title=chat.get("title", "Чат"),
                                              date=datetime.fromtimestamp(row['ts']/1000, task_fields.MSK).strftime('%Y-%m-%dT%H:%M') if row['ts'] else '', date_label='Обновлено')))
        ranked.sort(key=lambda item: item[0], reverse=True)
        groups["gpt"] = top(ranked)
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
    async def miniapp_unified_search(request: Request, q: str = "", after: str = "", before: str = "", kind: str = ""):
        try:
            return await asyncio.to_thread(unified_search, request.state.uid, q, env, after=after, before=before, kind=kind)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

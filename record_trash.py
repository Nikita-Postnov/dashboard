import asyncio
import json
import logging
import sqlite3
import time
import uuid
from contextlib import closing
from pathlib import Path

from fastapi import HTTPException, Request

import quick_notes
import record_attachments
import record_history

TTL = 30 * 24 * 3600
SQL = {
    "expense": ("expenses", "user_id"),
    "subscription": ("subscriptions", "uid"),
    "colleague": ("colleague_contacts", "uid"),
    "calendar": ("np_personal_calendar_events", "user_id"),
    "reminder": ("reminders", "user_id"),
}
KINDS = ("note", "todo", *SQL)
TABLE = "np_personal_trash"


def schema(conn):
    conn.execute(
        "CREATE TABLE IF NOT EXISTS np_personal_trash ("
        "token TEXT PRIMARY KEY, uid INTEGER NOT NULL, kind TEXT NOT NULL, "
        "rid INTEGER NOT NULL, deleted_at INTEGER NOT NULL, payload TEXT NOT NULL, "
        "UNIQUE(uid,kind,rid))"
    )
    conn.execute("CREATE INDEX IF NOT EXISTS np_trash_owner_time ON np_personal_trash(uid,deleted_at)")


def connect(path):
    conn = sqlite3.connect(str(path), timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        schema(conn)
        conn.commit()
        return conn
    except Exception:
        conn.close()
        raise


def snapshot(conn, uid, kind, rid, payload):
    if kind not in KINDS or type(rid) is not int or rid <= 0 or int(uid) <= 0:
        raise ValueError("Invalid trash identity")
    schema(conn)
    token = uuid.uuid4().hex
    conn.execute(
        "INSERT INTO np_personal_trash(token,uid,kind,rid,deleted_at,payload) VALUES(?,?,?,?,?,?) "
        "ON CONFLICT(uid,kind,rid) DO UPDATE SET token=excluded.token,deleted_at=excluded.deleted_at,payload=excluded.payload",
        (token, int(uid), kind, rid, int(time.time()), json.dumps(payload, ensure_ascii=False))
    )
    return token


def capture_json(db, path, raw, data, uid):
    kind = record_history.kind_for(path)
    if kind not in ("note", "todo"):
        raise ValueError("Invalid trash storage")
    old = list(record_history.entries(json.loads(raw) if raw else ([] if kind == "note" else {}), kind))
    new = {(owner, rid) for owner, rid, _, _ in record_history.entries(data, kind)}
    victims = [(rid, name, item) for owner, rid, name, item in old
               if owner == str(uid) and (owner, rid) not in new]
    if not victims:
        return []
    if len({r for r, _, _ in victims}) != len(victims):
        raise HTTPException(409, "Неоднозначные номера записей")
    with closing(connect(db)) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        return [snapshot(conn, uid, kind, rid, {"record": item, "list": name})
                for rid, name, item in victims]


def discard_unpublished(db, tokens):
    if tokens:
        with closing(connect(db)) as conn, conn:
            conn.executemany("DELETE FROM np_personal_trash WHERE token=?", [(token,) for token in tokens])


def fetch_row(conn, table, owner_col, uid, rid):
    cursor = conn.execute(f'SELECT * FROM "{table}" WHERE id=? AND "{owner_col}"=?', (rid, uid))
    row = cursor.fetchone()
    return dict(zip((col[0] for col in cursor.description), row)) if row is not None else None


def capture_sql(conn, uid, kind, rid):
    table, owner_col = SQL[kind]
    item = fetch_row(conn, table, owner_col, uid, rid)
    if item is None:
        return None
    payload = {"record": item}
    if kind == "expense":
        cursor = conn.execute("SELECT * FROM expense_receipts WHERE expense_id=? AND user_id=?", (rid, uid))
        receipt = cursor.fetchone()
        if receipt is not None:
            payload["receipt"] = dict(zip((col[0] for col in cursor.description), receipt))
    return snapshot(conn, uid, kind, rid, payload)


def delete_sql(conn, uid, kind, rid):
    if kind in ("expense", "reminder"):
        raise ValueError("Use the specialized deletion path")
    table, owner_col = SQL[kind]
    if not capture_sql(conn, uid, kind, rid):
        return False
    return conn.execute(f'DELETE FROM "{table}" WHERE id=? AND "{owner_col}"=?', (rid, uid)).rowcount == 1


def protected_ids(db, kind):
    with closing(connect(db)) as conn:
        prefix = {"todo": "todo_", "reminder": "rem_"}.get(kind, "")
        return {prefix + str(row[0]) for row in conn.execute(
            "SELECT rid FROM np_personal_trash WHERE kind=? AND deleted_at>?", (kind, int(time.time()) - TTL))}


def next_todo_id(db, uid, ids):
    with closing(connect(db)) as conn:
        row = conn.execute("SELECT COALESCE(MAX(rid),0) FROM np_personal_trash WHERE uid=? AND kind='todo'", (uid,)).fetchone()
        return max([int(row[0]), 0, *ids]) + 1


def tokens_for(db, uid, kind, ids):
    if not ids:
        return []
    with closing(connect(db)) as conn:
        result = []
        for rid in ids:
            row = conn.execute("SELECT token FROM np_personal_trash WHERE uid=? AND kind=? AND rid=? AND deleted_at>?",
                               (uid, kind, rid, int(time.time()) - TTL)).fetchone()
            if row:
                result.append(row[0])
        return result


def expire(db):
    with closing(connect(db)) as conn, conn:
        return conn.execute("DELETE FROM np_personal_trash WHERE deleted_at<=?", (int(time.time()) - TTL,)).rowcount


def insert_row(conn, table, data):
    columns = {row[1] for row in conn.execute(f'PRAGMA table_info("{table}")')}
    if not data or not set(data) <= columns:
        raise HTTPException(409, "Структура записи изменилась; восстановление остановлено")
    names = ",".join('"' + k + '"' for k in data)
    placeholders = ",".join("?" for _ in data)
    conn.execute(f'INSERT INTO "{table}" ({names}) VALUES ({placeholders})', tuple(data.values()))


class Trash:
    def __init__(self, env):
        self.env = env

    @property
    def db(self):
        return self.env["DB_PATH"]

    def path(self, kind):
        return self.env["_NOTES_PATH" if kind == "note" else "_TODOS_PATH"]

    def json_live(self, kind):
        path = self.path(kind)
        with quick_notes._locked(path):
            raw, data = record_attachments._read(path, list if kind == "note" else dict)
            return {(owner, rid) for owner, rid, _, _ in record_history.entries(data, kind)}

    def list(self, uid):
        live = {kind: self.json_live(kind) for kind in ("note", "todo")}
        out = []
        with closing(connect(self.db)) as conn:
            rows = conn.execute("SELECT * FROM np_personal_trash WHERE uid=? AND deleted_at>? ORDER BY deleted_at DESC,token DESC",
                                (uid, int(time.time()) - TTL))
            for row in rows:
                kind, rid = row["kind"], row["rid"]
                if kind in live and (str(uid), rid) in live[kind]:
                    continue
                payload = json.loads(row["payload"])
                item = payload["record"]
                if kind == "reminder":
                    current = fetch_row(conn, "reminders", "user_id", uid, rid)
                    if current and current.get("enabled") != self.env["ENABLED_DISABLED"]:
                        continue
                elif kind in SQL:
                    table, owner = SQL[kind]
                    if fetch_row(conn, table, owner, uid, rid):
                        continue
                title = item.get("text") or item.get("name") or item.get("note") or ""
                if kind == "expense":
                    title = (str(item.get("amount", "")) + " ₽ · " + str(item.get("category", "")) + " · " + str(title)).strip()
                out.append({"token": row["token"], "kind": kind, "id": rid, "title": str(title)[:500],
                            "deleted_at": row["deleted_at"], "expires_at": row["deleted_at"] + TTL,
                            "list": payload.get("list"), "attachments": len(item.get("attachments") or []) if isinstance(item.get("attachments"), list) else 0})
        return {"ok": True, "items": out}

    def row(self, conn, uid, token):
        row = conn.execute("SELECT * FROM np_personal_trash WHERE token=? AND uid=? AND deleted_at>?",
                           (token, uid, int(time.time()) - TTL)).fetchone()
        if row is None:
            raise HTTPException(404, "Запись не найдена или срок восстановления истёк")
        return row

    def restore(self, uid, token):
        with closing(connect(self.db)) as conn:
            first = self.row(conn, uid, token)
            kind = first["kind"]
        if kind in ("note", "todo"):
            path = self.path(kind)
            with quick_notes._locked(path), closing(connect(self.db)) as conn, conn:
                conn.execute("BEGIN IMMEDIATE")
                row = self.row(conn, uid, token)
                payload = json.loads(row["payload"])
                item, rid = payload["record"], row["rid"]
                raw, data = record_attachments._read(path, list if kind == "note" else dict)
                for owner, existing, _, other in record_history.entries(data, kind):
                    if existing != rid:
                        continue
                    if kind == "note" or owner == str(uid):
                        raise HTTPException(409, "Номер записи уже занят; восстановление не выполнено")
                    own_files = {a.get("id") for a in item.get("attachments") or [] if isinstance(a, dict) and a.get("id")}
                    foreign_files = {a.get("id") for a in other.get("attachments") or [] if isinstance(a, dict) and a.get("id")}
                    if own_files & foreign_files:
                        raise HTTPException(409, "Идентификаторы вложений совпадают; восстановление остановлено")
                if kind == "note":
                    if not self.env["_note_owned"](item, uid):
                        raise HTTPException(409, "Владелец записи не совпадает")
                    data.append(item)
                    data.sort(key=lambda n: n.get("id", 0) if isinstance(n, dict) else 0)
                else:
                    lists = self.env["_todos_container"](data, uid)
                    name = payload.get("list") or "default"
                    if name in lists and not isinstance(lists[name], list):
                        raise HTTPException(409, "Исходный список повреждён")
                    lists.setdefault(name, []).append(item)
                if not item.get("record_uid"):
                    item["record_uid"] = uuid.uuid4().hex
                record_attachments._write(path, raw, data, restored=(item["record_uid"],))
                conn.execute("DELETE FROM np_personal_trash WHERE token=? AND uid=?", (token, uid))
            if kind == "todo":
                try:
                    self.env["_todo_sync_reminder"](uid, item)
                except Exception:
                    logging.exception("Trash task restored; reminder reconciliation failed")
            return {"ok": True, "kind": kind, "id": rid}
        with closing(connect(self.db)) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            row = self.row(conn, uid, token)
            payload = json.loads(row["payload"])
            item, rid = payload["record"], row["rid"]
            table, owner_col = SQL[kind]
            if item.get(owner_col) != uid or item.get("id") != rid:
                raise HTTPException(409, "Владелец или номер записи не совпадает")
            if kind == "reminder":
                current = fetch_row(conn, table, owner_col, uid, rid)
                if current is not None and (current.get("enabled") != self.env["ENABLED_DISABLED"] or
                        item.get("record_uid") and current.get("record_uid") != item["record_uid"]):
                    raise HTTPException(409, "Исходное напоминание изменилось или уже восстановлено")
                enabled = item["enabled"]
                if not item.get("next_run_utc_ts") or item["next_run_utc_ts"] <= time.time():
                    enabled = self.env["ENABLED_PAUSED"]
                if current is None:
                    if conn.execute("SELECT 1 FROM reminders WHERE id=?", (rid,)).fetchone():
                        raise HTTPException(409, "Номер напоминания уже занят")
                    item["enabled"] = self.env["ENABLED_PAUSED"]
                    item["escalate_count"] = 0
                    enabled = item["enabled"]
                    insert_row(conn, table, item)
                else:
                    conn.execute("UPDATE reminders SET enabled=?,escalate_count=0 WHERE id=? AND user_id=?",
                                 (enabled, rid, uid))
            else:
                if conn.execute(f'SELECT 1 FROM "{table}" WHERE id=?', (rid,)).fetchone():
                    raise HTTPException(409, "Номер записи уже занят")
                if kind == "colleague" and "version" in item:
                    item["version"] += 1
                insert_row(conn, table, item)
                if kind == "expense" and payload.get("receipt"):
                    receipt = payload["receipt"]
                    old = conn.execute("SELECT * FROM expense_receipts WHERE expense_id=? AND user_id=?", (rid, uid)).fetchone()
                    if old:
                        if old["request_id"] != receipt["request_id"] or old["details"] != "{}" or old["file_hash"] != "":
                            raise HTTPException(409, "Данные чека изменились")
                        conn.execute("UPDATE expense_receipts SET details=?,file_hash=?,version=version+1 WHERE expense_id=? AND user_id=?",
                                     (receipt["details"], receipt["file_hash"], rid, uid))
                    else:
                        insert_row(conn, "expense_receipts", receipt)
            conn.execute("DELETE FROM np_personal_trash WHERE token=? AND uid=?", (token, uid))
        return {"ok": True, "kind": kind, "id": rid, "paused": kind == "reminder" and enabled == self.env["ENABLED_PAUSED"]}

    def purge(self, uid, token):
        with closing(connect(self.db)) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            self.row(conn, uid, token)
            conn.execute("DELETE FROM np_personal_trash WHERE token=? AND uid=?", (token, uid))
        return {"ok": True}

    def batch(self, uid, tokens, action):
        if not isinstance(tokens, list) or not 1 <= len(tokens) <= 100 or any(
                not isinstance(t, str) or len(t) != 32 for t in tokens) or len(set(tokens)) != len(tokens):
            raise HTTPException(422, "Выбрать от 1 до 100 записей")
        if action not in ("restore", "purge"):
            raise HTTPException(422, "Неверное действие")
        results = []
        for token in tokens:
            try:
                result = getattr(self, action)(uid, token)
                results.append({"token": token, **result})
            except HTTPException as error:
                results.append({"token": token, "ok": False, "error": error.detail})
            except (sqlite3.Error, OSError, ValueError, quick_notes.NoteStorageError):
                logging.exception("Trash operation failed")
                results.append({"token": token, "ok": False, "error": "Не удалось выполнить действие; запись сохранена"})
        return {"ok": all(item["ok"] for item in results), "results": results}


def register(app, env):
    service = Trash(env)
    app.state.personal_trash = service

    @app.get("/api/trash")
    async def get_trash(request: Request):
        return await asyncio.to_thread(service.list, request.state.uid)

    @app.post("/api/trash/batch")
    async def change_trash(body: dict, request: Request):
        result = await asyncio.to_thread(service.batch, request.state.uid, body.get("tokens"), body.get("action"))
        if body.get("action") == "purge" and any(item.get("ok") for item in result["results"]):
            try:
                await asyncio.to_thread(env["_cleanup_orphan_attachments"])
            except Exception:
                logging.exception("Trash attachment cleanup deferred")
        return result

    async def sweep():
        while True:
            try:
                count = await asyncio.to_thread(expire, service.db)
                if count:
                    await asyncio.to_thread(env["_cleanup_orphan_attachments"])
            except Exception:
                logging.exception("Trash retention sweep failed")
            await asyncio.sleep(3600)

    @app.on_event("startup")
    async def start_trash():
        app.state.trash_sweep = asyncio.create_task(sweep())

    @app.on_event("shutdown")
    async def stop_trash():
        task = getattr(app.state, "trash_sweep", None)
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

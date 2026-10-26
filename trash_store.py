"""Постоянное изолированное хранилище удалённых записей NPCore.

Модуль не подключён к рабочим API: интеграция удаления и восстановления
должна выполняться под блокировкой основного хранилища.
"""
import json
import sqlite3
import time
import uuid
from pathlib import Path

KINDS = frozenset({"note", "todo"})

class TrashError(Exception):
    pass

class TrashStore:
    def __init__(self, db_path):
        self.db_path = Path(db_path)

    def _connect(self):
        con = sqlite3.connect(self.db_path, timeout=10)
        con.execute("PRAGMA busy_timeout=10000")
        con.execute("""CREATE TABLE IF NOT EXISTS trash (
            trash_id TEXT PRIMARY KEY,
            owner_uid INTEGER NOT NULL,
            kind TEXT NOT NULL,
            original_id INTEGER NOT NULL,
            payload TEXT NOT NULL,
            deleted_at INTEGER NOT NULL,
            restored_at INTEGER
        )""")
        con.execute("CREATE INDEX IF NOT EXISTS trash_owner_idx ON trash(owner_uid,deleted_at)")
        return con

    def put(self, owner_uid, kind, record):
        if type(owner_uid) is not int or owner_uid <= 0:
            raise TrashError("Недопустимый пользователь")
        if kind not in KINDS or not isinstance(record, dict) or type(record.get("id")) is not int:
            raise TrashError("Недопустимая запись")
        data = json.dumps(record, ensure_ascii=False, allow_nan=False)
        trash_id = uuid.uuid4().hex
        with self._connect() as con:
            con.execute("INSERT INTO trash VALUES (?, ?, ?, ?, ?, ?, NULL)",
                        (trash_id, owner_uid, kind, record["id"], data, int(time.time())))
        return trash_id

    def list(self, owner_uid):
        with self._connect() as con:
            rows = con.execute("""SELECT trash_id,kind,original_id,deleted_at
                                  FROM trash WHERE owner_uid=? AND restored_at IS NULL
                                  ORDER BY deleted_at DESC,trash_id DESC""", (owner_uid,)).fetchall()
        return [dict(zip(("trash_id", "kind", "original_id", "deleted_at"), row)) for row in rows]

    def get(self, owner_uid, trash_id):
        with self._connect() as con:
            row = con.execute("""SELECT kind,payload FROM trash
                                 WHERE owner_uid=? AND trash_id=? AND restored_at IS NULL""",
                              (owner_uid, trash_id)).fetchone()
        return None if row is None else (row[0], json.loads(row[1]))

    def mark_restored(self, owner_uid, trash_id):
        # Вызывать только после успешного восстановления исходной записи.
        with self._connect() as con:
            result = con.execute("""UPDATE trash SET restored_at=?
                                   WHERE owner_uid=? AND trash_id=? AND restored_at IS NULL""",
                                 (int(time.time()), owner_uid, trash_id))
            return result.rowcount == 1

    def discard(self, owner_uid, trash_id):
        # Постнов Никита
        # Компенсация при неудачном удалении исходной записи.
        with self._connect() as con:
            result = con.execute("""DELETE FROM trash
                                    WHERE owner_uid=? AND trash_id=? AND restored_at IS NULL""",
                                 (owner_uid, trash_id))
            return result.rowcount == 1

    def protected_attachment_ids(self):
        # Постнов Никита
        # Удалённые заметки и задачи сохраняют связанные файлы до восстановления.
        with self._connect() as con:
            rows = con.execute("""SELECT kind, original_id FROM trash
                                  WHERE restored_at IS NULL""").fetchall()
        return {str(rid) if kind == "note" else "todo_" + str(rid)
                for kind, rid in rows}

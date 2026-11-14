"""Безопасная проверка записи, чтения и удаления в рабочей SQLite-базе.

Используется только служебная таблица. Личные записи пользователей не затрагиваются.
Случайная строка сохраняется на диске до повторного чтения из нового соединения.
"""

import secrets
import sqlite3
import time
from contextlib import closing


_TABLE = "npcore_storage_diagnostic_probe"
_SCHEMA = (
    "CREATE TABLE IF NOT EXISTS " + _TABLE + " ("
    "nonce TEXT PRIMARY KEY,"
    "user_id INTEGER NOT NULL,"
    "payload TEXT NOT NULL,"
    "created_at INTEGER NOT NULL)"
)


def _connection(path):
    conn = sqlite3.connect(str(path), timeout=5.0)
    conn.execute("PRAGMA busy_timeout=5000")
    return conn


def check_write_cycle(db_path, user_id, *, checkpoint=None):
    """INSERT/COMMIT -> SELECT из нового соединения -> DELETE/COMMIT -> SELECT.

    Возвращает только признаки успешных операций, без идентификаторов
    пользователей, содержимого базы и тестового значения.
    """
    uid = int(user_id)
    if uid <= 0:
        raise ValueError("Невозможно определить пользователя")

    nonce = secrets.token_hex(16)
    payload = secrets.token_hex(24)
    created_at = int(time.time())
    inserted = False
    main = _connection(db_path)
    try:
        # Отдельная таблица в ТОМ ЖЕ файле БД проверяет реальное хранилище NPCore.
        main.execute(_SCHEMA)
        main.commit()

        with main:
            # После сбоя процесса устаревшие собственные диагностические записи
            # удаляются при следующем запуске, без влияния на чужих пользователей.
            main.execute(
                "DELETE FROM " + _TABLE + " WHERE user_id=? AND created_at<?",
                (uid, created_at - 3600),
            )
            main.execute(
                "INSERT INTO " + _TABLE + " (nonce,user_id,payload,created_at)"
                " VALUES (?,?,?,?)",
                (nonce, uid, payload, created_at),
            )
        inserted = True
        if checkpoint:
            checkpoint("saved")

        # Проверка долговременного сохранения: новый SQLite-коннект после COMMIT.
        with closing(_connection(db_path)) as reader:
            row = reader.execute(
                "SELECT payload FROM " + _TABLE + " WHERE nonce=? AND user_id=?",
                (nonce, uid),
            ).fetchone()
        if row is None or row[0] != payload:
            raise RuntimeError("Служебная запись не прочитана")
        if checkpoint:
            checkpoint("read")

        with main:
            deleted = main.execute(
                "DELETE FROM " + _TABLE + " WHERE nonce=? AND user_id=?",
                (nonce, uid),
            ).rowcount
            if deleted != 1:
                raise RuntimeError("Служебная запись не удалена")
        if checkpoint:
            checkpoint("deleted")

        with closing(_connection(db_path)) as reader:
            remaining = reader.execute(
                "SELECT COUNT(*) FROM " + _TABLE + " WHERE nonce=? AND user_id=?",
                (nonce, uid),
            ).fetchone()[0]
        if remaining:
            raise RuntimeError("После проверки остались служебные записи")

        return {"write": True, "read": True, "delete": True}
    finally:
        # При ошибке очистка выполняется даже после фиксации INSERT.
        # В случае падения процесса оставшееся будет очищено по TTL.
        try:
            if inserted:
                with main:
                    main.execute(
                        "DELETE FROM " + _TABLE + " WHERE nonce=? AND user_id=?",
                        (nonce, uid),
                    )
        finally:
            main.close()

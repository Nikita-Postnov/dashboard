"""Independent Android credentials; no Telegram, widget or desktop token reuse."""
from __future__ import annotations

import hashlib
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager, closing
from pathlib import Path

PAIR_TTL = 600
SESSION_TTL = 30 * 86400
MAX_DEVICES = 5
_SCHEMA = (
    "CREATE TABLE IF NOT EXISTS android_codes (uid INTEGER PRIMARY KEY, digest TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS android_devices (id INTEGER PRIMARY KEY, uid INTEGER NOT NULL, digest TEXT UNIQUE NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)",
    "CREATE INDEX IF NOT EXISTS android_devices_uid ON android_devices(uid, revoked, expires)",
    "CREATE TABLE IF NOT EXISTS android_full_codes (digest TEXT PRIMARY KEY, uid INTEGER UNIQUE NOT NULL, expires INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS android_full_devices (device_id INTEGER PRIMARY KEY)",
)


class AccessDenied(Exception):
    """Invalid or unavailable credential."""


class DeviceLimit(Exception):
    """Explicit revocation required before enrolling another device."""


def _digest(value):
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def _valid(value, length):
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{%d}" % length, value) is not None


def _uid(value):
    if type(value) is not int or not 0 < value < 2**63:
        raise AccessDenied()
    return value


class Store:
    def __init__(self, path, allowed, clock=time.time):
        self.path = Path(path)
        self.allowed = allowed
        self.clock = clock

    @contextmanager
    def _transaction(self):
        # The deployment must provision a private directory (0700).
        # SQLite serializes code consumption across processes.
        with closing(sqlite3.connect(self.path, timeout=5, isolation_level=None)) as c:
            c.row_factory = sqlite3.Row
            c.execute("BEGIN IMMEDIATE")
            try:
                for statement in _SCHEMA:
                    c.execute(statement)
                yield c
                c.commit()
            except BaseException:
                c.rollback()
                raise

    def _allowed(self, uid):
        if not self.allowed(_uid(uid)):
            raise AccessDenied()
        return uid

    def issue(self, uid):
        uid = self._allowed(uid)
        code = secrets.token_urlsafe(24)
        with self._transaction() as c:
            now = int(self.clock())
            c.execute("INSERT OR REPLACE INTO android_codes VALUES (?, ?, ?)",
                      (uid, _digest(code), now + PAIR_TTL))
        return {"code": code, "expires_in": PAIR_TTL}

    def issue_full(self, uid):
        uid = self._allowed(uid)
        code = secrets.token_urlsafe(24)
        with self._transaction() as c:
            c.execute("INSERT OR REPLACE INTO android_full_codes VALUES (?,?,?)",
                      (_digest(code), uid, int(self.clock()) + PAIR_TTL))
        return {"code": code, "expires_in": PAIR_TTL}

    def pair(self, code, name, full=False):
        if not _valid(code, 32):
            raise AccessDenied()
        if not isinstance(name, str):
            raise ValueError("Invalid device name")
        name = " ".join("".join(ch if ch.isprintable() else " " for ch in name).split())
        if not 1 <= len(name) <= 64:
            raise ValueError("Invalid device name")
        token = secrets.token_urlsafe(32)
        with self._transaction() as c:
            now = int(self.clock())
            table = "android_full_codes" if full else "android_codes"
            row = c.execute(f"SELECT uid FROM {table} WHERE digest=? AND expires>?",
                            (_digest(code), now)).fetchone()
            if row is None:
                raise AccessDenied()
            uid = self._allowed(row["uid"])
            count = c.execute("SELECT COUNT(*) FROM android_devices WHERE uid=? AND revoked=0 AND expires>?",
                              (uid, now)).fetchone()[0]
            if count >= MAX_DEVICES:
                raise DeviceLimit()
            c.execute(f"DELETE FROM {table} WHERE uid=?", (uid,))
            cur = c.execute("INSERT INTO android_devices(uid,digest,name,created,expires) VALUES(?,?,?,?,?)",
                            (uid, _digest(token), name, now, now + SESSION_TTL))
            device_id = cur.lastrowid
            if full:
                c.execute("INSERT INTO android_full_devices VALUES (?)", (device_id,))
        return {"token": token, "device_id": device_id, "expires_in": SESSION_TTL}

    def authenticate(self, token):
        if not _valid(token, 43):
            raise AccessDenied()
        with self._transaction() as c:
            now = int(self.clock())
            row = c.execute("SELECT uid FROM android_devices WHERE digest=? AND revoked=0 AND expires>?",
                            (_digest(token), now)).fetchone()
            if row is None:
                raise AccessDenied()
            return self._allowed(row["uid"])

    def authenticate_full(self, token):
        if not _valid(token, 43):
            raise AccessDenied()
        with self._transaction() as c:
            row = c.execute("SELECT d.uid FROM android_devices d JOIN android_full_devices f ON f.device_id=d.id WHERE d.digest=? AND d.revoked=0 AND d.expires>?",
                            (_digest(token), int(self.clock()))).fetchone()
            if row is None:
                raise AccessDenied()
            return self._allowed(row["uid"])

    def devices(self, uid):
        uid = self._allowed(uid)
        with self._transaction() as c:
            rows = c.execute("SELECT id,name,created,expires FROM android_devices "
                             "WHERE uid=? AND revoked=0 AND expires>? ORDER BY id",
                             (uid, int(self.clock()))).fetchall()
            return [dict(row) for row in rows]

    def revoke(self, uid, device_id):
        uid = self._allowed(uid)
        if type(device_id) is not int or device_id <= 0:
            raise ValueError("Invalid device ID")
        with self._transaction() as c:
            return c.execute("UPDATE android_devices SET revoked=1 WHERE uid=? AND id=? AND revoked=0",
                             (uid, device_id)).rowcount == 1

    def revoke_all(self, uid):
        uid = self._allowed(uid)
        with self._transaction() as c:
            c.execute("DELETE FROM android_codes WHERE uid=?", (uid,))
            c.execute("DELETE FROM android_full_codes WHERE uid=?", (uid,))
            c.execute("UPDATE android_devices SET revoked=1 WHERE uid=?", (uid,))

    def disconnect(self, token):
        if not _valid(token, 43):
            raise AccessDenied()
        with self._transaction() as c:
            now = int(self.clock())
            row = c.execute("SELECT uid,id FROM android_devices WHERE digest=? AND revoked=0 AND expires>?",
                            (_digest(token), now)).fetchone()
            if row is None:
                raise AccessDenied()
            self._allowed(row["uid"])
            c.execute("UPDATE android_devices SET revoked=1 WHERE id=?", (row["id"],))

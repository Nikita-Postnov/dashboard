"""Owner-scoped chat selection and explicit unsent drafts. No Telegram sessions or received messages stored."""
import os
import re
import stat
import sqlite3
from pathlib import Path
from contextlib import contextmanager

from fastapi import HTTPException
import android_app_api as android

DEFAULT_DIR = Path("/var/lib/npcore/telegram-chats")
PEER_PATTERN = re.compile(r"-?[1-9][0-9]{0,18}", re.ASCII)


def peer_id(value):
    # Decimal strings preserve marked Telegram IDs across JavaScript and Python.
    if type(value) is not str or not PEER_PATTERN.fullmatch(value):
        raise ValueError("Invalid peer")
    if not -(2**63) <= int(value) <= 2**63 - 1:
        raise ValueError("Invalid peer")
    return value


async def require_owner(request, ns):
    # A signed Telegram/VK launch or a legacy Android token is not sufficient.
    # full_web_uid verifies the full-session cookie, revocation and write origin.
    uid = await android.full_web_uid(request, ns)
    if type(uid) is not int or not android.owner_allowed(ns, uid):
        raise HTTPException(403, "Только для владельца Android")
    return uid


def verify_telegram_account(owner, actual):
    if type(owner) is not int or owner <= 0 or type(actual) is not int or actual != owner:
        raise HTTPException(503, "Telegram account not verified")


class Selection:
    """Chat identifiers, preferences and unsent drafts, scoped to a verified owner."""

    def __init__(self, owner, actual_telegram_id, directory=DEFAULT_DIR):
        verify_telegram_account(owner, actual_telegram_id)
        self.owner = str(owner)
        self.directory = Path(directory)
        self.path = self.directory / "selected.sqlite3"

    @contextmanager
    def _db(self):
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        st = self.directory.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
            raise OSError("Unsafe Telegram selection directory")
        fd = os.open(self.path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
                raise OSError("Unsafe Telegram selection file")
        finally:
            os.close(fd)
        conn = sqlite3.connect(self.path, timeout=5)
        try:
            with conn:
                conn.execute("""CREATE TABLE IF NOT EXISTS selected (
                    owner TEXT NOT NULL, peer TEXT NOT NULL,
                    notify INTEGER NOT NULL DEFAULT 1 CHECK(notify IN (0,1)),
                    PRIMARY KEY(owner,peer)
                )""")
                conn.execute("""CREATE TABLE IF NOT EXISTS drafts (
                    owner TEXT NOT NULL, peer TEXT NOT NULL, body TEXT NOT NULL,
                    PRIMARY KEY(owner,peer)
                )""")
                conn.execute("""CREATE TABLE IF NOT EXISTS privacy (
                    owner TEXT PRIMARY KEY, read_lock INTEGER NOT NULL CHECK(read_lock IN (0,1)),
                    hide_previews INTEGER NOT NULL CHECK(hide_previews IN (0,1)),
                    notifications TEXT NOT NULL CHECK(notifications IN ('hidden','none'))
                )""")
                conn.execute("""CREATE TABLE IF NOT EXISTS archived (
                    owner TEXT NOT NULL, peer TEXT NOT NULL, PRIMARY KEY(owner,peer)
                )""")
                yield conn
        finally:
            conn.close()

    def list(self):
        with self._db() as conn:
            return [{"peer_id": p, "notifications": bool(n)} for p, n in conn.execute(
                "SELECT peer,notify FROM selected WHERE owner=? ORDER BY peer", (self.owner,))]

    def add(self, value, verified_catalog):
        value = peer_id(value)
        # Catalog must come from the verified Telegram session, never the request body.
        if value not in verified_catalog:
            raise HTTPException(404, "Чат недоступен")
        with self._db() as conn:
            conn.execute("INSERT OR IGNORE INTO selected(owner,peer) VALUES(?,?)",
                         (self.owner, value))

    def remove(self, value):
        # Local selection only. This must never invoke Telegram deletion.
        with self._db() as conn:
            value = peer_id(value)
            conn.execute("DELETE FROM selected WHERE owner=? AND peer=?", (self.owner, value))
            conn.execute("DELETE FROM drafts WHERE owner=? AND peer=?", (self.owner, value))
            conn.execute("DELETE FROM archived WHERE owner=? AND peer=?", (self.owner, value))

    def require_selected(self, value):
        value = peer_id(value)
        with self._db() as conn:
            row = conn.execute("SELECT 1 FROM selected WHERE owner=? AND peer=?",
                               (self.owner, value)).fetchone()
        if not row:
            raise HTTPException(404, "Чат недоступен")
        return value

    def notifications(self, value, enabled):
        value = peer_id(value)
        if type(enabled) is not bool:
            raise ValueError("Invalid notification setting")
        with self._db() as conn:
            cursor = conn.execute("UPDATE selected SET notify=? WHERE owner=? AND peer=?",
                                  (int(enabled), self.owner, value))
            if cursor.rowcount != 1:
                raise HTTPException(404, "Чат недоступен")

    def drafts(self):
        with self._db() as conn:
            return {p: body for p, body in conn.execute(
                "SELECT d.peer,d.body FROM drafts d JOIN selected s ON s.owner=d.owner AND s.peer=d.peer WHERE d.owner=?",
                (self.owner,))}

    def save_draft(self, value, body):
        value = peer_id(value)
        if type(body) is not str or len(body) > 4096:
            raise ValueError("Invalid draft")
        with self._db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            if not conn.execute("SELECT 1 FROM selected WHERE owner=? AND peer=?", (self.owner, value)).fetchone():
                raise HTTPException(404, "Чат недоступен")
            if body:
                conn.execute("INSERT INTO drafts(owner,peer,body) VALUES(?,?,?) ON CONFLICT(owner,peer) DO UPDATE SET body=excluded.body",
                             (self.owner, value, body))
            else:
                conn.execute("DELETE FROM drafts WHERE owner=? AND peer=?", (self.owner, value))


    def privacy(self):
        with self._db() as conn:
            row = conn.execute("SELECT read_lock,hide_previews,notifications FROM privacy WHERE owner=?", (self.owner,)).fetchone()
        return {"read_lock": bool(row[0]), "hide_previews": bool(row[1]), "notifications": row[2]} if row else {"read_lock": False, "hide_previews": False, "notifications": "hidden"}

    def set_privacy(self, read_lock, hide_previews, notifications):
        if type(read_lock) is not bool or type(hide_previews) is not bool or notifications not in ("hidden", "none"):
            raise ValueError("Invalid privacy setting")
        with self._db() as conn:
            conn.execute("INSERT INTO privacy VALUES(?,?,?,?) ON CONFLICT(owner) DO UPDATE SET read_lock=excluded.read_lock,hide_previews=excluded.hide_previews,notifications=excluded.notifications",
                         (self.owner, int(read_lock), int(hide_previews), notifications))
        return {"read_lock": read_lock, "hide_previews": hide_previews, "notifications": notifications}


    def archived(self):
        with self._db() as conn:
            return [p for (p,) in conn.execute(
                "SELECT a.peer FROM archived a JOIN selected s ON a.owner=s.owner AND a.peer=s.peer WHERE a.owner=? ORDER BY a.peer", (self.owner,))]

    def set_archive(self, value, enabled):
        value = peer_id(value)
        if type(enabled) is not bool:
            raise ValueError("Invalid archive setting")
        with self._db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            if not conn.execute("SELECT 1 FROM selected WHERE owner=? AND peer=?", (self.owner,value)).fetchone():
                raise HTTPException(404, "Чат недоступен")
            if enabled:
                conn.execute("INSERT OR IGNORE INTO archived VALUES(?,?)",(self.owner,value))
            else:
                conn.execute("DELETE FROM archived WHERE owner=? AND peer=?",(self.owner,value))

"""Durable Telegram cleanup for confirmed reminder occurrences.

Stage inside the same SQLite transaction as the Done action. Move only
message IDs that existed at confirmation; never discover newer occurrences
during retry. No reminder text, credentials, or message body is logged.
"""
import logging
import sqlite3
import threading
import time
from contextlib import closing

LOG = logging.getLogger(__name__)
_LOCK = threading.Lock()
TABLE = "dashboard_tg_done_cleanup"


def _exists(conn, name):
    return conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
    ).fetchone() is not None


def install(conn):
    conn.execute(
        "CREATE TABLE IF NOT EXISTS " + TABLE + " ("
        "rem_id INTEGER NOT NULL, chat_id INTEGER NOT NULL, msg_id INTEGER NOT NULL,"
        "action TEXT NOT NULL CHECK(action IN ('unmark','delete')),"
        "attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL DEFAULT 0,"
        "PRIMARY KEY(chat_id,msg_id))"
    )


def stage(conn, rid):
    """Caller owns the write transaction and has checked reminder ownership."""
    if not _exists(conn, "rem_msgs"):
        return 0
    install(conn)
    rows = conn.execute(
        "SELECT chat_id,msg_id,MIN(ts) FROM rem_msgs WHERE rem_id=? "
        "GROUP BY chat_id,msg_id ORDER BY chat_id,MIN(ts),msg_id", (rid,)
    ).fetchall()
    seen_chats = set()
    claims = _exists(conn, "fired_action_claims")
    for chat_id, msg_id, _ in rows:
        action = "delete" if chat_id in seen_chats else "unmark"
        seen_chats.add(chat_id)
        conn.execute(
            "INSERT OR IGNORE INTO " + TABLE +
            "(rem_id,chat_id,msg_id,action) VALUES (?,?,?,?)",
            (rid, chat_id, msg_id, action),
        )
        if claims:
            conn.execute(
                "INSERT OR IGNORE INTO fired_action_claims "
                "(rem_id,chat_id,msg_id,active) VALUES(?,?,?,1)",
                (rid, chat_id, msg_id),
            )
        conn.execute(
            "DELETE FROM rem_msgs WHERE rem_id=? AND chat_id=? AND msg_id=?",
            (rid, chat_id, msg_id),
        )
    return len(rows)


def acknowledge_delivered_once(conn, uid, rid):
    """Already disabled by the poller, but a confirmed delivery still awaits Done."""
    if not all(_exists(conn, name) for name in (
            "rem_msgs", "reminder_delivery_attempts", "fired_action_claims")):
        return False
    row = conn.execute(
        "SELECT 1 FROM reminders r JOIN reminder_delivery_attempts a "
        "ON a.reminder_id=r.id AND a.scheduled_ts=r.next_run_utc_ts "
        "JOIN rem_msgs m ON m.rem_id=r.id AND m.chat_id=r.chat_id "
        "AND m.msg_id=a.telegram_message_id "
        "WHERE r.id=? AND r.user_id=? AND r.kind='once' AND r.enabled=0 "
        "AND a.state='sent' AND NOT EXISTS (SELECT 1 FROM fired_action_claims f "
        "WHERE f.chat_id=m.chat_id AND f.msg_id=m.msg_id) LIMIT 1", (rid, uid)
    ).fetchone()
    return row is not None


def _terminal(response, action):
    try:
        data = response.json()
        if not isinstance(data, dict):
            return False
        if response.status_code == 200 and data.get("ok") is True:
            return True
        description = str(data.get("description", "")).lower()
        if response.status_code != 400:
            return False
        if action == "unmark":
            return "message is not modified" in description or "message to edit not found" in description
        return "message to delete not found" in description
    except Exception:
        return False


def drain(database, token, proxy, rid=None, *, limit=20, now=None, client_factory=None):
    """Retry only staged IDs, preserving failed operations across restarts."""
    if not token or not _LOCK.acquire(blocking=False):
        return 0
    try:
        if client_factory is None:
            import httpx
            client_factory = httpx.Client
        now = int(time.time() if now is None else now)
        with closing(sqlite3.connect(database, timeout=10)) as conn:
            if not _exists(conn, TABLE):
                return 0
            sql = ("SELECT rem_id,chat_id,msg_id,action,attempts FROM " + TABLE +
                   " WHERE next_attempt<=?")
            params = [now]
            if rid is not None:
                sql += " AND rem_id=?"
                params.append(int(rid))
            rows = conn.execute(sql + " ORDER BY next_attempt,rem_id,chat_id,msg_id LIMIT ?",
                                (*params, limit)).fetchall()
        if not rows:
            return 0
        count = 0
        try:
            with client_factory(proxy=proxy, timeout=10, trust_env=False) as client:
                for rem_id, chat_id, msg_id, action, attempts in rows:
                    method = "editMessageReplyMarkup" if action == "unmark" else "deleteMessage"
                    payload = {"chat_id": chat_id, "message_id": msg_id}
                    if action == "unmark":
                        payload["reply_markup"] = {"inline_keyboard": []}
                    retry_after = 0
                    try:
                        response = client.post("https://api.telegram.org/bot" + token + "/" + method,
                                               json=payload)
                        ok = _terminal(response, action)
                        if response.status_code == 429:
                            try:
                                retry_after = max(0, int(response.json().get("parameters", {}).get("retry_after", 0)))
                            except (ValueError, TypeError, AttributeError):
                                pass
                    except Exception:
                        ok = False
                    with closing(sqlite3.connect(database, timeout=10)) as conn, conn:
                        if ok:
                            conn.execute("DELETE FROM " + TABLE + " WHERE chat_id=? AND msg_id=?",
                                         (chat_id, msg_id))
                            count += 1
                        else:
                            delay = max(retry_after, min(3600, 15 * 2 ** min(attempts, 8)))
                            conn.execute("UPDATE " + TABLE + " SET attempts=attempts+1,next_attempt=? "
                                         "WHERE chat_id=? AND msg_id=?", (now+delay, chat_id, msg_id))
                    if retry_after:
                        # Respect Telegram global rate limiting; no further sends in this pass.
                        with closing(sqlite3.connect(database, timeout=10)) as conn, conn:
                            conn.execute("UPDATE " + TABLE + " SET next_attempt=MAX(next_attempt,?)",
                                         (now + retry_after,))
                        break
        except Exception as exc:
            LOG.warning("Telegram Done retry pass failed (%s)", type(exc).__name__)
        return count
    finally:
        _LOCK.release()

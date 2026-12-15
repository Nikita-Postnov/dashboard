import sqlite3
import time
from contextlib import closing

WINDOW = 48 * 3600
LIMIT = 50
KEYS = ("id", "scheduled", "message", "revision")


def identity(value):
    if type(value) is not dict or set(value) != set(KEYS):
        raise ValueError("Invalid reminder occurrence")
    if any(type(value[k]) is not int or not 0 < value[k] <= 2**53 - 1 for k in KEYS):
        raise ValueError("Invalid reminder occurrence")
    return tuple(value[k] for k in KEYS)


def occurrences(conn, uid, now=None, rid=None):
    now = int(time.time() if now is None else now)
    tables = conn.execute(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN "
        "('reminder_delivery_attempts','rem_msgs','fired_action_claims')"
    ).fetchone()[0]
    if tables != 3:
        return []
    audited = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reminder_schedule_audit'").fetchone() is not None
    sql = (
        "WITH candidates AS (SELECT r.id AS rid,r.text AS body,r.kind AS kind,"
        "a.scheduled_ts AS scheduled,a.telegram_message_id AS message,"
        "r.next_run_utc_ts AS revision,a.completed_ts AS delivered,"
        "ROW_NUMBER() OVER(PARTITION BY r.id ORDER BY a.completed_ts DESC,"
        "a.scheduled_ts DESC,a.telegram_message_id DESC) AS rank "
        "FROM reminders r JOIN reminder_delivery_attempts a ON a.reminder_id=r.id "
        "JOIN rem_msgs m ON m.rem_id=r.id AND m.chat_id=r.chat_id AND m.msg_id=a.telegram_message_id "
        "WHERE r.user_id=? AND r.kind!='geo' AND a.state='sent' "
        "AND a.completed_ts BETWEEN ? AND ? AND a.scheduled_ts<=? "
        "AND ((r.enabled=1 AND (r.next_run_utc_ts=a.scheduled_ts OR r.next_run_utc_ts>?)) "
        "OR (r.enabled=0 AND r.kind='once' AND r.next_run_utc_ts=a.scheduled_ts)) "
        "AND NOT EXISTS(SELECT 1 FROM reminder_delivery_attempts b WHERE b.reminder_id=r.id AND b.state='sent' "
        "AND (b.completed_ts>a.completed_ts OR (b.completed_ts=a.completed_ts AND b.scheduled_ts>a.scheduled_ts) "
        "OR (b.completed_ts=a.completed_ts AND b.scheduled_ts=a.scheduled_ts AND b.telegram_message_id>a.telegram_message_id))) "
        "AND NOT EXISTS(SELECT 1 FROM fired_action_claims f WHERE f.rem_id=m.rem_id "
        "AND f.chat_id=m.chat_id AND f.msg_id=m.msg_id) "
    )
    params = [uid, now-WINDOW, now, now, now]
    if audited:
        sql += (
            "AND (r.next_run_utc_ts=a.scheduled_ts OR EXISTS("
            "SELECT 1 FROM reminder_schedule_audit z WHERE z.reminder_id=r.id AND z.user_id=r.user_id "
            "AND z.id=(SELECT MAX(y.id) FROM reminder_schedule_audit y WHERE y.reminder_id=r.id AND y.user_id=r.user_id) "
            "AND z.action='automatic_reschedule' AND z.source='telegram_delivery' "
            "AND z.old_next_run_utc_ts=a.scheduled_ts AND z.new_next_run_utc_ts=r.next_run_utc_ts)) "
            "AND NOT EXISTS(SELECT 1 FROM reminder_schedule_audit z WHERE z.reminder_id=r.id AND z.user_id=r.user_id "
            "AND z.changed_at_utc_ts>=a.completed_ts AND z.action NOT IN ('automatic_reschedule','disable')) "
        )
    else:
        sql += "AND r.next_run_utc_ts=a.scheduled_ts "
    if rid is not None:
        sql += "AND r.id=? "
        params.append(rid)
    sql += ") SELECT rid,body,kind,scheduled,message,revision,delivered FROM candidates WHERE rank=1 ORDER BY delivered DESC,rid DESC LIMIT ?"
    params.append(LIMIT)
    return [
        dict(id=int(row[0]), text=str(row[1] or "")[:512], kind=str(row[2]),
             scheduled=int(row[3]), message=int(row[4]), revision=int(row[5]), delivered=int(row[6]))
        for row in conn.execute(sql, params)
    ]


def current(conn, uid, value, now=None):
    wanted = identity(value)
    return next((row for row in occurrences(conn, uid, now, wanted[0])
                 if tuple(row[k] for k in KEYS) == wanted), None)


def listing(database, uid):
    with closing(sqlite3.connect(f"file:{database}?mode=ro", uri=True, timeout=5)) as conn:
        return occurrences(conn, uid)


def detail(database, uid, value, convert):
    with closing(sqlite3.connect(f"file:{database}?mode=ro", uri=True, timeout=5)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("BEGIN")
        if current(conn, uid, value) is None:
            return None
        row = conn.execute("SELECT * FROM reminders WHERE id=? AND user_id=?", (value["id"], uid)).fetchone()
        return convert(row) if row is not None else None

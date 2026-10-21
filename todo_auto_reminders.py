# Постнов Никита
# Синхронизация автоматических напоминаний со сроками задач.
import sqlite3
import time


def sync(uid, todo, database, chat_for_user, removed=False):
    key = str(todo.get("record_uid") or "")
    if not key:
        return None, False, False

    now = int(time.time())
    due = todo.get("deadline_at")
    active = (
        not removed
        and not todo.get("done")
        and type(due) is int
        and due > now
    )

    connection = sqlite3.connect(database, timeout=15)
    try:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS todo_auto_reminders (
                user_id INTEGER NOT NULL,
                record_uid TEXT NOT NULL,
                reminder_id INTEGER NOT NULL,
                PRIMARY KEY(user_id, record_uid)
            )
        """)
        connection.commit()
        connection.execute("BEGIN IMMEDIATE")

        row = connection.execute(
            "SELECT reminder_id FROM todo_auto_reminders "
            "WHERE user_id=? AND record_uid=?",
            (uid, key),
        ).fetchone()

        rid = int(row[0]) if row else None

        if not active:
            if rid is not None:
                connection.execute(
                    "UPDATE reminders SET enabled=0, escalate_count=0 "
                    "WHERE id=? AND user_id=? AND enabled IN (1,2)",
                    (rid, uid),
                )
                connection.execute(
                    "DELETE FROM todo_auto_reminders "
                    "WHERE user_id=? AND record_uid=?",
                    (uid, key),
                )
            connection.commit()
            return None, False, rid is not None

        reminder_text = str(todo.get("text") or "").strip()
        if not reminder_text:
            connection.commit()
            return None, False, False

        if rid is not None:
            existing = connection.execute(
                "SELECT id, text, next_run_utc_ts FROM reminders "
                "WHERE id=? AND user_id=? AND enabled=1 AND kind='once'",
                (rid, uid),
            ).fetchone()

            if existing:
                changed = (
                    existing[1] != reminder_text
                    or existing[2] != due
                )
                if changed:
                    connection.execute(
                        "UPDATE reminders SET text=?, next_run_utc_ts=? "
                        "WHERE id=? AND user_id=? AND enabled=1",
                        (reminder_text, due, rid, uid),
                    )
                connection.commit()
                return rid, False, changed

        chat_id, thread_id = chat_for_user(uid)

        cursor = connection.execute(
            "INSERT INTO reminders ("
            "chat_id,user_id,thread_id,text,kind,"
            "interval_seconds,weekday_time_hhmm,"
            "next_run_utc_ts,enabled,created_at_utc_ts,source"
            ") VALUES (?,?,?,?,?,NULL,NULL,?,1,?,'tg')",
            (
                chat_id, uid, thread_id, reminder_text,
                "once", due, now,
            ),
        )
        new_id = cursor.lastrowid

        connection.execute(
            "INSERT INTO todo_auto_reminders "
            "(user_id,record_uid,reminder_id) VALUES (?,?,?) "
            "ON CONFLICT(user_id,record_uid) DO UPDATE "
            "SET reminder_id=excluded.reminder_id",
            (uid, key, new_id),
        )
        connection.commit()
        return new_id, True, True
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()

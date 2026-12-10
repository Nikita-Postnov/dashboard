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
                deadline_at INTEGER,
                PRIMARY KEY(user_id, record_uid)
            )
        """)
        # Постнов Никита
        # Запоминаем срок для защиты от повторного создания уведомлений.
        columns = {
            row[1] for row in connection.execute(
                "PRAGMA table_info(todo_auto_reminders)"
            )
        }
        if "deadline_at" not in columns:
            connection.execute(
                "ALTER TABLE todo_auto_reminders ADD COLUMN deadline_at INTEGER"
            )
        connection.commit()
        connection.execute("BEGIN IMMEDIATE")

        row = connection.execute(
            "SELECT reminder_id, deadline_at FROM todo_auto_reminders "
            "WHERE user_id=? AND record_uid=?",
            (uid, key),
        ).fetchone()

        rid = int(row[0]) if row else None
        previous_due = row[1] if row else None

        if not active:
            if rid is not None:
                connection.execute(
                    "UPDATE reminders SET enabled=0, escalate_count=0 "
                    "WHERE id=? AND user_id=? AND enabled IN (1,2)",
                    (rid, uid),
                )
                if removed or todo.get("done"):
                    owned = connection.execute(
                        "SELECT 1 FROM reminders WHERE id=? AND user_id=?", (rid, uid)
                    ).fetchone()
                    if owned:
                        import reminder_tg_cleanup
                        reminder_tg_cleanup.stage(connection, rid)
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
                # Постнов Никита
                # Не сбрасываем перенос времени, сделанный через Telegram.
                deadline_changed = (
                    previous_due is not None and previous_due != due
                )
                text_changed = existing[1] != reminder_text
                changed = deadline_changed or text_changed
                if changed:
                    connection.execute(
                        "UPDATE reminders SET text=?, next_run_utc_ts=? "
                        "WHERE id=? AND user_id=? AND enabled=1",
                        (
                            reminder_text,
                            due if deadline_changed else existing[2],
                            rid,
                            uid,
                        ),
                    )
                connection.execute(
                    "UPDATE todo_auto_reminders SET deadline_at=? "
                    "WHERE user_id=? AND record_uid=?",
                    (due, uid, key),
                )
                connection.commit()
                return rid, False, changed

            # Постнов Никита
            # Не создаём повторно отключённое уведомление при прежнем сроке.
            disabled = connection.execute(
                "SELECT enabled FROM reminders WHERE id=? AND user_id=?",
                (rid, uid),
            ).fetchone()
            if disabled is not None and disabled[0] != 1:
                if previous_due is None or previous_due == due:
                    if previous_due is None:
                        connection.execute(
                            "UPDATE todo_auto_reminders SET deadline_at=? "
                            "WHERE user_id=? AND record_uid=?",
                            (due, uid, key),
                        )
                    connection.commit()
                    return rid, False, False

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
            "(user_id,record_uid,reminder_id,deadline_at) VALUES (?,?,?,?) "
            "ON CONFLICT(user_id,record_uid) DO UPDATE "
            "SET reminder_id=excluded.reminder_id, "
            "deadline_at=excluded.deadline_at",
            (uid, key, new_id, due),
        )
        connection.commit()
        return new_id, True, True
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


# Постнов Никита
# Сверяем автоматические напоминания с текущим снимком задач.
def reconcile(data, database, chat_for_user, link_reminder=None):
    if not isinstance(data, dict):
        raise ValueError("Неверная структура задач")

    current = {}
    for owner, lists in data.items():
        if not isinstance(lists, dict):
            raise ValueError("Неверная структура списков")
        uid = int(owner)
        for items in lists.values():
            if not isinstance(items, list):
                raise ValueError("Неверная структура списка")
            for todo in items:
                if not isinstance(todo, dict):
                    raise ValueError("Неверная задача")
                key = str(todo.get("record_uid") or "")
                if not key:
                    continue
                pair = (uid, key)
                if pair in current:
                    raise ValueError("Повторяется record_uid задачи")
                current[pair] = todo

    connection = sqlite3.connect(database, timeout=15)
    try:
        exists = connection.execute(
            "SELECT 1 FROM sqlite_master "
            "WHERE type='table' AND name='todo_auto_reminders'"
        ).fetchone()
        mapped = (
            connection.execute(
                "SELECT user_id, record_uid FROM todo_auto_reminders"
            ).fetchall() if exists else []
        )
    finally:
        connection.close()

    cancelled = 0
    updated = 0
    linked = 0

    # Постнов Никита
    # Отключаем привязки удалённых задач.
    for uid, key in mapped:
        if (uid, key) not in current:
            _, _, changed = sync(
                uid, {"record_uid": key},
                database, chat_for_user, removed=True,
            )
            cancelled += int(changed)

    # Постнов Никита
    # Восстанавливаем отсутствующие и изменённые напоминания.
    for (uid, key), todo in current.items():
        # Постнов Никита
        # Не отменяем отложенное уведомление из-за прошедшего срока задачи.
        due = todo.get("deadline_at")
        if (
            not todo.get("done")
            and type(due) is int
            and due <= int(time.time())
        ):
            continue

        rid, created, changed = sync(
            uid, todo, database, chat_for_user
        )
        updated += int(changed)

        # Постнов Никита
        # Повторная привязка безопасна благодаря INSERT OR IGNORE.
        if rid is not None and link_reminder is not None:
            link_reminder(uid, todo["id"], rid)
            linked += 1

    return {
        "cancelled": cancelled,
        "updated": updated,
        "linked": linked,
    }

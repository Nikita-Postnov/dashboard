import sqlite3
import time
# Постнов Никита
# Восстанавливаем соответствие задач и автоматических напоминаний.
import quick_notes
import record_attachments
import todo_auto_reminders



# Постнов Никита
# Повторяем сверку при временной блокировке SQLite.
def _reconcile_with_retry(todos_path, database, chat_for_user):
    delays = (2, 5)

    for attempt in range(len(delays) + 1):
        try:
            with quick_notes._locked(todos_path):
                _, data = record_attachments._read(todos_path, dict)
                result = todo_auto_reminders.reconcile(
                    data, database, chat_for_user
                )
            return data, result

        except sqlite3.OperationalError as error:
            code = getattr(error, "sqlite_errorcode", None)

            if (
                code is None
                or (code & 255) != sqlite3.SQLITE_BUSY
                or attempt >= len(delays)
            ):
                raise

            print(
                "REMINDER_RECONCILIATION_BUSY_RETRY="
                + str(attempt + 1),
                flush=True,
            )

            time.sleep(delays[attempt])


def run(todos_path, database, chat_for_user, link_reminder=None):
    # Постнов Никита
    # Сверяем задачи и напоминания под общей блокировкой.
    data, result = _reconcile_with_retry(
        todos_path, database, chat_for_user
    )

    # Постнов Никита
    # Восстанавливаем связи после освобождения блокировки задач.
    if link_reminder is not None:
        with sqlite3.connect(database) as connection:
            mappings = connection.execute(
                "SELECT m.user_id, m.record_uid, m.reminder_id "
                "FROM todo_auto_reminders AS m "
                "JOIN reminders AS r "
                "ON r.id=m.reminder_id AND r.user_id=m.user_id "
                "WHERE r.enabled IN (1,2)"
            ).fetchall()

        lookup = {
            (int(owner), str(task.get("record_uid"))): task
            for owner, lists in data.items()
            for items in lists.values()
            for task in items
            if isinstance(task, dict) and task.get("record_uid")
        }

        for uid, key, rid in mappings:
            task = lookup.get((uid, key))
            if task is not None:
                link_reminder(uid, task["id"], rid, key)

    return result


if __name__ == "__main__":
    # Постнов Никита
    # Используем действующие настройки Dashboard.
    import dashboard as D

    result = run(
        D._TODOS_PATH,
        D.DB_PATH,
        D._user_chat_thread,
        lambda uid, todo_id, rid, key: D._record_features.link(
            uid,
            {"type": "todo", "id": todo_id,
             "key": f"todo:{todo_id}:{key}"},
            {"type": "reminder", "id": rid},
        ),
    )
    print("REMINDER_RECONCILIATION_RESULT", result)

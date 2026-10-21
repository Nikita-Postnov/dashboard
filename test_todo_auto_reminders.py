# Постнов Никита
# Проверяем автоматические напоминания и отсутствие дублей.
import sqlite3
import time

import todo_auto_reminders as M


def test_auto_reminder_lifecycle(tmp_path):
    database = tmp_path / "reminders.db"

    with sqlite3.connect(database) as connection:
        connection.execute("""
            CREATE TABLE reminders (
                id INTEGER PRIMARY KEY,
                chat_id INTEGER,
                user_id INTEGER,
                thread_id INTEGER,
                text TEXT,
                kind TEXT,
                interval_seconds INTEGER,
                weekday_time_hhmm TEXT,
                next_run_utc_ts INTEGER,
                enabled INTEGER,
                created_at_utc_ts INTEGER,
                source TEXT,
                escalate_count INTEGER DEFAULT 0
            )
        """)

    def call(uid, item, removed=False):
        return M.sync(
            uid, item, database,
            lambda user: (user, None),
            removed=removed,
        )

    future = int(time.time()) + 3600
    todo = {
        "id": 7,
        "record_uid": "task-unique",
        "text": "Поставить куртку в стирку",
        "deadline_at": future,
        "done": False,
    }

    rid, created, changed = call(111, todo)
    assert created and changed and rid

    # Постнов Никита
    # Повторное сохранение не создаёт второе напоминание.
    assert call(111, todo) == (rid, False, False)

    with sqlite3.connect(database) as connection:
        assert connection.execute(
            "SELECT COUNT(*) FROM reminders"
        ).fetchone()[0] == 1

    # Постнов Никита
    # Изменение срока переносит существующее напоминание.
    todo["deadline_at"] = future + 1800
    assert call(111, todo) == (rid, False, True)

    with sqlite3.connect(database) as connection:
        assert connection.execute(
            "SELECT next_run_utc_ts FROM reminders WHERE id=?",
            (rid,),
        ).fetchone()[0] == future + 1800

    # Постнов Никита
    # Выполнение задачи отключает автоматическое напоминание.
    todo["done"] = True
    assert call(111, todo) == (None, False, True)

    with sqlite3.connect(database) as connection:
        assert connection.execute(
            "SELECT enabled FROM reminders WHERE id=?",
            (rid,),
        ).fetchone()[0] == 0

    # Постнов Никита
    # Снятие отметки создаёт новое напоминание, если срок ещё впереди.
    todo["done"] = False
    new_id, created, changed = call(111, todo)
    assert created and changed and new_id != rid

    # Постнов Никита
    # Удаление задачи отключает новое напоминание.
    assert call(111, todo, removed=True) == (None, False, True)

    with sqlite3.connect(database) as connection:
        assert connection.execute(
            "SELECT enabled FROM reminders WHERE id=?",
            (new_id,),
        ).fetchone()[0] == 0


def test_past_deadline_creates_nothing(tmp_path):
    database = tmp_path / "reminders.db"
    item = {
        "record_uid": "past-task",
        "text": "Старая задача",
        "deadline_at": int(time.time()) - 60,
        "done": False,
    }
    assert M.sync(
        111, item, database, lambda user: (user, None)
    ) == (None, False, False)

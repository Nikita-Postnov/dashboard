# Постнов Никита
# Проверяем сохранение переноса времени после синхронизации задачи.
import sqlite3
import time

import todo_auto_reminders as M


def test_snooze_survives_task_sync(tmp_path):
    database = tmp_path / "reminders.db"

    with sqlite3.connect(database) as db:
        db.execute("""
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

    deadline = int(time.time()) + 3600
    todo = {
        "id": 1,
        "record_uid": "snooze-test",
        "text": "Проверить задачу",
        "deadline_at": deadline,
        "done": False,
    }

    def sync():
        return M.sync(
            111, todo, database, lambda uid: (uid, None)
        )

    rid, created, _ = sync()
    assert created

    # Постнов Никита
    # Имитируем перенос уведомления на десять минут в Telegram.
    snoozed = deadline + 600
    with sqlite3.connect(database) as db:
        db.execute(
            "UPDATE reminders SET next_run_utc_ts=? WHERE id=?",
            (snoozed, rid),
        )

    assert sync() == (rid, False, False)

    todo["text"] = "Изменённый текст"
    assert sync() == (rid, False, True)

    with sqlite3.connect(database) as db:
        row = db.execute(
            "SELECT text, next_run_utc_ts FROM reminders WHERE id=?",
            (rid,),
        ).fetchone()

    assert row == ("Изменённый текст", snoozed)

    # Постнов Никита
    # Явное изменение срока задачи должно обновить время уведомления.
    todo["deadline_at"] = deadline + 1800
    assert sync() == (rid, False, True)

    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT next_run_utc_ts FROM reminders WHERE id=?",
            (rid,),
        ).fetchone()[0] == deadline + 1800

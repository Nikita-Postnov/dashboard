"""НП: Проверяем запуск Dashboard с рабочей и вспомогательной SQLite."""
import sqlite3

import pytest
import dashboard as D


def test_auxiliary_database_without_reminders_does_not_block_start(monkeypatch, tmp_path):
    db_path = tmp_path / "shared.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute("CREATE TABLE shared_items (id INTEGER PRIMARY KEY)")
    monkeypatch.setattr(D, "DB_PATH", str(db_path))

    D._install_reminder_schedule_audit()

    with sqlite3.connect(db_path) as conn:
        names = {
            row[0] for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
    assert "shared_items" in names
    assert "reminder_schedule_audit" not in names


def test_auxiliary_database_with_reminders_gets_audit(monkeypatch, tmp_path):
    db_path = tmp_path / "test_reminders.db"
    with sqlite3.connect(db_path) as conn:
        conn.executescript(
            "CREATE TABLE reminders ("
            "id INTEGER PRIMARY KEY, user_id INTEGER, next_run_utc_ts INTEGER, "
            "enabled INTEGER, pause_until_utc_ts INTEGER);"
            "CREATE TABLE reminder_delivery_attempts ("
            "reminder_id INTEGER, scheduled_ts INTEGER, state TEXT);"
        )
    monkeypatch.setattr(D, "DB_PATH", str(db_path))

    D._install_reminder_schedule_audit()
    D._install_reminder_schedule_audit()

    with sqlite3.connect(db_path) as conn:
        assert conn.execute(
            "SELECT name FROM sqlite_master WHERE type='trigger' "
            "AND name='trg_reminder_schedule_audit_update'"
        ).fetchone()


def test_production_database_missing_schema_fails_closed(monkeypatch, tmp_path):
    #НП: Основной путь подменён временным — живая reminders.db не затрагивается.
    db_path = tmp_path / "primary.db"
    sqlite3.connect(db_path).close()
    monkeypatch.setattr(D, "DB_PATH", str(db_path))
    monkeypatch.setattr(D, "_REM_AUDIT_PRODUCTION_DB_PATH", str(db_path))

    with pytest.raises(RuntimeError, match="Не найдены таблицы"):
        D._install_reminder_schedule_audit()

    with sqlite3.connect(db_path) as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM sqlite_master "
            "WHERE name='reminder_schedule_audit'"
        ).fetchone()[0] == 0

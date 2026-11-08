"""НП: Журнал изменений расписаний, общий для Dashboard и Telegram-бота.

НП: Триггер записывает только изменения сроков/состояния; текст, вложения,
токены и содержимое напоминаний в журнал не копируются.
НП: Контекст действия живёт только внутри транзакции конкретного изменения.
"""
from __future__ import annotations

import sqlite3


_SCHEMA = """
CREATE TABLE IF NOT EXISTS reminder_schedule_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reminder_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    changed_at_utc_ts INTEGER NOT NULL,
    action TEXT NOT NULL,
    source TEXT NOT NULL,
    actor_user_id INTEGER,
    old_next_run_utc_ts INTEGER,
    new_next_run_utc_ts INTEGER,
    old_enabled INTEGER NOT NULL,
    new_enabled INTEGER NOT NULL,
    old_pause_until_utc_ts INTEGER,
    new_pause_until_utc_ts INTEGER
);
CREATE INDEX IF NOT EXISTS idx_reminder_schedule_audit_owner
ON reminder_schedule_audit(user_id, reminder_id, id DESC);

CREATE TABLE IF NOT EXISTS reminder_schedule_audit_context (
    reminder_id INTEGER PRIMARY KEY,
    action TEXT NOT NULL,
    source TEXT NOT NULL,
    actor_user_id INTEGER
);

CREATE TRIGGER IF NOT EXISTS trg_reminder_schedule_audit_update
AFTER UPDATE OF next_run_utc_ts, enabled, pause_until_utc_ts ON reminders
WHEN OLD.next_run_utc_ts IS NOT NEW.next_run_utc_ts
  OR OLD.enabled IS NOT NEW.enabled
  OR OLD.pause_until_utc_ts IS NOT NEW.pause_until_utc_ts
  OR EXISTS (
      SELECT 1 FROM reminder_schedule_audit_context
      WHERE reminder_id = NEW.id
  )
BEGIN
  INSERT INTO reminder_schedule_audit (
      reminder_id, user_id, changed_at_utc_ts, action, source, actor_user_id,
      old_next_run_utc_ts, new_next_run_utc_ts,
      old_enabled, new_enabled,
      old_pause_until_utc_ts, new_pause_until_utc_ts
  )
  SELECT
      NEW.id, NEW.user_id, CAST(strftime('%s', 'now') AS INTEGER),
      COALESCE(
          (SELECT action FROM reminder_schedule_audit_context WHERE reminder_id=NEW.id),
          CASE
              WHEN OLD.enabled != 2 AND NEW.enabled = 2 THEN 'pause'
              WHEN OLD.enabled = 2 AND NEW.enabled = 1
                  THEN 'resume'
              WHEN OLD.enabled != 0 AND NEW.enabled = 0 THEN 'disable'
              WHEN OLD.next_run_utc_ts IS NOT NEW.next_run_utc_ts
               AND EXISTS (
                  SELECT 1 FROM reminder_delivery_attempts a
                  WHERE a.reminder_id = NEW.id
                    AND a.scheduled_ts = OLD.next_run_utc_ts
                    AND a.state = 'sent'
               ) THEN 'automatic_reschedule'
              ELSE 'unclassified_change'
          END
      ),
      COALESCE(
          (SELECT source FROM reminder_schedule_audit_context WHERE reminder_id=NEW.id),
          CASE WHEN OLD.next_run_utc_ts IS NOT NEW.next_run_utc_ts
              AND EXISTS (
                  SELECT 1 FROM reminder_delivery_attempts a
                  WHERE a.reminder_id = NEW.id
                    AND a.scheduled_ts = OLD.next_run_utc_ts
                    AND a.state = 'sent'
              ) THEN 'telegram_delivery'
              ELSE 'unattributed' END
      ),
      (SELECT actor_user_id FROM reminder_schedule_audit_context WHERE reminder_id=NEW.id),
      OLD.next_run_utc_ts, NEW.next_run_utc_ts,
      OLD.enabled, NEW.enabled,
      OLD.pause_until_utc_ts, NEW.pause_until_utc_ts;
END;
"""


def install(connection: sqlite3.Connection) -> None:
    """НП: Идемпотентная установка; не меняет существующие напоминания."""
    # НП: Журнал доставки должен существовать до создания триггера.
    needed = {"reminders", "reminder_delivery_attempts"}
    available = {
        row[0] for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        )
    }
    if not needed.issubset(available):
        raise RuntimeError("Не найдены таблицы напоминаний и журнала доставки")
    columns = {
        row[1] for row in connection.execute("PRAGMA table_info(reminders)")
    }
    if not {"id", "user_id", "next_run_utc_ts", "enabled", "pause_until_utc_ts"}.issubset(columns):
        raise RuntimeError("Схема reminders не поддерживает журналирование")
    try:
        #НП: Таблицы, индекс и триггер создаются единой транзакцией.
        connection.executescript("BEGIN IMMEDIATE;\n" + _SCHEMA + "\nCOMMIT;")
    except BaseException:
        connection.rollback()
        raise


def tag(
    connection: sqlite3.Connection, reminder_id: int,
    action: str, source: str, actor_user_id: int | None = None,
) -> bool:
    """НП: Вызывать непосредственно перед UPDATE, в той же SQLite-транзакции."""
    if not action or not source:
        raise ValueError("Нельзя записать пустое действие или источник")
    try:
        connection.execute(
            "INSERT INTO reminder_schedule_audit_context "
            "(reminder_id, action, source, actor_user_id) VALUES (?,?,?,?) "
            "ON CONFLICT(reminder_id) DO UPDATE SET "
            "action=excluded.action, source=excluded.source, "
            "actor_user_id=excluded.actor_user_id",
            (int(reminder_id), action, source, actor_user_id),
        )
    except sqlite3.OperationalError as error:
        # НП: Для старых изолированных тестовых схем без audit не прерываем API.
        if "no such table: reminder_schedule_audit_context" in str(error):
            return False
        raise
    return True


def clear(connection: sqlite3.Connection, reminder_id: int, was_tagged: bool) -> None:
    """НП: Удалить контекст до COMMIT. ROLLBACK удалит его автоматически."""
    if was_tagged:
        connection.execute(
            "DELETE FROM reminder_schedule_audit_context WHERE reminder_id=?",
            (int(reminder_id),),
        )


def list_for_user(
    connection: sqlite3.Connection, reminder_id: int, user_id: int, limit: int = 50,
) -> list[dict]:
    """НП: Не раскрывать журнал чужих напоминаний, в том числе отключённых."""
    limit = max(1, min(100, int(limit)))
    connection.row_factory = sqlite3.Row
    rows = connection.execute(
        "SELECT a.id, a.reminder_id, a.changed_at_utc_ts, a.action, a.source, "
        "a.actor_user_id, a.old_next_run_utc_ts, a.new_next_run_utc_ts, "
        "a.old_enabled, a.new_enabled, "
        "a.old_pause_until_utc_ts, a.new_pause_until_utc_ts "
        "FROM reminder_schedule_audit a "
        "JOIN reminders r ON r.id=a.reminder_id "
        "WHERE a.reminder_id=? AND a.user_id=? AND r.user_id=? "
        "ORDER BY a.id DESC LIMIT ?",
        (int(reminder_id), int(user_id), int(user_id), limit),
    ).fetchall()
    return [dict(row) for row in rows]

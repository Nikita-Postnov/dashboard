"""Reminder text/date/time edits using temporary SQLite only."""
import sqlite3
import tempfile
import unittest
from datetime import datetime
import quick_reminder_changes as q
import quick_intent_router as router
import reminder_schedule_audit as audit
from test_quick_reminder_changes import NOW, NOW_TS, make_db, skip

class ReminderEditTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.db = self.directory.name + "/reminders.sqlite"
        make_db(self.db)
        with sqlite3.connect(self.db) as conn:
            conn.execute("ALTER TABLE reminders ADD COLUMN attachments TEXT")
            conn.execute("UPDATE reminders SET attachments='synthetic', enabled=2, pause_until_utc_ts=? WHERE id=1", (NOW_TS+3600,))
    
    def preview(self, phrase):
        cmd = router.select(phrase, NOW, NOW)
        self.assertEqual(cmd.kind, "reminder_exact")
        return q.preview(cmd.command, q.list_for_user(self.db, 10, 1, 2), NOW_TS)

    def apply(self, change, uid=10):
        return q.apply(self.db, uid, change, NOW_TS, skip, audit)

    def row(self, rid=1):
        with sqlite3.connect(self.db) as conn:
            return conn.execute("SELECT text,kind,weekday_time_hhmm,interval_seconds,next_run_utc_ts,enabled,pause_until_utc_ts,attachments,escalate_count FROM reminders WHERE id=?", (rid,)).fetchone()

    def test_rename_preserves_schedule_pause_attachment_and_revision(self):
        old = self.row()
        answer = self.preview('Измени текст напоминания №1 на «Новое»')
        self.assertIn("Станет: Новое", answer["lines"])
        self.assertEqual(self.row(), old)
        self.apply(answer["change"])
        self.assertEqual(self.row(), ("Новое",) + old[1:])
        with self.assertRaises(q.ReminderConflict):
            self.apply(answer["change"])
        self.assertNotIn("change", self.preview('Переименуй напоминание №1 в «Новое»'))

    def test_exact_title_and_recurring_rename(self):
        old = self.row(2)
        answer = self.preview('Переименуй напоминание «Совещание с клиентом» в «Встреча»')
        self.assertEqual(answer["change"]["id"], 2)
        self.apply(answer["change"])
        self.assertEqual(self.row(2), ("Встреча",) + old[1:])

    def test_date_time_and_full_date(self):
        old = self.row()
        for phrase, expected in [
            ("Измени время напоминания №1 на 14:30", datetime(2026,11,28,14,30,tzinfo=q.MSK)),
            ("Измени дату напоминания №1 на 15 декабря", datetime(2026,12,15,14,30,tzinfo=q.MSK)),
            ("Перенеси напоминание №1 на 16.12.2026 в 15:00", datetime(2026,12,16,15,0,tzinfo=q.MSK)),
        ]:
            answer = self.preview(phrase)
            self.assertEqual(answer["change"]["action"], "reschedule")
            self.assertEqual(answer["change"]["value"], int(expected.timestamp()))
            self.apply(answer["change"])
            self.assertEqual(self.row()[4], int(expected.timestamp()))
            self.assertEqual(self.row()[5:], old[5:])

    def test_invalid_commands_and_recurring_schedule_rejected(self):
        for phrase in ('Переименуй все напоминания в «Новое»',
                       'Измени текст напоминания №1 на « »',
                       'Измени периодичность напоминания №2 на каждый день',
                       'Измени время напоминания №1 на 25:00',
                       'Измени дату напоминания №1 на 31.02.2027',
                       'Измени время напоминания №2 на 14:30',
                       'Измени дату напоминания №2 на завтра'):
            with self.subTest(phrase=phrase), self.assertRaises(ValueError):
                self.preview(phrase)

    def test_delivery_owner_and_generated_task_conflicts(self):
        answer = self.preview('Переименуй напоминание №1 в «Новое»')
        old = self.row()
        with self.assertRaises(q.ReminderNotFound):
            self.apply(answer["change"], uid=20)
        with sqlite3.connect(self.db) as conn:
            conn.execute("INSERT INTO reminder_delivery_attempts VALUES (1,?,'sending')", (old[4],))
        with self.assertRaises(q.ReminderConflict):
            self.apply(answer["change"])
        with sqlite3.connect(self.db) as conn:
            conn.execute("DELETE FROM reminder_delivery_attempts")
            conn.execute("CREATE TABLE todo_auto_reminders(user_id INTEGER, reminder_id INTEGER)")
            conn.execute("INSERT INTO todo_auto_reminders VALUES (10,1)")
        with self.assertRaises(q.ReminderConflict):
            self.apply(answer["change"])
        self.assertEqual(self.row(), old)

    def test_destination_delivery_conflict(self):
        old = self.row()
        answer = self.preview("Измени дату напоминания №1 на 15 декабря")
        with sqlite3.connect(self.db) as conn:
            conn.execute("INSERT INTO reminder_delivery_attempts VALUES (1,?,'sent')", (answer["change"]["value"],))
        with self.assertRaises(q.ReminderConflict):
            self.apply(answer["change"])
        self.assertEqual(self.row(), old)

if __name__ == "__main__":
    unittest.main()

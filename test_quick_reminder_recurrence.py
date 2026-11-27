"""Isolated recurrence edits: no live data or provider calls."""
import sqlite3
import tempfile
import unittest
from datetime import datetime
import quick_reminder_changes as q
import quick_reminder_recurrence as r
import quick_intent_router as router
import reminder_schedule_audit as audit
from test_quick_reminder_changes import NOW, NOW_TS, make_db, skip

class RecurrenceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.db = self.directory.name + "/reminders.sqlite"
        make_db(self.db)
        with sqlite3.connect(self.db) as conn:
            conn.execute("ALTER TABLE reminders ADD COLUMN attachments TEXT")
            conn.execute("UPDATE reminders SET attachments='synthetic' WHERE id=1")

    def preview(self, phrase):
        route = router.select(phrase, NOW, NOW)
        self.assertEqual(route.kind, "reminder_exact")
        return q.preview(route.command, q.list_for_user(self.db,10,1,2),NOW_TS)

    def apply(self, change, now=NOW_TS, uid=10):
        return q.apply(self.db,uid,change,now,skip,audit)

    def row(self, rid=1):
        with sqlite3.connect(self.db) as conn:
            conn.row_factory = sqlite3.Row
            return dict(conn.execute("SELECT * FROM reminders WHERE id=?", (rid,)).fetchone())

    def test_daily_weekdays_weekly_interval(self):
        for phrase, kind, spec, interval, due in [
            ("каждый день в 09:00","multi_weekly","0,1,2,3,4,5,6|09:00",None,datetime(2026,11,28,9,tzinfo=q.MSK)),
            ("по будням в 08:30","weekdays","08:30",None,datetime(2026,11,30,8,30,tzinfo=q.MSK)),
            ("каждую пятницу в 16:00","weekly","4|16:00",None,datetime(2026,11,27,16,tzinfo=q.MSK)),
            ("каждые 2 часа","every",None,7200,datetime(2026,11,27,14,tzinfo=q.MSK)),
        ]:
            with self.subTest(phrase=phrase):
                answer = self.preview("Измени периодичность напоминания №1 на "+phrase)
                val = answer["change"]["value"]
                self.assertEqual((val["kind"],val["weekday_time_hhmm"],val["interval_seconds"],val["next_run_utc_ts"]),
                                 (kind,spec,interval,int(due.timestamp())))
                self.assertTrue(any(x.startswith("Было:") for x in answer["lines"]))

    def test_apply_preserves_text_attachments_and_audit(self):
        old = self.row()
        answer = self.preview('Измени расписание напоминания «Совещание» на каждый день в 09:00')
        self.assertEqual(self.row(),old)
        self.apply(answer["change"])
        new = self.row()
        for key in ("id","user_id","text","attachments","enabled","pause_until_utc_ts"):
            self.assertEqual(new[key],old[key])
        self.assertEqual(new["kind"],"multi_weekly")
        self.assertEqual(new["escalate_count"],0)
        with sqlite3.connect(self.db) as conn:
            self.assertEqual(audit.list_for_user(conn,1,10)[0]["action"],"edit_recurrence")
        with self.assertRaises(q.ReminderConflict):
            self.apply(answer["change"])
        self.assertNotIn("change",self.preview("Измени расписание напоминания №1 на каждый день в 09:00"))

    def test_pause_is_preserved(self):
        pause = NOW_TS + 2 * 86400
        with sqlite3.connect(self.db) as conn:
            conn.execute("UPDATE reminders SET enabled=2,pause_until_utc_ts=? WHERE id=1",(pause,))
        answer = self.preview("Измени интервал напоминания №1 на каждые 2 часа")
        self.assertEqual(answer["change"]["value"]["next_run_utc_ts"],pause+7200)
        self.apply(answer["change"])
        self.assertEqual((self.row()["enabled"],self.row()["pause_until_utc_ts"]),(2,pause))

    def test_reject_ambiguous_invalid_and_unsupported(self):
        for phrase in ("каждый день","каждый день в 25:00","каждые 0 часов","каждые 2 минуты",
                       "каждые 31 день","каждый день в 09:00 или 10:00","каждый месяц в 09:00",
                       "каждые 2 часа и удали"):
            with self.subTest(phrase=phrase), self.assertRaises(ValueError):
                self.preview("Измени периодичность напоминания №1 на "+phrase)
        with self.assertRaises(ValueError):
            self.preview("Измени периодичность всех напоминаний на каждый день в 09:00")
        with sqlite3.connect(self.db) as conn:
            conn.execute("UPDATE reminders SET kind='geo' WHERE id=1")
        with self.assertRaises(ValueError):
            self.preview("Измени интервал напоминания №1 на каждые 2 часа")

    def test_owner_delivery_and_linked_task_conflicts(self):
        answer = self.preview("Измени периодичность напоминания №1 на каждый день в 09:00")["change"]
        old = self.row()
        with self.assertRaises(q.ReminderNotFound):
            self.apply(answer,uid=20)
        for due in (old["next_run_utc_ts"],answer["value"]["next_run_utc_ts"]):
            with sqlite3.connect(self.db) as conn:
                conn.execute("INSERT INTO reminder_delivery_attempts VALUES(1,?,'sent')",(due,))
            with self.assertRaises(q.ReminderConflict):
                self.apply(answer)
            with sqlite3.connect(self.db) as conn:
                conn.execute("DELETE FROM reminder_delivery_attempts")
        with sqlite3.connect(self.db) as conn:
            conn.execute("CREATE TABLE todo_auto_reminders(user_id INTEGER,reminder_id INTEGER)")
            conn.execute("INSERT INTO todo_auto_reminders VALUES(10,1)")
        with self.assertRaises(q.ReminderConflict):
            self.apply(answer)
        self.assertEqual(self.row(),old)

    def test_expired_forged_and_precompleted(self):
        change = self.preview("Измени интервал напоминания №1 на каждые 2 часа")["change"]
        old = self.row()
        with self.assertRaises(q.ReminderConflict):
            self.apply(change,now=NOW_TS+301)
        forged = dict(change,value=dict(change["value"],next_run_utc_ts=NOW_TS+9999))
        with self.assertRaises(q.ReminderConflict):
            self.apply(forged)
        invalid = dict(change,value=dict(change["value"],interval_seconds=True))
        with self.assertRaises(ValueError):
            self.apply(invalid)
        self.assertEqual(self.row(),old)
        with sqlite3.connect(self.db) as conn:
            conn.execute("UPDATE reminders SET precompleted_due_ts=? WHERE id=1",(NOW_TS+3600,))
        with self.assertRaises(ValueError):
            self.preview("Измени интервал напоминания №1 на каждые 2 часа")

if __name__ == "__main__":
    unittest.main()

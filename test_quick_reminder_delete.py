import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from contextlib import closing
from unittest.mock import patch

import quick_reminder_delete as q
import quick_intent_router as router
import reminder_schedule_audit as audit
from test_quick_reminder_changes import make_db,NOW_TS

class ReminderArchiveTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db=str(Path(tmp.name)/"test.sqlite")
        make_db(self.db)
        self.sql("ALTER TABLE reminders ADD COLUMN attachments TEXT")
        self.sql("UPDATE reminders SET attachments=?,escalate_count=0 WHERE id=1",('["synthetic"]',))
    def sql(self,statement,args=()):
        with closing(sqlite3.connect(self.db)) as c,c:
            return c.execute(statement,args).fetchall()
    def preview(self,phrase="Удали напоминание №1",uid=10,now=NOW_TS):
        route=router.select(phrase)
        self.assertEqual(route.kind,"reminder_delete_restore")
        return q.preview(self.db,uid,route.command,now)["change"]
    def apply(self,change,uid=10,now=NOW_TS):
        return q.apply(self.db,uid,change,audit,now)
    def test_roundtrip_and_replay(self):
        before=self.sql("SELECT * FROM reminders ORDER BY id")
        change=self.preview()
        self.assertEqual(self.sql("SELECT * FROM reminders ORDER BY id"),before)
        self.assertEqual(self.apply(change)["enabled"],0)
        self.assertEqual(self.apply(change)["enabled"],0)
        self.assertEqual(self.sql("SELECT attachments FROM reminders WHERE id=1"),[('["synthetic"]',)])
        restore=self.preview("Восстанови напоминание №1")
        self.assertEqual(self.apply(restore)["enabled"],1)
        self.assertEqual(self.apply(restore)["enabled"],1)
        self.assertEqual(self.sql("SELECT * FROM reminders ORDER BY id"),before)
        self.assertEqual(self.sql("SELECT action FROM reminder_schedule_audit ORDER BY id"),[("delete",),("restore",)])
    def test_paused_recurring(self):
        self.sql("UPDATE reminders SET enabled=2,pause_until_utc_ts=? WHERE id=2",(NOW_TS+3600,))
        before=self.sql("SELECT * FROM reminders WHERE id=2")
        self.apply(self.preview("Удали напоминание №2"))
        self.assertEqual(self.apply(self.preview("Восстанови напоминание №2"))["enabled"],2)
        self.assertEqual(self.sql("SELECT * FROM reminders WHERE id=2"),before)
    def test_foreign_and_forged(self):
        change=self.preview()
        for bad,uid in [(change,20),(dict(change,id=2),10),(dict(change,action="restore"),10),(dict(change,extra=1),10)]:
            with self.assertRaises(ValueError):
                self.apply(bad,uid)
        with self.assertRaises(ValueError):
            self.preview("Удали напоминание №3")
        self.assertEqual(self.sql("SELECT enabled FROM reminders WHERE id=1"),[(1,)])
    def test_delivery_and_generated_guards(self):
        change=self.preview()
        self.sql("INSERT INTO reminder_delivery_attempts VALUES(1,?,'sending')",(NOW_TS+86400,))
        with self.assertRaises(ValueError):
            self.apply(change)
        self.sql("DELETE FROM reminder_delivery_attempts")
        self.sql("CREATE TABLE todo_auto_reminders(reminder_id INTEGER)")
        self.sql("INSERT INTO todo_auto_reminders VALUES(1)")
        with self.assertRaises(ValueError):
            self.preview()
        self.sql("DELETE FROM todo_auto_reminders")
        self.sql("CREATE TABLE meter_prefs(reminder_id INTEGER)")
        self.sql("INSERT INTO meter_prefs VALUES(1)")
        with self.assertRaises(ValueError):
            self.preview()
    def test_overdue_and_expired(self):
        change=self.preview()
        with self.assertRaises(ValueError):
            self.apply(change,now=NOW_TS+300)
        self.apply(change)
        with self.assertRaises(ValueError):
            self.preview("Восстанови напоминание №1",now=NOW_TS+86400)
        self.assertEqual(self.sql("SELECT enabled FROM reminders WHERE id=1"),[(0,)])
    def test_stale_and_precomplete(self):
        change=self.preview()
        self.sql("UPDATE reminders SET text='Changed' WHERE id=1")
        with self.assertRaises(ValueError):
            self.apply(change)
        self.sql("UPDATE reminders SET precompleted_due_ts=? WHERE id=1",(NOW_TS+86400,))
        with self.assertRaises(ValueError):
            self.preview()
    def test_atomic_failure(self):
        change=self.preview()
        with patch.object(audit,"clear",side_effect=RuntimeError("synthetic")):
            with self.assertRaises(RuntimeError):
                self.apply(change)
        self.assertEqual(self.sql("SELECT enabled FROM reminders WHERE id=1"),[(1,)])
        self.assertEqual(self.sql("SELECT action FROM reminder_schedule_audit"),[])
    def test_mass_and_manual(self):
        for phrase in ("Удали все напоминания","Удали напоминание №1 и №2","Восстанови все напоминания"):
            with self.assertRaises(ValueError):
                router.select(phrase)
        self.assertEqual(router.select("Удали напоминание №1",enabled=False).kind,"capture")

if __name__=="__main__":
    unittest.main()

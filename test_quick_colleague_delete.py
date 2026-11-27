"""Single colleague deletion regression on synthetic SQLite only."""
import unittest
import tempfile
from pathlib import Path
from contextlib import closing
from unittest.mock import patch
import json
import colleagues
import quick_colleague_delete as q
import quick_colleague_changes as edits
import quick_intent_router as router

class DeleteTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = str(Path(tmp.name)/"test.db")
        with closing(colleagues.connect(self.path)) as db, db:
            db.executemany("INSERT INTO colleague_contacts(id,uid,name,position,contact,notes) VALUES(?,?,?,?,?,?)", [
                (1,111,"Тест Один","QA","@one","Заметка"),
                (2,111,"Тест Два","QA","@two",""),
                (3,222,"Чужой","QA","@three","")])

    def rows(self):
        with closing(colleagues.connect(self.path)) as db:
            return [dict(r) for r in db.execute("SELECT * FROM colleague_contacts ORDER BY id")]

    def preview(self, text="Удали коллегу №1"):
        route=router.select(text)
        self.assertEqual(route.kind,"colleague_delete")
        return q.preview(self.path,111,route.command)["change"]

    def test_preview_archive_and_replay(self):
        old=self.rows()
        change=self.preview()
        self.assertEqual(self.rows(),old)
        self.assertEqual(q.apply(self.path,111,change)["deleted"],1)
        self.assertEqual(self.rows(),old[1:])
        self.assertEqual(q.apply(self.path,111,change)["deleted"],1)
        with closing(colleagues.connect(self.path)) as db:
            archives=db.execute("SELECT * FROM quick_colleague_deleted").fetchall()
            self.assertEqual(len(archives),1)
            self.assertEqual(json.loads(archives[0]["snapshot"]),old[0])

    def test_forgery_and_owner(self):
        old=self.rows()
        change=self.preview()
        for bad,uid in [(change,222),(dict(change,id=2),111),
                        (dict(change,version=2),111),(dict(change,extra=1),111),
                        (dict(change,signature="0"*64),111),(dict(change,id=True),111)]:
            with self.assertRaises(ValueError):
                q.apply(self.path,uid,bad)
        with self.assertRaises(edits.ColleagueNotFound):
            self.preview("Удали коллегу №3")
        self.assertEqual(self.rows(),old)

    def test_expiry_and_conflict(self):
        with patch.object(q.time,"time",return_value=1000):
            change=self.preview()
        with patch.object(q.time,"time",return_value=1300):
            with self.assertRaises(ValueError):
                q.apply(self.path,111,change)
        change=self.preview()
        with closing(colleagues.connect(self.path)) as db,db:
            db.execute("UPDATE colleague_contacts SET version=version+1 WHERE id=1")
        with self.assertRaises(edits.ColleagueConflict):
            q.apply(self.path,111,change)
        self.assertEqual(len(self.rows()),3)

    def test_ambiguous_and_mixed(self):
        self.assertEqual(self.preview('Удали коллегу «Тест Один»')["id"],1)
        with closing(colleagues.connect(self.path)) as db,db:
            db.execute("UPDATE colleague_contacts SET name='Тест Один' WHERE id=2")
        with self.assertRaises(edits.ColleagueConflict):
            self.preview('Удали коллегу «Тест Один»')
        for phrase in ("Удали всех коллег","Удали коллегу №1 и №2","Удали все напоминания","Удали коллегу №0"):
            with self.assertRaises(ValueError):
                router.select(phrase)
        self.assertEqual(router.select("Удали коллегу №1",enabled=False).kind,"capture")

    def test_archive_failure_rolls_back(self):
        change=self.preview()
        with closing(colleagues.connect(self.path)) as db,db:
            db.execute("CREATE TABLE quick_colleague_deleted(uid INTEGER,id INTEGER,deleted_at INTEGER,snapshot TEXT,PRIMARY KEY(uid,id))")
            db.execute("INSERT INTO quick_colleague_deleted VALUES(111,1,2147483647,'{}')")
        import sqlite3
        with self.assertRaises(sqlite3.IntegrityError):
            q.apply(self.path,111,change)
        self.assertEqual(len(self.rows()),3)

    def restore_preview(self, uid=111):
        route=router.select("Восстанови коллегу №1")
        self.assertEqual(route.kind,"colleague_restore")
        return q.preview_restore(self.path,uid,route.command)["change"]

    def test_restore_roundtrip_and_stale_delete(self):
        old=self.rows()
        deletion=self.preview()
        q.apply(self.path,111,deletion)
        change=self.restore_preview()
        self.assertEqual(self.rows(),old[1:])
        self.assertEqual(q.apply_restore(self.path,111,change)["restored"],1)
        self.assertEqual(self.rows(),[dict(old[0],version=2)]+old[1:])
        self.assertEqual(q.apply_restore(self.path,111,change)["restored"],1)
        q.apply(self.path,111,deletion)
        self.assertEqual(len(self.rows()),3)
        q.apply(self.path,111,self.preview())
        with self.assertRaises(edits.ColleagueConflict):
            q.apply_restore(self.path,111,dict(change,request_id="a"*32,signature=q._sign(111,dict({k:v for k,v in change.items() if k!="signature"},request_id="a"*32))))

    def test_restore_owner_expiry_duplicate(self):
        with patch.object(q.time,"time",return_value=1000):
            q.apply(self.path,111,self.preview())
            change=self.restore_preview()
            with self.assertRaises(ValueError):
                q.apply_restore(self.path,222,change)
            with self.assertRaises(edits.ColleagueNotFound):
                self.restore_preview(222)
            with closing(colleagues.connect(self.path)) as db,db:
                db.execute("UPDATE colleague_contacts SET name='Тест Один' WHERE id=2")
            with self.assertRaises(edits.ColleagueConflict):
                q.apply_restore(self.path,111,change)
        with patch.object(q.time,"time",return_value=1000+30*86400):
            with self.assertRaises(edits.ColleagueNotFound):
                self.restore_preview()

if __name__=="__main__":
    unittest.main()

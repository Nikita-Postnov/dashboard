"""Synthetic SQLite tests for confirmed expense deletion and restoration."""
import sqlite3
import tempfile
import unittest
from pathlib import Path
from contextlib import closing
from unittest.mock import patch
import quick_expense_delete as q
import quick_expense_changes as edits
import quick_intent_router as router

class ExpenseDeleteTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/"test.db"
        with closing(self.db()) as c,c:
            c.executescript("CREATE TABLE expenses(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER,amount REAL,category TEXT,note TEXT,day TEXT,created_ts INTEGER); CREATE TABLE expense_receipts(expense_id INTEGER,user_id INTEGER);")
            c.executemany("INSERT INTO expenses VALUES(?,?,?,?,?,?,?)",[(1,111,400.25,"food","Тест","2026-11-26",10),(2,222,200,"food","Чужой","2026-11-27",11),(3,111,500,"food","Чек","2026-11-27",12)])
            c.execute("INSERT INTO expense_receipts VALUES(3,111)")

    def db(self):
        return sqlite3.connect(self.path)

    def rows(self):
        with closing(self.db()) as c:
            return c.execute("SELECT * FROM expenses ORDER BY id").fetchall()

    def total(self):
        with closing(self.db()) as c:
            return c.execute("SELECT SUM(amount) FROM expenses WHERE user_id=111").fetchone()[0]

    def preview(self,text="Удали расход №1",uid=111):
        route=router.select(text)
        self.assertEqual(route.kind,"expense_delete_restore")
        return q.preview(self.db,uid,route.command,{"food":("food","x","Продукты")},str)["change"]

    def apply(self,change,uid=111):
        return q.apply(self.db,uid,change)

    def test_roundtrip_and_totals(self):
        old=self.rows()
        deletion=self.preview()
        self.assertEqual(self.rows(),old)
        self.assertEqual(self.apply(deletion)["deleted"],1)
        self.assertEqual(self.total(),500)
        self.assertEqual(self.apply(deletion)["deleted"],1)
        restore=self.preview("Восстанови расход №1")
        self.assertEqual(self.total(),500)
        result=self.apply(restore)
        self.assertNotEqual(result["id"],1)
        self.assertEqual(self.total(),900.25)
        self.assertEqual(self.rows()[-1],(result["id"],)+old[0][1:])
        self.assertEqual(self.apply(restore),result)
        self.apply(deletion)
        self.assertEqual(self.total(),900.25)
        with self.assertRaises(edits.ExpenseNotFound):
            self.preview("Восстанови расход №1")

    def test_owner_and_forgery(self):
        old=self.rows()
        change=self.preview()
        for bad,uid in [(change,222),(dict(change,id=2),111),(dict(change,action="restore"),111),(dict(change,expected_revision="a"*64),111),(dict(change,id=True),111),(dict(change,extra=1),111)]:
            with self.assertRaises(ValueError):
                self.apply(bad,uid)
        with self.assertRaises(edits.ExpenseNotFound):
            self.preview("Удали расход №2")
        self.assertEqual(self.rows(),old)

    def test_receipts_and_stale_preview(self):
        with self.assertRaises(edits.ExpenseConflict):
            self.preview("Удали расход №3")
        change=self.preview()
        with closing(self.db()) as c,c:
            c.execute("INSERT INTO expense_receipts VALUES(1,222)")
        with self.assertRaises(edits.ExpenseConflict):
            self.apply(change)
        with closing(self.db()) as c,c:
            c.execute("DELETE FROM expense_receipts WHERE expense_id=1")
            c.execute("UPDATE expenses SET amount=401 WHERE id=1")
        with self.assertRaises(edits.ExpenseConflict):
            self.apply(change)
        self.assertEqual(self.total(),901)

    def test_restore_duplicate_and_expiry(self):
        with patch.object(q.time,"time",return_value=1000):
            self.apply(self.preview())
            restore=self.preview("Восстанови расход №1")
            with self.assertRaises(edits.ExpenseNotFound):
                self.preview("Восстанови расход №1",222)
            with closing(self.db()) as c,c:
                c.execute("INSERT INTO expenses(user_id,amount,category,note,day,created_ts) VALUES(111,400.25,'food','Тест','2026-11-26',99)")
            with self.assertRaises(edits.ExpenseConflict):
                self.apply(restore)
        with patch.object(q.time,"time",return_value=1300):
            with self.assertRaises(ValueError):
                self.apply(restore)
        with patch.object(q.time,"time",return_value=1000+30*86400):
            with self.assertRaises(edits.ExpenseNotFound):
                self.preview("Восстанови расход №1")

    def test_atomic_rollback(self):
        change=self.preview()
        with closing(self.db()) as c,c:
            c.execute("CREATE TABLE quick_expense_deleted(uid INTEGER,id INTEGER,deleted_at INTEGER,generation TEXT,snapshot TEXT,PRIMARY KEY(uid,id))")
            c.execute("INSERT INTO quick_expense_deleted VALUES(111,1,2147483647,'x','{}')")
        with self.assertRaises(sqlite3.IntegrityError):
            self.apply(change)
        self.assertEqual(self.total(),900.25)

    def test_unsupported_and_manual(self):
        for phrase in ("Удали все расходы","Удали расход №1 и №2","Восстанови все расходы","Удали все напоминания"):
            with self.assertRaises(ValueError):
                router.select(phrase)
        self.assertEqual(router.select("Удали расход №1",enabled=False).kind,"capture")
        self.assertEqual(router.select("Такси 400").kind,"capture")

if __name__=="__main__":
    unittest.main()

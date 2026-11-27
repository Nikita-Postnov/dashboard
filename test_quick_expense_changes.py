"""Synthetic SQLite only; exact expense edits and receipt isolation."""
import sqlite3
import tempfile
import unittest
from pathlib import Path
from datetime import date
import quick_expense_changes as q
import quick_intent_router as router

TODAY=date(2026,11,27)
CATS={"food":("food","x","Продукты"),"transport":("transport","x","Транспорт")}
class ExpenseTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/"expenses.db"
        with self.db() as c:
            c.executescript("CREATE TABLE expenses(id INTEGER PRIMARY KEY,user_id INTEGER,amount REAL,category TEXT,note TEXT,day TEXT,created_ts INTEGER); CREATE TABLE expense_receipts(expense_id INTEGER,user_id INTEGER);")
            c.executemany("INSERT INTO expenses VALUES(?,?,?,?,?,?,?)",[(1,111,400,"transport","Такси","2026-11-26",10),(2,333,200,"food","Чужой","2026-11-27",11),(3,111,500,"food","Чек","2026-11-27",12)])
            c.execute("INSERT INTO expense_receipts VALUES(3,111)")
    def db(self):
        return sqlite3.connect(self.path)
    def row(self,id=1):
        with self.db() as c:return c.execute("SELECT * FROM expenses WHERE id=?",(id,)).fetchone()
    def preview(self,phrase,uid=111):
        route=router.select(phrase)
        self.assertEqual(route.kind,"expense_exact")
        return q.preview(self.db,uid,route.command,TODAY,CATS,str)
    def apply(self,change,uid=111):
        return q.apply(self.db,uid,change,TODAY,CATS)
    def test_amount_preview_apply_and_conflict(self):
        old=self.row()
        a=self.preview("Измени сумму расхода №1 на 1 500,25 рублей")
        self.assertEqual(self.row(),old)
        self.assertEqual(a["change"]["value"],"1500.25")
        self.assertEqual(self.apply(a["change"])["count"],1)
        self.assertEqual(self.row(),old[:2]+(1500.25,)+old[3:])
        with self.assertRaises(q.ExpenseConflict):self.apply(a["change"])
        self.assertNotIn("change",self.preview("Измени сумму расхода №1 на 1500,25"))
    def test_category_description_and_date(self):
        for cmd,index,value in [('Измени категорию расхода №1 на «Продукты»',3,"food"),('Измени описание расхода №1 на «Покупки домой»',4,"Покупки домой"),("Измени дату расхода №1 на 31.10.2026",5,"2026-10-31")]:
            before=self.row()
            self.apply(self.preview(cmd)["change"])
            self.assertEqual(self.row(),before[:index]+(value,)+before[index+1:])
        with self.db() as c:
            self.assertEqual(c.execute("SELECT sum(amount) FROM expenses WHERE user_id=111 AND day LIKE '2026-11%'").fetchone()[0],500)
            self.assertEqual(c.execute("SELECT sum(amount) FROM expenses WHERE user_id=111 AND day LIKE '2026-10%'").fetchone()[0],400)
    def test_relative_dates(self):
        self.assertNotIn("change",self.preview("Измени дату расхода №1 на вчера"))
        self.assertEqual(self.preview("Измени дату расхода №1 на 25 ноября 2026 года")["change"]["value"],"2026-11-25")
    def test_invalid_values_fail_closed(self):
        for text in ("Измени сумму расхода №1 на -10","Измени сумму расхода №1 на 1,234","Измени сумму расхода №1 на 0","Измени дату расхода №1 на завтра","Измени дату расхода №1 на 31.02.2026","Измени категорию расхода №1 на «Несуществующая»","Измени описание расхода №1 на «Новый» и удали №2","Измени сумму всех расходов на 5"):
            with self.subTest(text=text),self.assertRaises(ValueError):self.preview(text)
    def test_owner_receipt_and_forged_payload(self):
        old=self.row()
        change=self.preview("Измени сумму расхода №1 на 450")["change"]
        with self.assertRaises(q.ExpenseNotFound):self.apply(change,333)
        with self.assertRaises(q.ExpenseConflict):self.preview("Измени сумму расхода №3 на 450")
        with self.assertRaises(ValueError):self.apply(dict(change,action="user_id"))
        with self.assertRaises(ValueError):self.apply(dict(change,value=True))
        with self.db() as c:c.execute("INSERT INTO expense_receipts VALUES(1,111)")
        with self.assertRaises(q.ExpenseConflict):self.apply(change)
        self.assertEqual(self.row(),old)
    def test_manual_and_creation_unchanged(self):
        self.assertEqual(router.select("Измени сумму расхода №1 на 450",enabled=False).kind,"capture")
        self.assertEqual(router.select("Такси 450").kind,"capture")
if __name__=="__main__":
    unittest.main()

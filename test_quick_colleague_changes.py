"""Exact colleague edits, owner isolation and duplicate checks on temporary SQLite."""
import tempfile
import unittest
from pathlib import Path
from contextlib import closing
import colleagues
import quick_colleague_changes as q
import quick_intent_router as router

class ColleagueTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=str(Path(tmp.name)/"contacts.db")
        with closing(colleagues.connect(self.path)) as db,db:
            db.executemany("INSERT INTO colleague_contacts(id,uid,name,position,contact,notes) VALUES(?,?,?,?,?,?)",[
                (1,111,"Иван Тестов","QA","@ivan","Первая заметка"),
                (2,111,"Анна Тестова","Инженер","+7 900 123 45 67",""),
                (3,333,"Чужой коллега","QA","@other","")])

    def row(self,rid=1):
        with closing(colleagues.connect(self.path)) as db:
            return dict(db.execute("SELECT * FROM colleague_contacts WHERE id=?",(rid,)).fetchone())

    def preview(self,phrase,uid=111):
        route=router.select(phrase)
        self.assertEqual(route.kind,"colleague_exact")
        return q.preview(self.path,uid,route.command)

    def apply(self,change,uid=111):
        return q.apply(self.path,uid,change)

    def test_text_fields_and_versions(self):
        for cmd,field,value in [
            ('Измени ФИО коллеги №1 на «Иван Сергеевич Тестов»',"name","Иван Сергеевич Тестов"),
            ('Измени должность коллеги «Иван Сергеевич Тестов» на «Старший QA»',"position","Старший QA"),
            ('Измени контакт коллеги №1 на «@ivan_new»',"contact","@ivan_new"),
            ('Измени заметки коллеги №1 на «Новая\nзаметка»',"notes","Новая\nзаметка")]:
            old=self.row()
            answer=self.preview(cmd)
            self.assertEqual(self.row(),old)
            self.assertEqual(answer["change"]["version"],old["version"])
            self.assertEqual(self.apply(answer["change"])["count"],1)
            self.assertEqual(self.row(),dict(old,**{field:value,"version":old["version"]+1}))
            with self.assertRaises(q.ColleagueConflict):
                self.apply(answer["change"])
        self.assertEqual(self.row(3)["name"],"Чужой коллега")

    def test_pin_and_noop(self):
        old=self.row()
        self.apply(self.preview("Закрепи коллегу №1")["change"])
        self.assertEqual(self.row(),dict(old,pinned=1,version=2))
        self.assertNotIn("change",self.preview("Закрепи коллегу №1"))
        self.apply(self.preview("Открепи коллегу №1")["change"])
        self.assertEqual(self.row(),dict(old,version=3))

    def test_owner_and_invalid_payload(self):
        old=self.row()
        change=self.preview('Измени имя коллеги №1 на «Новое имя»')["change"]
        with self.assertRaises(q.ColleagueNotFound):
            self.apply(change,333)
        with self.assertRaises(q.ColleagueNotFound):
            self.preview("Закрепи коллегу №3")
        for bad in (dict(change,action="uid"),dict(change,value=False),dict(change,version=True),dict(change,uid=333)):
            with self.assertRaises(ValueError):
                self.apply(bad)
        self.assertEqual(self.row(),old)

    def test_duplicate_and_concurrent_duplicate(self):
        for phrase in ('Измени имя коллеги №1 на «анна тестова»','Измени контакт коллеги №1 на «+79001234567»'):
            with self.assertRaises(q.ColleagueConflict):
                self.preview(phrase)
        change=self.preview('Измени контакт коллеги №1 на «@new»')["change"]
        with closing(colleagues.connect(self.path)) as db,db:
            db.execute("UPDATE colleague_contacts SET contact='@new',version=version+1 WHERE id=2")
        with self.assertRaises(q.ColleagueConflict):
            self.apply(change)
        self.assertEqual(self.row()["contact"],"@ivan")

    def test_ambiguous_names_and_malformed_commands(self):
        with closing(colleagues.connect(self.path)) as db,db:
            db.execute("UPDATE colleague_contacts SET name='Иван Тестов' WHERE id=2")
        with self.assertRaises(q.ColleagueConflict):
            self.preview('Закрепи коллегу «Иван Тестов»')
        self.assertIn("change",self.preview("Закрепи коллегу №1"))
        for phrase in ("Закрепи всех коллег","Измени имя коллеги №1 на « »","Закрепи коллегу №1 и открепи №2","Измени контакт коллеги №1 на «"+("x"*501)+"»"):
            with self.subTest(phrase=phrase),self.assertRaises(ValueError):
                router.select(phrase)

    def test_creation_manual_and_notes_not_confused(self):
        self.assertEqual(router.select("Закрепи коллегу №1",enabled=False).kind,"capture")
        self.assertEqual(router.select("Добавь в коллеги Иван Тестов").kind,"capture")
        self.assertEqual(router.select("Закрепи заметку №1").kind,"note_exact")

if __name__=="__main__":
    unittest.main()

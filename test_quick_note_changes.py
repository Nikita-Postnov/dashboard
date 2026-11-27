"""Exact note edits on synthetic temporary files only."""
import json
import tempfile
import unittest
from pathlib import Path
from fastapi import HTTPException
import quick_note_changes as q
import quick_intent_router as router
import quick_notes
import record_history as H
from record_management import Management

class NoteEditTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path=Path(self.tmp.name)/"notes.json"
        self.original={"id":7,"text":"Старый текст","tags":["Личное"],"pinned":False,"user_id":111,
                       "attachments":[{"id":"synthetic","name":"file"}]}
        self.foreign={"id":7,"text":"Чужая","user_id":333}
        self.meme={"id":8,"text":"Мем","collection":"memes","user_id":111}
        self.path.write_text(json.dumps([self.original,self.foreign,self.meme]))
        self.service=Management({"_NOTES_PATH":str(self.path),"_note_owned":lambda n,u:n.get("user_id")==u})

    def preview(self, phrase):
        route=router.select(phrase)
        self.assertEqual(route.kind,"note_exact")
        return q.preview(route.command,self.service.read(111,"note")[-1])

    def saved(self):
        return json.loads(self.path.read_text())

    def test_text_preview_confirmation_history_and_attachment(self):
        before=self.path.read_bytes()
        answer=self.preview('Измени текст заметки №7 на «Новый\nтекст»')
        self.assertEqual(self.path.read_bytes(),before)
        self.assertIn("Станет: Новый\nтекст",answer["lines"])
        change=answer["change"]
        self.assertEqual(change["expected"][0]["revision"],H.revision(self.original,"note"))
        self.assertEqual(self.service.bulk(111,change)["count"],1)
        item,foreign,meme=self.saved()
        self.assertEqual(item["text"],"Новый\nтекст")
        self.assertEqual(item["attachments"],self.original["attachments"])
        self.assertEqual(item["_history"][-1]["state"]["text"],"Старый текст")
        self.assertEqual(foreign,self.foreign)
        self.assertEqual(meme,self.meme)
        with self.assertRaises(HTTPException) as error:self.service.bulk(111,change)
        self.assertEqual(error.exception.status_code,409)

    def test_tags_and_noop(self):
        change=self.preview('Добавь тег «#Работа» к заметке «Старый текст»')["change"]
        self.service.bulk(111,change)
        self.assertEqual(self.saved()[0]["tags"],["Личное","Работа"])
        self.assertNotIn("change",self.preview('Добавь тег «работа» к заметке №7'))
        self.service.bulk(111,self.preview('Убери тег «РАБОТА» у заметки №7')["change"])
        self.assertEqual(self.saved()[0]["tags"],["Личное"])
        self.assertNotIn("change",self.preview('Убери тег «Работа» у заметки №7'))

    def test_pin_explicit_not_toggle(self):
        change=self.preview("Закрепи заметку №7")["change"]
        self.service.bulk(111,change)
        self.assertTrue(self.saved()[0]["pinned"])
        self.assertEqual(self.saved()[0]["pin_order"],1)
        self.assertNotIn("change",self.preview("Закрепи заметку №7"))
        self.service.bulk(111,self.preview("Открепи заметку №7")["change"])
        self.assertFalse(self.saved()[0]["pinned"])

    def test_owner_meme_and_invalid_changes(self):
        before=self.path.read_bytes()
        change=self.preview("Закрепи заметку №7")["change"]
        with self.assertRaises(HTTPException):self.service.bulk(333,change)
        with self.assertRaises(HTTPException):self.service.bulk(111,change,legacy=True)
        for bad in (dict(change,value="true"),dict(change,ids=[7,8]),dict(change,expected=[])):
            with self.assertRaises(HTTPException):self.service.bulk(111,bad)
        forged=dict(change,ids=[8],expected=[{"id":8,"revision":H.revision(self.meme,"note")}])
        with self.assertRaises(HTTPException):self.service.bulk(111,forged)
        with self.assertRaises(ValueError):self.preview("Закрепи заметку №8")
        self.assertEqual(self.path.read_bytes(),before)

    def test_ambiguous_and_malformed_commands(self):
        for phrase in ("Закрепи все заметки","Измени текст заметки №7 на « »",
                       "Закрепи заметку №7 и открепи №8","Убери тег «#» у заметки №7"):
            with self.subTest(phrase=phrase),self.assertRaises(ValueError):router.select(phrase)
        rows=self.service.read(111,"note")[-1]
        rows.append((None,dict(self.original,id=9)))
        with self.assertRaises(ValueError):q.preview(q.parse('Закрепи заметку «Старый текст»'),rows)

    def test_existing_append_and_manual_mode_preserved(self):
        text="Допиши в заметку №7: новая строка"
        self.assertEqual(router.select(text).kind,"capture")
        self.assertEqual(quick_notes.parse_command(text),{"note_id":7,"text":"новая строка"})
        self.assertEqual(router.select("Закрепи заметку №7",enabled=False).kind,"capture")

if __name__=="__main__":
    unittest.main()

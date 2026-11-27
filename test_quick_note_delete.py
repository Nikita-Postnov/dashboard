"""Synthetic note archive tests; no live records or attachment directories."""
import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import quick_note_delete as q
import quick_intent_router as router
import record_history
from record_management import Management

class NoteArchiveTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.path=self.root/"notes.json"
        self.attach=self.root/"attachments"
        self.directory=self.attach/"7"
        self.directory.mkdir(parents=True)
        self.file=self.directory/"abc_file.txt"
        self.file.write_bytes(b"synthetic attachment")
        self.note={"id":7,"user_id":111,"text":"Тест","tags":["Работа"],"pinned":True,"pin_order":3,
                   "record_uid":"synthetic-record","_history":[{"version":"old","state":{"text":"Раньше","tags":[]}}],
                   "attachments":[{"id":"abc","name":"file.txt"}]}
        self.foreign={"id":8,"user_id":222,"text":"Чужая"}
        self.meme={"id":9,"user_id":111,"collection":"memes","text":"Мем"}
        self.path.write_text(json.dumps([self.note,self.foreign,self.meme]),encoding="utf-8")
        self.service=Management({"_NOTES_PATH":str(self.path),"_note_owned":lambda n,u:n.get("user_id")==u})
    def rows(self):
        return json.loads(self.path.read_text(encoding="utf-8"))
    def preview(self,phrase="Удали заметку №7",uid=111):
        route=router.select(phrase)
        self.assertEqual(route.kind,"note_delete_restore")
        return q.preview(self.service,self.attach,uid,route.command)["change"]
    def apply(self,change,uid=111):
        return q.apply(self.service,self.attach,uid,change)
    def test_roundtrip_after_original_attachment_cleanup(self):
        before=self.path.read_bytes()
        deletion=self.preview()
        self.assertEqual(self.path.read_bytes(),before)
        self.apply(deletion)
        self.assertEqual([x["id"] for x in self.rows()],[8,9])
        self.assertEqual(self.apply(deletion)["deleted"],1)
        shutil.rmtree(self.directory)
        restore=self.preview("Восстанови заметку №7")
        result=self.apply(restore)
        self.assertEqual(result["id"],7)
        self.assertEqual(self.apply(restore),result)
        self.assertEqual(self.file.read_bytes(),b"synthetic attachment")
        item=next(x for x in self.rows() if x["id"]==7)
        self.assertEqual({k:item[k] for k in self.note},self.note)
        self.assertNotEqual(record_history.revision(item,"note"),record_history.revision(self.note,"note"))
        self.apply(deletion)
        self.assertEqual(len(self.rows()),3)
    def test_forgery_and_owner(self):
        change=self.preview()
        for bad,uid in [(change,222),(dict(change,id=8),111),(dict(change,action="restore"),111),(dict(change,extra=1),111)]:
            with self.assertRaises(ValueError):
                self.apply(bad,uid)
        for phrase in ("Удали заметку №8","Удали заметку №9"):
            with self.assertRaises(ValueError):
                self.preview(phrase)
        self.assertEqual(len(self.rows()),3)
    def test_changed_or_missing_attachment(self):
        change=self.preview()
        self.file.write_bytes(b"changed")
        with self.assertRaises(ValueError):
            self.apply(change)
        self.file.unlink()
        with self.assertRaises(OSError):
            self.preview()
        self.assertEqual(len(self.rows()),3)
    def test_archive_failure_keeps_active_note(self):
        change=self.preview()
        with patch.object(q,"_copy_files",side_effect=OSError("synthetic failure")):
            with self.assertRaises(OSError):
                self.apply(change)
        self.assertEqual(len(self.rows()),3)
        self.assertEqual(self.file.read_bytes(),b"synthetic attachment")
    def test_write_failure_keeps_archive(self):
        change=self.preview()
        with patch.object(self.service,"save",side_effect=OSError("synthetic failure")):
            with self.assertRaises(OSError):
                self.apply(change)
        self.assertEqual(len(self.rows()),3)
        self.assertTrue((q._slot(self.service,111,7)/"archive.json").is_file())
        self.assertEqual((q._slot(self.service,111,7)/"files"/self.file.name).read_bytes(),self.file.read_bytes())
    def test_corrupt_archive_and_expiry(self):
        with patch.object(q.time,"time",return_value=1000):
            self.apply(self.preview())
            restore=self.preview("Восстанови заметку №7")
            with self.assertRaises(ValueError):
                self.preview("Восстанови заметку №7",222)
            archived=q._slot(self.service,111,7)/"files"/self.file.name
            archived.write_bytes(b"corrupt")
            with self.assertRaises(ValueError):
                self.apply(restore)
            archived.write_bytes(self.file.read_bytes())
        with patch.object(q.time,"time",return_value=1000+30*86400):
            with self.assertRaises(ValueError):
                self.preview("Восстанови заметку №7")
        self.assertEqual(len(self.rows()),2)
    def test_conflicting_file(self):
        self.apply(self.preview())
        restore=self.preview("Восстанови заметку №7")
        self.file.write_bytes(b"conflict")
        with self.assertRaises(ValueError):
            self.apply(restore)
        self.assertEqual(self.file.read_bytes(),b"conflict")
        self.assertEqual(len(self.rows()),2)
    def test_mass_and_manual(self):
        for text in ("Удали все заметки","Удали заметку №7 и №8","Восстанови все заметки"):
            with self.assertRaises(ValueError):
                router.select(text)
        self.assertEqual(router.select("Удали заметку №7",enabled=False).kind,"capture")

if __name__=="__main__":
    unittest.main()

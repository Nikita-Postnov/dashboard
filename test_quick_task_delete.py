"""Synthetic task and reminder storage, never production data."""
import json
import sqlite3
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from contextlib import closing

import quick_task_delete as q
import quick_intent_router as router
import record_history
from record_management import Management

class TaskArchiveTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.path=self.root/"todos.json"
        self.db=self.root/"test.db"
        self.notes=self.root/"notes.json"
        self.attach=self.root/"attachments"
        self.directory=self.attach/"todo_7"
        self.directory.mkdir(parents=True)
        self.file=self.directory/"abc_file.txt"
        self.file.write_bytes(b"synthetic attachment")
        self.task={"id":7,"text":"Тест","done":False,"priority":"high","deadline_at":None,
                   "record_uid":"task-identity","subtasks":[{"id":"a","text":"Шаг","done":True}],
                   "_history":[{"version":"old","state":{"text":"Раньше"}}],
                   "attachments":[{"id":"abc","name":"file.txt"}]}
        self.foreign={"id":8,"text":"Чужая"}
        self.write({"111":{"work":[self.task]},"222":{"default":[self.foreign]}})
        with closing(sqlite3.connect(self.db)) as c,c:
            c.execute("CREATE TABLE todo_auto_reminders(user_id INTEGER,record_uid TEXT,reminder_id INTEGER)")
            c.execute("INSERT INTO todo_auto_reminders VALUES(222,'foreign',99)")
        self.service=Management({"_TODOS_PATH":str(self.path),"_NOTES_PATH":str(self.notes),
                                 "DB_PATH":str(self.db),"_todos_container":lambda d,u:d.setdefault(str(u),{})})
    def write(self,data):
        self.path.write_text(json.dumps(data),encoding="utf-8")
    def rows(self):
        return json.loads(self.path.read_text(encoding="utf-8"))
    def preview(self,phrase="Удали задачу №7",uid=111):
        route=router.select(phrase)
        self.assertEqual(route.kind,"task_delete_restore")
        return q.preview(self.service,self.attach,uid,route.command)["change"]
    def apply(self,change,uid=111):
        return q.apply(self.service,self.attach,uid,change)
    def test_roundtrip(self):
        original=self.path.read_bytes()
        deletion=self.preview()
        self.assertEqual(self.path.read_bytes(),original)
        self.assertEqual(self.apply(deletion)["deleted"],1)
        self.assertEqual(self.apply(deletion)["deleted"],1)
        self.assertEqual(self.rows()["111"]["work"],[])
        shutil.rmtree(self.directory)
        restore=self.preview("Восстанови задачу №7")
        result=self.apply(restore)
        self.assertEqual(result["id"],7)
        self.assertEqual(self.apply(restore),result)
        self.assertEqual(self.file.read_bytes(),b"synthetic attachment")
        item=self.rows()["111"]["work"][0]
        self.assertEqual({k:item[k] for k in self.task},self.task)
        self.assertNotEqual(record_history.revision(item,"todo","work"),record_history.revision(self.task,"todo","work"))
        self.apply(deletion)
        self.assertEqual(len(self.rows()["111"]["work"]),1)
        self.assertEqual(self.rows()["222"]["default"],[self.foreign])
    def test_dependency_deadline_and_mapping(self):
        original=self.rows()
        changed=self.rows()
        changed["111"]["work"][0]["deadline_at"]=2000000000
        self.write(changed)
        with self.assertRaises(ValueError):
            self.preview()
        self.write(original)
        change=self.preview()
        with closing(sqlite3.connect(self.db)) as c,c:
            c.execute("INSERT INTO todo_auto_reminders VALUES(111,'task-identity',10)")
        with self.assertRaises(ValueError):
            self.apply(change)
        self.assertEqual(self.rows(),original)
    def test_link_guard(self):
        change=self.preview()
        with closing(sqlite3.connect(self.root/"miniapp_records.db")) as c,c:
            c.execute("CREATE TABLE links(uid INTEGER,a TEXT,b TEXT)")
            c.execute("INSERT INTO links VALUES(111,'note:1:x','todo:7:task-identity')")
        with self.assertRaises(ValueError):
            self.apply(change)
        with self.assertRaises(ValueError):
            self.preview()
        self.assertEqual(self.rows()["111"]["work"],[self.task])
    def test_owner_forgery_and_global_collision(self):
        change=self.preview()
        for bad,uid in [(change,222),(dict(change,id=8),111),(dict(change,action="restore"),111),(dict(change,extra=1),111)]:
            with self.assertRaises(ValueError):
                self.apply(bad,uid)
        with self.assertRaises(ValueError):
            self.preview("Удали задачу №8")
        data=self.rows()
        data["222"]["default"].append({"id":7,"text":"Совпадающий номер"})
        self.write(data)
        with self.assertRaises(ValueError):
            self.apply(change)
    def test_reused_id_restore_blocked(self):
        self.apply(self.preview())
        data=self.rows()
        data["111"]["work"].append({"id":7,"text":"Новая"})
        self.write(data)
        with self.assertRaises(ValueError):
            self.preview("Восстанови задачу №7")
        self.assertTrue((q._slot(self.service,111,7)/"archive.json").is_file())
    def test_failure_and_expiry(self):
        change=self.preview()
        with patch.object(q.archive,"_copy_files",side_effect=OSError("synthetic failure")):
            with self.assertRaises(OSError):
                self.apply(change)
        self.assertEqual(self.rows()["111"]["work"],[self.task])
        with patch.object(q.time,"time",return_value=1000):
            self.apply(self.preview())
            self.preview("Восстанови задачу №7")
        with patch.object(q.time,"time",return_value=1000+30*86400):
            with self.assertRaises(ValueError):
                self.preview("Восстанови задачу №7")
    def test_mass_and_manual(self):
        for phrase in ("Удали все задачи","Удали задачу №7 и №8","Восстанови все задачи"):
            with self.assertRaises(ValueError):
                router.select(phrase)
        self.assertEqual(router.select("Удали задачу №7",enabled=False).kind,"capture")

if __name__=="__main__":
    unittest.main()

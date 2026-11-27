import json
import sqlite3
import tempfile
import threading
import time
import unittest
from pathlib import Path
from contextlib import closing

import attachment_cleanup as q
import quick_notes

class CleanupTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root=Path(tmp.name)
        self.attach=root/"attachments"
        self.attach.mkdir()
        self.notes=root/"notes.json"
        self.todos=root/"todos.json"
        self.db=root/"reminders.sqlite"
        self.notes.write_text("[]")
        self.todos.write_text("{}")
        with closing(sqlite3.connect(self.db)) as c,c:
            c.execute("CREATE TABLE reminders(id INTEGER PRIMARY KEY)")
        self.now=time.time()+q._GRACE+60
    def folder(self,name):
        p=self.attach/name
        p.mkdir()
        (p/"file.txt").write_text("synthetic")
        return p
    def run_cleanup(self,notes=(),todos=(),now=None):
        return q.cleanup(self.attach,self.notes,self.todos,self.db,lambda:set(notes),lambda:set(todos),self.now if now is None else now)
    def test_live_pending_and_orphan(self):
        self.notes.write_text(json.dumps([{"id":1}]))
        self.todos.write_text(json.dumps({"111":{"work":[{"id":2}]},"old":[{"id":3}]}))
        with closing(sqlite3.connect(self.db)) as c,c:
            c.execute("INSERT INTO reminders VALUES(4)")
        keep=[self.folder(n) for n in ("1","todo_2","todo_3","rem_4","5","todo_6","other")]
        remove=[self.folder(n) for n in ("7","todo_8","rem_9")]
        self.assertEqual(self.run_cleanup(notes=("5",),todos=("todo_6",)),3)
        self.assertTrue(all(p.exists() for p in keep))
        self.assertTrue(all(not p.exists() for p in remove))
    def test_recent_and_unknown_folders(self):
        keep=[self.folder(n) for n in ("1","todo_2","rem_3","todo_other")]
        self.assertEqual(self.run_cleanup(now=time.time()),0)
        self.assertTrue(all(p.exists() for p in keep))
    def test_corrupt_missing_storage(self):
        keep=[self.folder(n) for n in ("1","todo_2","rem_3")]
        self.notes.write_text("{")
        self.todos.unlink()
        self.db.unlink()
        self.assertEqual(self.run_cleanup(),0)
        self.assertTrue(all(p.exists() for p in keep))
    def test_malformed_record(self):
        p=self.folder("1")
        self.notes.write_text('[{"text":"bad"}]')
        self.assertEqual(self.run_cleanup(),0)
        self.assertTrue(p.exists())
    def test_archived_reminder(self):
        p=self.folder("rem_1")
        with closing(sqlite3.connect(self.db)) as c,c:
            c.execute("CREATE TABLE quick_reminder_archive(id INTEGER)")
            c.execute("INSERT INTO quick_reminder_archive VALUES(1)")
        self.assertEqual(self.run_cleanup(),0)
        self.assertTrue(p.exists())
    def test_note_publish_during_cleanup(self):
        self._publish_json(self.notes,"1",[{"id":1}])
    def test_todo_publish_during_cleanup(self):
        self._publish_json(self.todos,"todo_1",{"111":{"work":[{"id":1}]}})
    def _publish_json(self,path,name,data):
        started=threading.Event()
        finished=threading.Event()
        errors=[]
        def sweep():
            started.set()
            try:
                self.run_cleanup()
            except Exception as e:
                errors.append(e)
            finally:
                finished.set()
        with quick_notes._locked(path):
            p=self.folder(name)
            t=threading.Thread(target=sweep)
            t.start()
            self.assertTrue(started.wait(2))
            self.assertFalse(finished.wait(0.05))
            path.write_text(json.dumps(data))
        t.join(5)
        self.assertFalse(t.is_alive())
        self.assertEqual(errors,[])
        self.assertTrue(p.exists())
    def test_reminder_publish_during_cleanup(self):
        started=threading.Event()
        finished=threading.Event()
        def sweep():
            started.set()
            self.run_cleanup()
            finished.set()
        with closing(sqlite3.connect(self.db)) as c,c:
            c.execute("BEGIN IMMEDIATE")
            c.execute("INSERT INTO reminders VALUES(1)")
            p=self.folder("rem_1")
            t=threading.Thread(target=sweep)
            t.start()
            self.assertTrue(started.wait(2))
            self.assertFalse(finished.wait(0.05))
        t.join(5)
        self.assertFalse(t.is_alive())
        self.assertTrue(finished.is_set())
        self.assertTrue(p.exists())

if __name__=="__main__":
    unittest.main()

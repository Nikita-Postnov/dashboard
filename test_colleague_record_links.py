import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from fastapi import HTTPException

import colleagues
import quick_colleague_delete as archive
from record_features import Records

class ColleagueLinksTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root=Path(temp.name)
        self.db=root/"reminders.db"
        self.notes=root/"notes.json"
        self.todos=root/"todos.json"
        self.notes.write_text(json.dumps([{"id":1,"user_id":111,"text":"Synthetic note"},{"id":2,"user_id":222,"text":"Foreign note"}]))
        self.todos.write_text(json.dumps({"111":{"default":[{"id":1,"text":"Synthetic task"}]}}))
        with closing(colleagues.connect(self.db)) as db,db:
            db.executemany("INSERT INTO colleague_contacts(id,uid,name,position,contact,notes) VALUES(?,?,?,?,?,?)",[(1,111,"Тест Один","QA","private","private notes"),(2,222,"Чужой","","","")])
            db.execute("CREATE TABLE reminders(id INTEGER PRIMARY KEY,user_id INTEGER,enabled INTEGER,text TEXT,next_run_utc_ts INTEGER,created_at_utc_ts INTEGER)")
            db.execute("INSERT INTO reminders VALUES(1,111,1,'Test reminder',2000000000,1900000000)")
        self.store=Records({"DB_PATH":self.db,"_NOTES_PATH":self.notes,"_TODOS_PATH":self.todos,"_ADMIN_USER_ID":0,
            "_read_json":lambda p:json.loads(Path(p).read_text()),"_note_owned":lambda item,uid:item.get("user_id")==uid,
            "ENABLED_ACTIVE":1,"ENABLED_PAUSED":2})
    def link(self,kind="note",rid=1,uid=111):
        return self.store.link(uid,{"type":"colleague","id":1},{"type":kind,"id":rid})
    def test_bidirectional_links_and_idempotency(self):
        for kind in ("note","todo","reminder"):
            self.link(kind)
            self.link(kind)
            self.assertEqual(self.store.linked(111,kind,1),[{"type":"colleague","id":1,"text":"Тест Один"}])
        self.assertEqual({item["type"] for item in self.store.linked(111,"colleague",1)},{"note","todo","reminder"})
        self.store.unlink(111,{"type":"colleague","id":1},{"type":"todo","id":1})
        self.assertEqual(self.store.linked(111,"todo",1),[])
    def test_owner_isolation_and_minimal_public_data(self):
        self.link()
        self.assertEqual([x for x in self.store.candidates(111) if x["type"]=="colleague"],[{"type":"colleague","id":1,"text":"Тест Один"}])
        for args in ((222,"colleague",1),(111,"colleague",2)):
            with self.assertRaises(HTTPException) as ctx:
                self.store.get(*args)
            self.assertEqual(ctx.exception.status_code,404)
        with self.assertRaises(HTTPException):
            self.link("note",2)
        self.assertEqual(self.store.linked(222,"colleague",2),[])
    def test_rename_and_archive_restore_preserve_identity(self):
        self.link()
        key=self.store.identity(111,"colleague",1)
        with closing(colleagues.connect(self.db)) as db,db:
            db.execute("UPDATE colleague_contacts SET name='Renamed',version=version+1 WHERE id=1")
        self.assertEqual(self.store.identity(111,"colleague",1),key)
        self.assertEqual(self.store.linked(111,"note",1)[0]["text"],"Renamed")
        delete=archive.preview(self.db,111,{"id":1})["change"]
        archive.apply(self.db,111,delete)
        self.assertEqual(self.store.linked(111,"note",1),[])
        restore=archive.preview_restore(self.db,111,{"id":1})["change"]
        archive.apply_restore(self.db,111,restore)
        self.assertEqual(self.store.identity(111,"colleague",1),key)
        self.assertEqual(self.store.linked(111,"note",1)[0]["text"],"Renamed")
    def test_reused_id_never_inherits_relation(self):
        self.link()
        old=self.store.identity(111,"colleague",1)
        with closing(colleagues.connect(self.db)) as db,db:
            db.execute("DELETE FROM colleague_contacts WHERE id=1")
            db.execute("INSERT INTO colleague_contacts(id,uid,name,position,contact,notes) VALUES(1,111,'New card','','','')")
        self.assertNotEqual(self.store.identity(111,"colleague",1),old)
        self.assertEqual(self.store.linked(111,"note",1),[])
        self.assertEqual(self.store.linked(111,"colleague",1),[])
        with self.assertRaises(ValueError):
            self.store.validate_source(111,{"type":"colleague","id":1,"key":old})
    def test_old_schema_read_without_migration(self):
        other=Path(self.db).with_name("legacy.db")
        with closing(sqlite3.connect(other)) as db,db:
            db.execute("CREATE TABLE colleague_contacts(id INTEGER PRIMARY KEY AUTOINCREMENT,uid INTEGER,name TEXT,position TEXT,contact TEXT,notes TEXT,version INTEGER DEFAULT 1)")
            db.execute("INSERT INTO colleague_contacts(uid,name,position,contact,notes) VALUES(111,'Legacy','','','')")
        self.store.env["DB_PATH"]=other
        self.assertEqual(self.store.collection(111,"colleague")[0]["record_uid"],None)
        with closing(sqlite3.connect(other)) as db:
            self.assertNotIn("record_uid",{row[1] for row in db.execute("PRAGMA table_info(colleague_contacts)")})
        self.assertTrue(self.store.identity(111,"colleague",1).startswith("colleague:1:"))
        self.assertTrue(self.store.collection(111,"colleague")[0]["record_uid"])

if __name__=="__main__":
    unittest.main()

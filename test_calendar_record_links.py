import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from fastapi import HTTPException

import colleagues
import personal_calendar as pc
from record_features import Records

class CalendarLinkTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root=Path(temp.name)
        self.db=root/"calendar.sqlite"
        self.notes=root/"notes.json"
        self.todos=root/"todos.json"
        self.notes.write_text(json.dumps([{"id":1,"user_id":111,"text":"Note"}]))
        self.todos.write_text(json.dumps({"111":{"default":[{"id":1,"text":"Task"}]}}))
        self.event=pc.create(self.db,111,"Synthetic meeting","2026-12-01T12:00")["id"]
        self.foreign=pc.create(self.db,222,"Foreign event","2026-12-02T12:00")["id"]
        with closing(colleagues.connect(self.db)) as db,db:
            db.execute("INSERT INTO colleague_contacts(id,uid,name,position,contact,notes) VALUES(1,111,'Contact','','','')")
            db.execute("CREATE TABLE reminders(id INTEGER PRIMARY KEY,user_id INTEGER,enabled INTEGER,text TEXT,next_run_utc_ts INTEGER,created_at_utc_ts INTEGER)")
            db.execute("INSERT INTO reminders VALUES(1,111,1,'Reminder',2000000000,1900000000)")
        self.store=Records({"DB_PATH":self.db,"_NOTES_PATH":self.notes,"_TODOS_PATH":self.todos,"_ADMIN_USER_ID":0,
            "_read_json":lambda p:json.loads(Path(p).read_text()),"_note_owned":lambda item,uid:item.get("user_id")==uid,
            "ENABLED_ACTIVE":1,"ENABLED_PAUSED":2})
    def link(self,kind="colleague",rid=1,uid=111):
        return self.store.link(uid,{"type":"calendar_event","id":self.event},{"type":kind,"id":rid})
    def test_bidirectional_links_and_unlink(self):
        for kind in ("colleague","note","todo","reminder"):
            self.assertTrue(self.link(kind)["ok"])
            self.link(kind)
            self.assertEqual(self.store.linked(111,kind,1),[{"type":"calendar_event","id":self.event,"text":"Synthetic meeting","datetime_local":"2026-12-01T12:00"}])
        self.assertEqual(len(self.store.linked(111,"calendar_event",self.event)),4)
        self.store.unlink(111,{"type":"calendar_event","id":self.event},{"type":"colleague","id":1})
        self.assertEqual(self.store.linked(111,"colleague",1),[])
    def test_isolation(self):
        self.link()
        self.assertEqual([x["id"] for x in self.store.candidates(111) if x["type"]=="calendar_event"],[self.event])
        self.assertEqual([x["id"] for x in self.store.candidates(222) if x["type"]=="calendar_event"],[self.foreign])
        for uid,rid in ((222,self.event),(111,self.foreign)):
            with self.assertRaises(HTTPException) as ctx:
                self.store.get(uid,"calendar_event",rid)
            self.assertEqual(ctx.exception.status_code,404)
        with self.assertRaises(HTTPException):
            self.link(uid=222)
    def test_reschedule_and_rename(self):
        self.link()
        key=self.store.identity(111,"calendar_event",self.event)
        pc.update(self.db,111,self.event,"Renamed","2027-01-15T18:00")
        self.assertEqual(self.store.identity(111,"calendar_event",self.event),key)
        self.assertEqual(self.store.linked(111,"colleague",1)[0]["datetime_local"],"2027-01-15T18:00")
        self.assertEqual(self.store.linked(111,"colleague",1)[0]["text"],"Renamed")
    def test_delete_and_reuse_id(self):
        self.link()
        old=self.store.identity(111,"calendar_event",self.event)
        self.assertTrue(pc.delete(self.db,111,self.event))
        self.assertEqual(self.store.linked(111,"colleague",1),[])
        with closing(sqlite3.connect(self.db)) as db,db:
            db.execute("INSERT INTO np_personal_calendar_events(id,user_id,text,datetime_local,created_at) VALUES(?,111,'New event','2026-12-01T12:00',1)",(self.event,))
        self.assertNotEqual(self.store.identity(111,"calendar_event",self.event),old)
        self.assertEqual(self.store.linked(111,"colleague",1),[])
        with self.assertRaises(ValueError):
            self.store.validate_source(111,{"type":"calendar_event","id":self.event,"key":old})
    def test_legacy_read_no_migration_then_identity(self):
        other=self.db.with_name("legacy.db")
        with closing(sqlite3.connect(other)) as db,db:
            db.execute("CREATE TABLE np_personal_calendar_events(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER,text TEXT,datetime_local TEXT,created_at INTEGER)")
            db.execute("INSERT INTO np_personal_calendar_events(user_id,text,datetime_local,created_at) VALUES(111,'Legacy','2026-12-01T12:00',1)")
        self.store.env["DB_PATH"]=other
        self.assertIsNone(self.store.collection(111,"calendar_event")[0]["record_uid"])
        with closing(sqlite3.connect(other)) as db:
            self.assertNotIn("record_uid",{row[1] for row in db.execute("PRAGMA table_info(np_personal_calendar_events)")})
        self.assertTrue(self.store.identity(111,"calendar_event",1).startswith("calendar_event:1:"))
        self.assertEqual(pc.list_month(other,111,2026,12),[{"id":1,"text":"Legacy","datetime":"2026-12-01T12:00"}])

if __name__=="__main__":
    unittest.main()

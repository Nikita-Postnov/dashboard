"""Run with NPCORE_TEST_SHARED_CORE pointing to the reviewed shared_core source.
No production database or user registry is opened.
"""
import importlib.util
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from contextlib import closing
from unittest.mock import patch

import quick_shared_delete as q
import quick_intent_router as router
import quick_operation_registry as registry

CORE = os.environ.get("NPCORE_TEST_SHARED_CORE")

class SharedArchiveParserTests(unittest.TestCase):
    def test_exact_routes_and_registry(self):
        for verb,action in (("Удали","delete"),("Восстанови","restore")):
            phrase=verb+" пункт общего списка №7"
            route=router.select(phrase)
            self.assertEqual(route.kind,"shared_delete_restore")
            self.assertEqual(route.command,{"id":7,"action":action})
            self.assertTrue(registry.require_operation(action,"shared_item",action).requires_confirmation)
            self.assertEqual(router.select(phrase,enabled=False).kind,"capture")
    def test_mass_and_whole_list(self):
        for phrase in ("Удали общий список №7","Удали все пункты общего списка","Удали пункт общего списка №7 и №8","Восстанови все пункты общего списка"):
            with self.assertRaises(ValueError):
                router.select(phrase)

@unittest.skipUnless(CORE,"Set NPCORE_TEST_SHARED_CORE for isolated integration tests")
class SharedArchiveTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root=Path(tmp.name)
        spec=importlib.util.spec_from_file_location("shared_core_test",CORE)
        self.core=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.core)
        self.core.DB_PATH=root/"shared.sqlite"
        self.core.USERS_PATH=root/"users.json"
        self.core.USERS_PATH.write_text("{}",encoding="utf-8")
        self.core.init_db()
        self.lid=self.core.create_list(111,"Синтетический список","shop")
        self.sql("INSERT INTO shared_members(list_id,uid,role,status) VALUES(?,222,'editor','active')",(self.lid,))
        self.sql("INSERT INTO shared_members(list_id,uid,role,status) VALUES(?,333,'editor','invited')",(self.lid,))
        self.rid=self.core.add_items(self.lid,111,["Тестовый пункт"],quantity="2",unit="кг")[0]
        self.now=2000000000
    def sql(self,statement,args=()):
        with closing(sqlite3.connect(self.core.DB_PATH)) as c,c:
            return c.execute(statement,args).fetchall()
    def preview(self,uid=111,action="delete",now=None):
        return q.preview(self.core,uid,{"action":action,"id":self.rid},self.now if now is None else now)["change"]
    def apply(self,change,uid=111,now=None):
        return q.apply(self.core,uid,change,self.now if now is None else now)
    def test_roundtrip_replay_and_events(self):
        before=self.sql("SELECT text,quantity,unit,added_by,created_at FROM shared_items WHERE id=?",(self.rid,))
        rev=self.sql("SELECT rev FROM shared_lists WHERE id=?",(self.lid,))[0][0]
        change=self.preview()
        self.assertEqual(self.sql("SELECT count(*) FROM shared_items"),[(1,)])
        deleted=self.apply(change)
        self.assertEqual(self.apply(change),deleted)
        self.assertEqual(self.sql("SELECT count(*) FROM shared_items"),[(0,)])
        restore=self.preview(action="restore")
        restored=self.apply(restore)
        self.assertNotEqual(restored["id"],self.rid)
        self.assertEqual(self.apply(restore),restored)
        self.assertEqual(self.sql("SELECT text,quantity,unit,added_by,created_at FROM shared_items WHERE id=?",(restored["id"],)),before)
        self.assertEqual(self.sql("SELECT rev FROM shared_lists WHERE id=?",(self.lid,)),[(rev+2,)])
        self.assertEqual(self.sql("SELECT action FROM shared_events ORDER BY id"),[("add",),("del",),("add",)])
        self.assertEqual(self.sql("SELECT action FROM shared_history ORDER BY id"),[("create",),("add",),("del",),("add",)])
    def test_permissions_and_revocation(self):
        for uid in (333,444):
            with self.assertRaises(self.core.AccessDenied):
                self.preview(uid)
        change=self.preview(222)
        self.sql("UPDATE shared_members SET status='invited' WHERE list_id=? AND uid=222",(self.lid,))
        with self.assertRaises(self.core.AccessDenied):
            self.apply(change,222)
        self.assertEqual(self.sql("SELECT count(*) FROM shared_items"),[(1,)])
    def test_editor_restore_is_actor_scoped(self):
        self.apply(self.preview(222),222)
        with self.assertRaises(ValueError):
            self.preview(111,"restore")
        restore=self.preview(222,"restore")
        self.sql("UPDATE shared_lists SET archived=1 WHERE id=?",(self.lid,))
        with self.assertRaises(self.core.AccessDenied):
            self.apply(restore,222)
        self.sql("UPDATE shared_lists SET archived=0 WHERE id=?",(self.lid,))
        self.assertEqual(self.apply(self.preview(222,"restore"),222)["restored"],1)
    def test_forgery_and_list_revision(self):
        change=self.preview()
        for bad,uid in ((change,222),(dict(change,id=self.rid+1),111),(dict(change,action="restore"),111),(dict(change,extra=1),111)):
            with self.assertRaises(ValueError):
                self.apply(bad,uid)
        self.core.add_items(self.lid,222,["Другой пункт"])
        with self.assertRaises(ValueError):
            self.apply(change)
        self.assertEqual(self.sql("SELECT count(*) FROM shared_items"),[(2,)])
    def test_reminder_and_completed_guard(self):
        change=self.preview()
        self.sql("INSERT INTO shared_reminders(list_id,uid,item_id,due_at,text,request_id,created_at,status) VALUES(?,?,?,?,?,?,?,'scheduled')",(self.lid,222,self.rid,self.now+3600,"","synthetic",self.now))
        with self.assertRaises(ValueError):
            self.apply(change)
        self.sql("DELETE FROM shared_reminders")
        self.core.set_done(self.rid,111,True)
        with self.assertRaises(ValueError):
            self.preview()
    def test_group_removed_and_expiry(self):
        gid=self.sql("INSERT INTO shared_item_groups(list_id,title) VALUES(?,?) RETURNING id",(self.lid,"Группа"))[0][0]
        self.sql("UPDATE shared_items SET group_id=? WHERE id=?",(gid,self.rid))
        self.apply(self.preview())
        self.sql("DELETE FROM shared_item_groups WHERE id=?",(gid,))
        with self.assertRaises(ValueError):
            self.preview(action="restore")
        with self.assertRaises(ValueError):
            self.preview(action="restore",now=self.now+30*86400)
    def test_atomic_failure(self):
        change=self.preview()
        before=self.sql("SELECT * FROM shared_items")
        with patch.object(self.core,"_event",side_effect=RuntimeError("synthetic")):
            with self.assertRaises(RuntimeError):
                self.apply(change)
        self.assertEqual(self.sql("SELECT * FROM shared_items"),before)
        self.assertEqual(self.sql("SELECT action FROM shared_events"),[("add",)])
    def test_expired_confirmation(self):
        change=self.preview()
        with self.assertRaises(ValueError):
            self.apply(change,now=self.now+300)

if __name__=="__main__":
    unittest.main()

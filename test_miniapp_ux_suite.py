import sqlite3
import tempfile
import unittest
from pathlib import Path
from miniapp_next import unified_search

class EmptyRecords:
    def collection(self, uid, kind):
        return []

class Subscriptions:
    def db_list(self, uid):
        return [{"id": uid, "name": "Shared term" if uid == 1 else "Private term", "amount": 100, "currency": "RUB"}]

class UXSearchTests(unittest.TestCase):
    def test_owner_isolation_and_new_groups(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "main.sqlite"
            with sqlite3.connect(db) as conn:
                conn.execute("CREATE TABLE colleague_contacts (id INTEGER, uid INTEGER, name TEXT, position TEXT, contact TEXT, notes TEXT)")
                conn.executemany("INSERT INTO colleague_contacts VALUES (?,?,?,?,?,?)", [(1,1,"Shared term","Engineer","",""),(2,2,"Shared term","Private","","")])
            env = {"DB_PATH": db, "_record_features": EmptyRecords(), "_subs": Subscriptions}
            result = unified_search(1, "Shared term", env, Path(tmp)/"gpt.sqlite")
            self.assertEqual([x["id"] for x in result["groups"]["colleagues"]], [1])
            self.assertEqual([x["id"] for x in result["groups"]["subs"]], [1])
            self.assertEqual(unified_search(2, "Shared term", env, Path(tmp)/"gpt.sqlite")["groups"]["subs"], [])
            self.assertEqual([x["id"] for x in unified_search(2, "Shared term", env, Path(tmp)/"gpt.sqlite")["groups"]["colleagues"]], [2])

if __name__ == "__main__":
    unittest.main()

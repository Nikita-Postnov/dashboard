import json
import sqlite3
import time
from pathlib import Path
from contextlib import closing

import pytest
from fastapi import HTTPException

import attachment_cleanup
import json_storage
import record_attachments
import record_history
import record_trash as T
import quick_notes
import personal_calendar
import colleagues


@pytest.fixture
def service(tmp_path):
    notes, todos, db = (tmp_path / name for name in ("notes.json", "todos.json", "reminders.db"))
    notes.write_text("[]")
    todos.write_text("{}")
    with sqlite3.connect(db) as conn:
        conn.executescript("""
        CREATE TABLE reminders(id INTEGER PRIMARY KEY, user_id INTEGER, text TEXT, enabled INTEGER,
            next_run_utc_ts INTEGER, escalate_count INTEGER, record_uid TEXT);
        CREATE TABLE expenses(id INTEGER PRIMARY KEY, user_id INTEGER, amount REAL, category TEXT, note TEXT,
            day TEXT, created_ts INTEGER);
        CREATE TABLE expense_receipts(expense_id INTEGER PRIMARY KEY,user_id INTEGER,request_id TEXT,
            payload_hash TEXT,file_hash TEXT,details TEXT,version INTEGER,UNIQUE(user_id,request_id));
        CREATE TABLE subscriptions(id INTEGER PRIMARY KEY,uid INTEGER,name TEXT,amount REAL,status TEXT,next_charge TEXT);
        """)
    synced = []
    env = {"DB_PATH": db, "_NOTES_PATH": notes, "_TODOS_PATH": todos,
           "_note_owned": lambda item, uid: int(item.get("user_id") or record_history.OWNER) == uid,
           "_todos_container": lambda data, uid: data.setdefault(str(uid), {}),
           "_todo_sync_reminder": lambda uid, item: synced.append((uid,item["id"])),
           "ENABLED_ACTIVE": 1, "ENABLED_DISABLED": 0, "ENABLED_PAUSED": 2}
    return T.Trash(env), synced


def write_json(service, kind, value, uid=None):
    path = service.path(kind)
    json_storage.write(path, value, trash=None if uid is None else (service.db, uid))


def list_tokens(service, uid=1):
    return {item["kind"]: item["token"] for item in service.list(uid)["items"]}


def test_json_restore_keeps_history_attachments_id_and_original_list(service, tmp_path):
    s, synced = service
    note = {"id": 5, "user_id": 1, "text": "first", "attachments": [{"id":"abc","name":"file"}]}
    foreign = {"id": 6, "user_id": 2, "text": "foreign"}
    write_json(s, "note", [note, foreign])
    note["text"] = "second"
    write_json(s, "note", [note, foreign])
    before = json.loads(s.path("note").read_text())[0]
    write_json(s, "note", [foreign], 1)
    todo = {"id": 9, "text":"task","done":False,"subtasks":[{"id":"a","text":"step","done":True}]}
    write_json(s, "todo", {"1":{"work":[todo]},"2":{"other":[{"id":10,"text":"foreign"}]}})
    task_before = json.loads(s.path("todo").read_text())["1"]["work"][0]
    write_json(s, "todo", {"1":{},"2":{"other":[{"id":10,"text":"foreign"}]}}, 1)
    tokens = list_tokens(T.Trash(s.env))
    assert set(tokens) == {"note","todo"}
    assert not list_tokens(s,2)
    assert T.protected_ids(s.db,"note") == {"5"}
    assert T.protected_ids(s.db,"todo") == {"todo_9"}
    attach = tmp_path/"attachments"
    attach.mkdir()
    for name in ("5","todo_9","88"):
        (attach/name).mkdir()
        (attach/name/"file").write_text("data")
    attachment_cleanup.cleanup(attach,s.path("note"),s.path("todo"),s.db,
        lambda:T.protected_ids(s.db,"note"),lambda:T.protected_ids(s.db,"todo"),now=time.time()+3700)
    assert (attach/"5/file").exists() and (attach/"todo_9/file").exists()
    assert not (attach/"88").exists()
    assert not s.batch(2, list(tokens.values()), "restore")["ok"]
    assert s.batch(1, list(tokens.values()), "restore")["ok"]
    restored = json.loads(s.path("note").read_text())[0]
    assert restored == before
    assert json.loads(s.path("todo").read_text())["1"]["work"][0] == task_before
    assert synced == [(1,9)]
    assert not list_tokens(s)
    assert not s.batch(1, list(tokens.values()), "restore")["ok"]


def test_stale_precommit_snapshot_not_visible_and_reuse_conflict(service):
    s, _ = service
    note = {"id":3,"user_id":1,"text":"live"}
    write_json(s,"note",[note])
    raw = Path(s.path("note")).read_bytes()
    T.capture_json(s.db,s.path("note"),raw,[],1)
    assert not list_tokens(s)
    token = T.tokens_for(s.db,1,"note",[3])[0]
    with pytest.raises(HTTPException) as e:
        s.restore(1,token)
    assert e.value.status_code == 409
    write_json(s,"note",[],1)
    token = list_tokens(s)["note"]
    write_json(s,"note",[{"id":3,"user_id":2,"text":"different account"}])
    with pytest.raises(HTTPException) as e:
        s.restore(1,token)
    assert e.value.status_code == 409
    assert json.loads(s.path("note").read_text())[0]["user_id"] == 2


def test_sql_types_and_receipt_restored_without_new_ids(service):
    s, _ = service
    calendar = personal_calendar.create(s.db,1,"event","2026-12-11T12:00")
    assert personal_calendar.delete(s.db,1,calendar["id"])
    with closing(colleagues.connect(s.db)) as conn, conn:
        conn.execute("INSERT INTO colleague_contacts(id,uid,name,position,contact,notes,version,record_uid) VALUES(7,1,'colleague','engineer','','',2,'key')")
        assert T.delete_sql(conn,1,"colleague",7)
    with closing(T.connect(s.db)) as conn, conn:
        conn.execute("INSERT INTO subscriptions VALUES(4,1,'sub',99,'active','2027-01-01')")
        assert T.delete_sql(conn,1,"subscription",4)
        conn.execute("INSERT INTO expenses VALUES(8,1,12.5,'food','meal','2026-12-11',1)")
        conn.execute("INSERT INTO expense_receipts VALUES(8,1,'request','payload','hash','{\"merchant\":\"store\"}',1)")
        assert T.capture_sql(conn,1,"expense",8)
        conn.execute("UPDATE expense_receipts SET details='{}',file_hash='',version=version+1")
        conn.execute("DELETE FROM expenses WHERE id=8")
        conn.execute("INSERT INTO reminders VALUES(2,1,'past',1,1,4,'key')")
        assert T.capture_sql(conn,1,"reminder",2)
        conn.execute("UPDATE reminders SET enabled=0,escalate_count=0 WHERE id=2")
    tokens = list_tokens(s)
    assert set(tokens) == set(T.SQL)
    assert not list_tokens(s,2)
    assert not s.batch(2,list(tokens.values()),"purge")["ok"]
    result = s.batch(1,list(tokens.values()),"restore")
    assert result["ok"]
    assert any(r.get("paused") for r in result["results"])
    assert personal_calendar.list_month(s.db,1,2026,12)[0]["id"] == calendar["id"]
    with closing(T.connect(s.db)) as conn:
        assert conn.execute("SELECT id,version,record_uid FROM colleague_contacts").fetchone()[:] == (7,3,"key")
        assert conn.execute("SELECT id,name FROM subscriptions").fetchone()[:] == (4,"sub")
        assert conn.execute("SELECT id,amount FROM expenses").fetchone()[:] == (8,12.5)
        assert conn.execute("SELECT file_hash,details,version FROM expense_receipts").fetchone()[:] == ("hash",'{"merchant":"store"}',3)
        assert conn.execute("SELECT id,enabled,escalate_count FROM reminders").fetchone()[:] == (2,2,0)
    assert not list_tokens(s)


def test_purge_expiration_and_no_replay(service):
    s, _ = service
    write_json(s,"note",[{"id":3,"user_id":1,"text":"old"},{"id":4,"user_id":1,"text":"new"}])
    write_json(s,"note",[],1)
    rows = {item["id"]:item["token"] for item in s.list(1)["items"]}
    assert s.purge(1,rows[4])["ok"]
    with closing(T.connect(s.db)) as conn, conn:
        conn.execute("UPDATE np_personal_trash SET deleted_at=? WHERE token=?",(int(time.time())-T.TTL-1,rows[3]))
    assert T.expire(s.db) == 1
    assert not list_tokens(s)
    assert not T.protected_ids(s.db,"note")
    assert not s.batch(1,list(rows.values()),"restore")["ok"]


def test_json_capture_failure_prevents_source_deletion(service, monkeypatch):
    s, _ = service
    write_json(s,"note",[{"id":3,"user_id":1,"text":"keep"}])
    def fail(*args):
        raise OSError("disk")
    monkeypatch.setattr(T,"capture_json",fail)
    with pytest.raises(json_storage.StorageError):
        write_json(s,"note",[],1)
    assert len(json.loads(s.path("note").read_text())) == 1

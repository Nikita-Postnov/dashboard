import json
import sqlite3

import dashboard as D
from test_creation_attachments import attachment_client, create


def test_note_trash_api_restore_history_link_and_files(attachment_client):
    client, notes, todos, attach, db, wake = attachment_client
    first = create(client, "note", text="Original", request_id="trash-note-00000001").json()
    task = create(client, "todo", text="Task", request_id="trash-task-00000001").json()
    rid, tid = first["id"], task["id"]
    assert client.put(f"/api/notes/{rid}", json={"text":"Edited","tags":["tag"]}).json()["ok"]
    assert client.post(f"/api/records/note/{rid}/links",json={"type":"todo","id":tid}).json()["ok"]
    assert client.delete(f"/api/notes/{rid}").json()["ok"]
    entry = next(item for item in client.get("/api/trash").json()["items"] if item["id"] == rid and item["kind"] == "note")
    foreign = {"X-Telegram-Init-Data":"uid:333"}
    assert client.get("/api/trash",headers=foreign).json()["items"] == []
    assert not client.post("/api/trash/batch",headers=foreign,json={"action":"restore","tokens":[entry["token"]]}).json()["ok"]
    assert client.post("/api/trash/batch",json={"action":"restore","tokens":[entry["token"]]}).json()["ok"]
    assert client.get(f"/api/records/note/{rid}/history").json()["versions"][0]["state"]["text"] == "Original"
    assert client.get(f"/api/records/note/{rid}/links").json()["items"][0]["id"] == tid
    for attachment in first["attachments"]:
        assert client.get(f"/api/notes/{rid}/attach/{attachment['id']}").status_code == 200
    assert not client.post("/api/undo").json()["ok"]
    assert client.delete(f"/api/notes/{rid}").json()["ok"]
    entry = next(item for item in client.get("/api/trash").json()["items"] if item["kind"] == "note")
    assert client.post("/api/trash/batch",json={"action":"purge","tokens":[entry["token"]]}).json()["ok"]
    assert not client.post("/api/undo").json()["ok"]
    assert not any(n.get("id")==rid for n in json.loads(notes.read_text()))


def test_bulk_tasks_and_legacy_undo_share_trash(attachment_client):
    client, notes, todos, attach, db, wake = attachment_client
    todo = create(client, "todo", text="Task", request_id="trash-task-00000002").json()
    rid=todo["id"]
    item = next(x for x in client.get("/api/todos").json() if x["id"] == rid)
    response = client.post("/api/records/bulk", json={"type":"todo","action":"delete","ids":[rid],"expected":[{"id":rid,"revision":item["_revision"]}]})
    assert response.status_code == 200 and response.json()["ok"], response.text
    assert any(x["kind"]=="todo" and x["id"]==rid for x in client.get("/api/trash").json()["items"])
    new_task = create(client, "todo", text="New", request_id="trash-task-00000003").json()
    assert new_task["ok"] and new_task["id"] != rid
    result=client.post("/api/undo").json()
    assert result["ok"] and result["restored"]=="todo", result
    assert not any(x["kind"]=="todo" and x["id"]==rid for x in client.get("/api/trash").json()["items"])
    assert any(x["id"]==rid for x in client.get("/api/todos").json())
    assert any(x["id"]==new_task["id"] for x in client.get("/api/todos").json())
    for attachment in todo["attachments"]:
        url=f"/api/todos/{rid}/attach/{attachment['id']}"
        assert client.get(url).status_code==200
        assert client.get(url,headers={"X-Telegram-Init-Data":"uid:333"}).status_code==404


def test_calendar_and_colleague_deleted_via_real_routes(attachment_client):
    client, notes, todos, attach, db, wake = attachment_client
    import personal_calendar
    import colleagues
    event=personal_calendar.create(db,111,"Event","2027-01-01T10:00")
    with colleagues.connect(db) as conn:
        conn.execute("INSERT INTO colleague_contacts(id,uid,name,position,contact,notes) VALUES(5,111,'Name','','','')")
    assert client.delete(f"/api/calendar/events/{event['id']}").json()["ok"]
    assert client.delete("/api/colleagues/5").json()["ok"]
    items=client.get("/api/trash").json()["items"]
    assert {x["kind"] for x in items}=={"calendar","colleague"}
    assert client.post("/api/trash/batch",json={"action":"restore","tokens":[x["token"] for x in items]}).json()["ok"]
    assert personal_calendar.list_month(db,111,2027,1)[0]["id"]==event["id"]
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT id,name FROM colleague_contacts").fetchone()==(5,"Name")

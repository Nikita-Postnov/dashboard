"""Event preparation is an owner-scoped view of existing records and durable receipts."""
import json
import sqlite3
import time
from datetime import datetime
import pytest
import personal_calendar as pc
from test_creation_attachments import attachment_client
from test_calendar_privacy import private_calendar, signed, OWNER, OTHER
from test_auth_signatures import keys  # noqa: F401
import dashboard as D


def new_event(client,title="Концерт",when="2027-01-13T19:00",headers=None):
    r=client.post("/api/calendar/events",json={"text":title,"datetime":when},headers=headers or {})
    assert r.status_code==200,r.text
    return r.json()["event"]["id"]


def prep(client,event,headers=None):
    response=client.get(f"/api/calendar/events/{event}/preparation",headers=headers or {})
    assert response.status_code==200,response.text
    assert response.headers["cache-control"]=="no-store"
    return response.json()


def patch(client,event,version,location="Концертный зал",url="https://example.test/route",headers=None):
    return client.patch(f"/api/calendar/events/{event}/preparation",headers=headers or {},
                        json={"location":location,"route_url":url,"expected":version})


def test_signed_route_privacy_optimistic_version_and_event_edit(private_calendar,monkeypatch,tmp_path):
    client,_=private_calendar
    notes=tmp_path/"notes.json";notes.write_text("[]");monkeypatch.setattr(D,"_NOTES_PATH",str(notes))
    eid=new_event(client,headers=signed(OWNER));original=prep(client,eid,signed(OWNER))["event"]
    assert original["location"]==original["route_url"]==""
    assert client.get(f"/api/calendar/events/{eid}/preparation",headers=signed(OTHER)).status_code==404
    assert patch(client,eid,original["version"],headers=signed(OTHER)).status_code==404
    assert client.get(f"/api/calendar/events/{eid}/preparation").status_code in (401,403)
    saved=patch(client,eid,original["version"],headers=signed(OWNER))
    assert saved.status_code==200,saved.text
    assert saved.json()["event"]["location"]=="Концертный зал"
    assert patch(client,eid,original["version"],location="Устаревший",headers=signed(OWNER)).status_code==409
    version=saved.json()["event"]["version"]
    for url in ["javascript:alert(1)","http://example.test/route","https://user:pass@example.test","https://example.test/a b","https://example.test\\@evil.test"]:
        assert patch(client,eid,version,url=url,headers=signed(OWNER)).status_code==422
    assert client.patch(f"/api/calendar/events/{eid}",headers=signed(OWNER),json={"text":"Новый концерт","datetime":"2027-01-14T20:00"}).json()["ok"]
    latest=prep(client,eid,signed(OWNER))["event"]
    assert latest["location"]=="Концертный зал" and latest["route_url"]=="https://example.test/route"
    assert latest["version"]!=version
    # Personal location/URL are not embedded into the month agenda.
    rows=client.get("/api/calendar/2027/1",headers=signed(OWNER)).json()["days"]["14"]
    assert all("route_url" not in row and "location" not in row for row in rows)


def test_tasks_tickets_departure_use_existing_storage_and_receipts(attachment_client):
    client,notes,todos,files,db,wakeups=attachment_client
    eid=new_event(client);entry=prep(client,eid)["event"]
    assert patch(client,eid,entry["version"]).json()["ok"]
    key=client.post(f"/api/records/calendar_event/{eid}/prepare-link").json()["key"]
    link={"type":"calendar_event","id":eid,"key":key}
    def create(path,body,token):
        value={"path":path,"body":dict(body,link_to=link),"request_id":token}
        response=client.post("/api/workspace/create",json=value)
        assert response.status_code==200 and response.json()["ok"],response.text
        assert client.post("/api/workspace/create",json=value).json()==response.json()
        return response.json()["id"]
    task=create("/api/todos",{"text":"Распечатать билеты","list":"default"},"preparation-task-00001")
    departure=create("/api/reminders",{"text":"Выходить: Концерт","at_ts":int(time.time())+3600},"preparation-rem-000001")
    record={"type":"note","text":"Билеты и документы: Концерт","request_id":"prep-ticket-00000001","link_to":link}
    def upload():
        return client.post("/api/workspace/attachments",data={"record":json.dumps(record)},
                           files=[("files",("ticket.pdf",b"synthetic pdf","application/pdf"))])
    first=upload();assert first.status_code==200 and first.json()["ok"],first.text
    assert upload().json()==first.json()
    note=first.json()["id"];aid=first.json()["attachments"][0]["id"]
    rows={r["type"]:r for r in prep(client,eid)["items"]}
    assert rows["todo"]["id"]==task and not rows["todo"]["done"]
    assert rows["note"]["id"]==note and rows["note"]["attachments"][0]["name"]=="ticket.pdf"
    assert rows["reminder"]["id"]==departure and rows["reminder"]["status"]=="active"
    assert client.get(f"/api/notes/{note}/attach/{aid}").content==b"synthetic pdf"
    other={"X-Telegram-Init-Data":"uid:333"}
    assert client.get(f"/api/calendar/events/{eid}/preparation",headers=other).status_code==404
    assert client.get(f"/api/notes/{note}/attach/{aid}",headers=other).status_code==404
    assert client.post(f"/api/todo_done/{task}",json={"done":True}).json()["ok"]
    assert next(r for r in prep(client,eid)["items"] if r["type"]=="todo")["done"] is True
    assert client.delete(f"/api/calendar/events/{eid}").json()["ok"]
    assert client.get(f"/api/calendar/events/{eid}/preparation").status_code==404
    assert client.get(f"/api/notes/{note}/attach/{aid}").status_code==200
    assert any(r["id"]==task for r in client.get("/api/todos").json())
    trash=next(x for x in client.get("/api/trash").json()["items"] if x["kind"]=="calendar" and x["id"]==eid)
    assert client.post("/api/trash/batch",json={"action":"restore","tokens":[trash["token"]]}).json()["ok"]
    restored=prep(client,eid)
    assert restored["event"]["location"]=="Концертный зал" and len(restored["items"])==3
    assert wakeups


def test_foreign_or_deleted_link_rejected_before_ticket_is_written(attachment_client):
    client,notes,todos,files,db,_=attachment_client
    eid=new_event(client);key=client.post(f"/api/records/calendar_event/{eid}/prepare-link").json()["key"]
    record={"type":"note","text":"Билеты","request_id":"invalid-ticket-00001","link_to":{"type":"calendar_event","id":eid,"key":key}}
    original=notes.read_bytes()
    def upload(headers):
        return client.post("/api/records/with-attachments",headers=headers,data={"record":json.dumps(record)},
                           files=[("files",("ticket.pdf",b"synthetic","application/pdf"))])
    assert upload({"X-Telegram-Init-Data":"uid:333"}).status_code==404
    assert client.delete(f"/api/calendar/events/{eid}").json()["ok"]
    assert upload({"X-Telegram-Init-Data":"uid:111"}).status_code==404
    assert notes.read_bytes()==original and not list(files.rglob("*.*"))


def test_legacy_calendar_migrates_additively_and_old_month_shape_unchanged(tmp_path):
    db=tmp_path/"legacy.db"
    with sqlite3.connect(db) as con:
        con.execute("CREATE TABLE np_personal_calendar_events (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER,text TEXT,datetime_local TEXT,created_at INTEGER)")
        con.execute("INSERT INTO np_personal_calendar_events(user_id,text,datetime_local,created_at) VALUES(111,'Legacy','2027-01-13T19:00',1)")
    assert pc.list_month(db,111,2027,1)==[{"id":1,"text":"Legacy","datetime":"2027-01-13T19:00"}]
    original=pc.event_preparation(db,111,1)
    assert original["location"]=="" and original["route_url"]==""
    event,ok=pc.update_preparation(db,111,1,"Venue","https://example.test/",original["version"])
    assert ok and event["location"]=="Venue"

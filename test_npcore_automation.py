import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from datetime import datetime
import json

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

import npcore_automation as A


def stamp(day=14, hour=12, minute=0):
    return int(datetime(2026, 12, day, hour, minute, tzinfo=A.MSK).timestamp())


def enabled():
    return {"daily":{"enabled":True,"time":"08:00"},
            "weekly":{"enabled":True,"time":"09:00","weekday":0},
            "overdue":{"enabled":True,"time":"18:00"}}


def test_schedule_boundaries():
    rules = enabled()
    assert list(A.due_slots(rules, stamp(hour=7,minute=59))) == []
    assert list(A.due_slots(rules, stamp(hour=8))) == [("daily","2026-12-14")]
    assert list(A.due_slots(rules, stamp(hour=9))) == [("daily","2026-12-14"),("weekly","2026-W51")]
    assert list(A.due_slots(rules, stamp(hour=18)))[-1] == ("overdue","2026-12-14")
    assert [k for k,_ in A.due_slots(rules,stamp(day=15))] == ["daily"]


@pytest.mark.parametrize("bad", [
    {}, {"daily":{}}, {**enabled(),"daily":{"enabled":1,"time":"08:00"}},
    {**enabled(),"daily":{"enabled":True,"time":"24:00"}},
    {**enabled(),"weekly":{"enabled":True,"time":"09:00","weekday":True}},
])
def test_bad_rules(bad):
    with pytest.raises(ValueError):
        A.normalize(bad)


def test_durable_journal_and_compare_and_swap(tmp_path):
    path = tmp_path / "private" / "rules.sqlite3"
    one = A.Store(path,42)
    assert one.state() == {"version":0,"rules":A.defaults(),"events":[]}
    assert not path.exists()
    assert one.save(0,enabled())
    assert path.stat().st_mode & 0o077 == 0
    assert not one.save(0,A.defaults())
    config,slots = one.pending(stamp())
    assert config["version"] == 1
    assert slots == [("daily","2026-12-14"),("weekly","2026-W51")]
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: A.Store(path,42).publish(1,"2026-12-14","daily",stamp(),{"open":3}),range(4)))
    assert results.count(True) == 1
    assert len(A.Store(path,42).state()["events"]) == 1
    assert A.Store(path,43).state()["events"] == []
    assert A.Store(path,43).state()["rules"] == A.defaults()
    assert one.save(1,A.defaults())
    assert not one.publish(1,"2026-W51","weekly",stamp(),{"open":9})
    assert one.pending(stamp())[1] == []


def test_worker_opt_in_and_no_private_text(tmp_path, monkeypatch):
    context = ContextVar("uid", default=None)
    calls = []
    now = stamp(hour=19)
    async def tasks(request):
        assert request.state.uid == context.get() == 42
        calls.append("tasks")
        return [{"text":"private task","done":False,"deadline_at":now-1,"priority":"high"},
                {"text":"private closed","done":True,"deadline_at":now-1},
                {"text":"private future","done":False,"deadline_at":now+86400}]
    async def reminders(request):
        assert request.state.uid == context.get() == 42
        calls.append("reminders")
        return {"items":[{"text":"private reminder","status":"active","next_run_utc_ts":now+1},
                         {"status":"paused","next_run_utc_ts":now}]}
    ns = {"_ADMIN_USER_ID":42,"_NOTES_PATH":str(tmp_path/"notes.json"),"_REQ_UID":context,
          "api_todos":tasks,"api_reminders_list":reminders}
    monkeypatch.setattr(A.android,"owner_allowed",lambda ns,uid: uid==42)
    assert asyncio.run(A.run_due(ns,now)) == 0
    assert calls == []
    store = A.store_for(ns,42)
    assert store.save(0,enabled())
    assert asyncio.run(A.run_due(ns,now)) == 3
    assert asyncio.run(A.run_due(ns,now)) == 0
    assert calls == ["tasks","reminders"]
    events = {e["kind"]:e["counts"] for e in store.state()["events"]}
    assert events["overdue"] == {"overdue":1}
    assert events["daily"] == {"overdue":1,"open":2,"high_priority":1,"task_deadlines":0,"reminders_due":1}
    assert events["weekly"]["task_deadlines"] == 1
    assert "private" not in json.dumps(events) and b"private task" not in store.path.read_bytes()
    assert context.get() is None


def test_automation_api_owner_and_stale_settings(tmp_path,monkeypatch):
    async def auth(request,ns):
        if request.headers.get("x-test") != "owner":
            raise HTTPException(403)
        return 42
    monkeypatch.setattr(A.access,"require_owner",auth)
    app = FastAPI()
    A.register(app,{"_NOTES_PATH":str(tmp_path/"notes.json")})
    client = TestClient(app)
    path = "/api/android/assistant/automation"
    owner = {"x-test":"owner"}
    assert client.post(path,json={"op":"get"}).status_code == 403
    assert client.post(path,json={"op":"save","version":0,"rules":enabled()}).status_code == 403
    assert client.post(path,headers=owner,json={"op":"get"}).json()["version"] == 0
    result = client.post(path,headers=owner,json={"op":"save","version":0,"rules":enabled()})
    assert result.status_code == 200 and result.json()["version"] == 1
    assert result.headers["cache-control"] == "no-store"
    assert client.post(path,headers=owner,json={"op":"save","version":0,"rules":A.defaults()}).status_code == 409
    assert client.post(path,headers=owner,json={"op":"execute","command":"anything"}).status_code == 422

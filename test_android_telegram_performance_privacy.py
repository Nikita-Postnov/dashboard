import asyncio
import sqlite3

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

import android_telegram_access as A
import android_telegram_api as API
import npcore_telegram_bridge as B
from test_android_telegram_bridge import Client, msg


def selected(tmp_path):
    directory = tmp_path / "private"
    store = A.Selection(42, 42, directory)
    store.add("11", {"11"})
    return directory, store


def test_watch_owner_scope_and_nonblocking(tmp_path):
    directory, store = selected(tmp_path)
    async def scenario():
        client = Client()
        bridge = B.Bridge(client, directory)
        async def watch(since=None, owner=42):
            return await bridge.dispatch({"owner": owner, "op": "watch", "since": since})
        revision = (await watch())["revision"]
        assert len(revision) == 32
        with pytest.raises(B.Denied):
            await watch(revision, 43)
        with pytest.raises(ValueError):
            await watch("invalid")
        task = asyncio.create_task(watch(revision))
        await asyncio.sleep(0)
        assert not task.done()
        assert await asyncio.wait_for(bridge.dispatch({"owner":42,"op":"identity"}), 1) == {"owner":42}
        await bridge.on_update(type("UpdateUserTyping", (), {})())
        assert not task.done()
        await bridge.on_update(type("UpdateNewMessage", (), {})())
        assert (await asyncio.wait_for(task, 1))["revision"] != revision
        assert bridge.watchers == 0
        revision = (await watch())["revision"]
        task = asyncio.create_task(watch(revision))
        await asyncio.sleep(0)
        client.uid = 43
        bridge.invalidate()
        with pytest.raises(B.Denied):
            await asyncio.wait_for(task, 1)
        assert bridge.watchers == 0
    asyncio.run(scenario())


def test_outgoing_receipts_survive_bridge_restart(tmp_path):
    directory, store = selected(tmp_path)
    client = Client()
    req = {"owner":42,"op":"send","peer":"11","text":"private synthetic text","request_id":"a"*32}
    async def scenario():
        first = B.Bridge(client, directory)
        assert (await first.dispatch(req))["message"]["text"] == req["text"]
        second = B.Bridge(client, directory)
        assert (await second.dispatch(req))["deduplicated"] is True
        assert len([c for c in client.calls if c[0] == "send"]) == 1
        with pytest.raises(B.Denied):
            await second.dispatch({**req, "owner":43})
        with pytest.raises(ValueError):
            await second.dispatch({**req, "request_id":"invalid"})
        async def failure(*args, **kwargs):
            client.calls.append(("uncertain",))
            raise OSError("synthetic transport loss")
        client.send_message = failure
        pending = {**req, "request_id":"b"*32}
        with pytest.raises(B.Uncertain):
            await second.dispatch(pending)
        with pytest.raises(B.Uncertain):
            await B.Bridge(client, directory).dispatch(pending)
        assert client.calls.count(("uncertain",)) == 1
    asyncio.run(scenario())
    path = directory / "outgoing.sqlite3"
    assert path.stat().st_mode & 0o077 == 0
    assert b"private synthetic text" not in path.read_bytes()
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT done FROM operations ORDER BY token").fetchall() == [(1,), (0,)]


def test_privacy_persistence_and_bridge_read_lock(tmp_path):
    directory, store = selected(tmp_path)
    assert store.privacy() == {"read_lock":False,"hide_previews":False,"notifications":"hidden"}
    wanted = {"read_lock":True,"hide_previews":True,"notifications":"none"}
    assert store.set_privacy(**wanted) == wanted
    assert A.Selection(42,42,directory).privacy() == wanted
    assert A.Selection(43,43,directory).privacy()["read_lock"] is False
    with pytest.raises(ValueError):
        store.set_privacy("yes", True, "none")
    client = Client()
    async def scenario():
        bridge = B.Bridge(client, directory)
        req = {"owner":42,"peer":"11","op":"read","message_id":9}
        with pytest.raises(B.Denied):
            await bridge.dispatch(req)
        assert not any(c[0] == "read" for c in client.calls)
        await bridge.dispatch({**req,"op":"history"})
        store.set_privacy(False, True, "hidden")
        assert await bridge.dispatch(req) == {"ok":True}
        assert any(c[0] == "read" for c in client.calls)
    asyncio.run(scenario())


def test_api_privacy_and_watch_reauthorization(tmp_path, monkeypatch):
    directory, store = selected(tmp_path)
    monkeypatch.setattr(A, "DEFAULT_DIR", directory)
    allowed = True
    async def auth(request, ns):
        if request.headers.get("x-test") != "owner" or not allowed:
            raise HTTPException(403)
        return 42
    async def rpc(uid, op, **args):
        nonlocal allowed
        if op == "identity":
            return {"owner":42}
        if op == "catalog":
            return {"owner":42,"dialogs":[{"peer_id":"11","last_text":"hidden preview","last_id":9,"unread":1}]}
        if op == "watch":
            allowed = False
            return {"revision":"a"*32}
        raise AssertionError(op)
    monkeypatch.setattr(A, "require_owner", auth)
    monkeypatch.setattr(API, "rpc", rpc)
    app = FastAPI()
    API.register(app,{})
    client = TestClient(app)
    path = "/api/android/telegram/command"
    def post(op, **args):
        return client.post(path, headers={"x-test":"owner"}, json={"op":op,**args})
    assert client.post(path,json={"op":"watch","since":None}).status_code == 403
    assert post("list").json()["outgoing_ids"] is True
    assert post("set_privacy",read_lock=True,hide_previews=True,notifications="none").status_code == 200
    assert "last_text" not in post("catalog").json()["dialogs"][0]
    assert post("read",peer="11",message_id=9).status_code == 403
    assert asyncio.run(API.notification_status(42)) == {"chats":[]}
    assert post("watch",since=None).status_code == 403

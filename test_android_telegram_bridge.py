import asyncio
from types import SimpleNamespace as NS
from datetime import datetime, timezone
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

import android_telegram_access as A
import android_telegram_api as API
import npcore_telegram_bridge as B


def msg(chat=11, out=True, mid=9, text="synthetic"):
    return NS(id=mid, chat_id=chat, message=text, date=datetime.now(timezone.utc),
              out=out, sender_id=42, reply_to_msg_id=None, media=None, file=None)


class Client:
    def __init__(self):
        self.uid = 42
        self.calls = []
        self.old = msg()

    async def get_me(self):
        return NS(id=self.uid, bot=False)

    async def iter_dialogs(self, **kw):
        for peer in (11, 12):
            yield NS(id=peer, name="Test", unread_count=1, input_entity=peer)

    async def get_messages(self, entity, **kw):
        self.calls.append(("get", entity, kw))
        return self.old if "ids" in kw else [msg(entity), msg(99)]

    async def send_message(self, entity, body, **kw):
        self.calls.append(("send", entity, body, kw))
        return msg(entity, text=body)

    async def edit_message(self, entity, mid, body, **kw):
        self.calls.append(("edit", entity, mid, body))
        return msg(entity, mid=mid, text=body)

    async def send_read_acknowledge(self, entity, **kw):
        self.calls.append(("read", entity, kw))


def test_bridge_scope_and_operations(tmp_path):
    directory = tmp_path / "private"
    store = A.Selection(42, 42, directory)
    store.add("11", {"11", "12"})
    c = Client()
    async def scenario():
        b = B.Bridge(c, directory)
        async def call(op, **args):
            return await b.dispatch({"owner": 42, "op": op, **args})
        assert await call("identity") == {"owner": 42}
        assert len((await call("catalog"))["dialogs"]) == 2
        with pytest.raises(B.Denied):
            await call("history", peer="12")
        with pytest.raises(B.Denied):
            await b.dispatch({"owner": 43, "op": "catalog"})
        with pytest.raises(ValueError):
            await call("delete", peer="11")
        assert len((await call("history", peer="11"))["messages"]) == 1
        await call("search", peer="11", query="word", offset=9)
        assert c.calls[-1] == ("get", 11, {"limit": 30, "offset_id": 9, "search": "word"})
        await call("send", peer="11", text="text", reply_to=9)
        assert c.calls[-1][3] == {"reply_to": 9, "parse_mode": None}
        c.old = msg(12)
        with pytest.raises(B.Denied):
            await call("send", peer="11", text="text", reply_to=9)
        with pytest.raises(B.Denied):
            await call("read", peer="11", message_id=9)
        c.old = msg(out=False)
        with pytest.raises(B.Denied):
            await call("edit", peer="11", message_id=9, text="new")
        c.old = msg()
        await call("edit", peer="11", message_id=9, text="new")
        await call("read", peer="11", message_id=9)
        assert c.calls[-1] == ("read", 11, {"max_id": 9})
        store.remove("11")
        with pytest.raises(B.Denied):
            await call("send", peer="11", text="blocked")
        c.uid = 43
        with pytest.raises(B.Denied):
            await call("identity")
    asyncio.run(scenario())


def test_socket_and_api(tmp_path, monkeypatch):
    directory = tmp_path / "private"
    monkeypatch.setattr(A, "DEFAULT_DIR", directory)
    async def scenario():
        async with B.serve(Client(), directory):
            assert (directory / "bridge.sock").stat().st_mode & 0o077 == 0
            assert await API.rpc(42, "identity") == {"owner": 42}
            with pytest.raises(HTTPException) as exc:
                await API.rpc(43, "identity")
            assert exc.value.status_code == 403
        assert not (directory / "bridge.sock").exists()
    asyncio.run(scenario())


def test_api_authorization_and_selection(tmp_path, monkeypatch):
    monkeypatch.setattr(A, "DEFAULT_DIR", tmp_path / "private")
    calls = []
    async def auth(request, ns):
        if request.headers.get("x-test") != "owner":
            raise HTTPException(403)
        return 42
    async def rpc(uid, op, **args):
        calls.append((uid, op, args))
        if op == "identity":
            return {"owner": 42}
        if op == "catalog":
            return {"owner": 42, "dialogs": [{"peer_id": "11"}]}
        return {"messages": []}
    monkeypatch.setattr(A, "require_owner", auth)
    monkeypatch.setattr(API, "rpc", rpc)
    app = FastAPI()
    API.register(app, {})
    c = TestClient(app)
    path = "/api/android/telegram/command"
    def post(op, **args):
        return c.post(path, headers={"x-test": "owner"}, json={"op": op, **args})
    assert c.post(path, json={"op": "catalog"}).status_code == 403
    assert not calls
    assert post("add", peer="12").status_code == 404
    assert post("history", peer="11").status_code == 404
    assert post("add", peer="11").status_code == 200
    assert post("history", peer="11").status_code == 200
    assert post("history", peer="11", owner=43).status_code == 422
    assert post("remove", peer="11").status_code == 200
    assert post("send", peer="11", text="blocked").status_code == 404
    assert post("notifications", peer="11", enabled=True).status_code == 404
    assert post("delete", peer="11").status_code == 422

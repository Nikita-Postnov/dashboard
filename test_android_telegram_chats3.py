import asyncio
from types import SimpleNamespace as NS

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
    for peer in ("11", "12"):
        store.add(peer, {"11", "12"})
    return directory, store


def test_archive_is_owner_scoped_and_local(tmp_path):
    directory, store = selected(tmp_path)
    store.save_draft("11", "draft")
    store.set_archive("11", True)
    assert A.Selection(42, 42, directory).archived() == ["11"]
    assert A.Selection(43, 43, directory).archived() == []
    assert store.drafts() == {"11": "draft"}
    assert store.require_selected("11") == "11"
    with pytest.raises(HTTPException):
        store.set_archive("99", True)
    with pytest.raises(ValueError):
        store.set_archive("11", 1)
    store.set_archive("11", False)
    assert store.archived() == []
    store.set_archive("11", True)
    store.remove("11")
    store.add("11", {"11"})
    assert store.archived() == []


def test_multi_chat_search_never_reads_unselected_or_marks_read(tmp_path):
    directory, store = selected(tmp_path)
    client = Client()
    async def scenario():
        bridge = B.Bridge(client, directory)
        async def search(peers, query="word", owner=42):
            return await bridge.dispatch({"op":"search_selected","owner":owner,"peers":peers,"query":query})
        result = await search(["11", "12", "11"])
        assert [x["peer_id"] for x in result["matches"]] == ["11", "12"]
        assert len(client.calls) == 2
        assert all(c[0] == "get" and c[2] == {"limit":11,"search":"word"} for c in client.calls)
        with pytest.raises(B.Denied):
            await search(["11", "99"])
        with pytest.raises(B.Denied):
            await search(["11"], owner=43)
        with pytest.raises(ValueError):
            await search(["11"]*6)
        with pytest.raises(ValueError):
            await search(["11"], " ")
        store.remove("12")
        with pytest.raises(B.Denied):
            await search(["12"])
        assert len(client.calls) == 2
    asyncio.run(scenario())


def test_search_reports_partial_results_and_caps(tmp_path):
    directory, store = selected(tmp_path)
    client = Client()
    async def get(entity, **kwargs):
        if entity == 12:
            raise OSError("synthetic transport loss")
        return [msg(entity, mid=i) for i in range(1,12)]
    client.get_messages = get
    async def scenario():
        bridge = B.Bridge(client, directory)
        result = await bridge.dispatch({"op":"search_selected","owner":42,"peers":["11","12"],"query":"word"})
        assert len(result["matches"]) == 10
        assert result["failed"] == ["12"]
        assert result["capped"] == ["11"]
    asyncio.run(scenario())


def test_voice_requires_confirmation_and_actual_voice(tmp_path):
    directory, store = selected(tmp_path)
    client = Client()
    async def scenario():
        bridge = B.Bridge(client, directory)
        request = {"owner":42,"op":"transcribe","peer":"11","message_id":9}
        with pytest.raises(ValueError):
            await bridge.dispatch(request)
        with pytest.raises(ValueError):
            await bridge.dispatch({**request,"confirm":True})
        client.old.voice = object()
        client.old.chat_id = 12
        with pytest.raises(B.Denied):
            await bridge.dispatch({**request,"confirm":True})
        client.old.chat_id = 11
        bridge.transcripts[(42,"11",9)] = (B.time.monotonic()+180,1,"synthetic text",False)
        assert await bridge.dispatch({**request,"confirm":True}) == {"text":"synthetic text","pending":False}
        store.remove("11")
        with pytest.raises(B.Denied):
            await bridge.dispatch({**request,"confirm":True})
    asyncio.run(scenario())


def test_new_api_owner_and_selection_gates(tmp_path, monkeypatch):
    directory, store = selected(tmp_path)
    monkeypatch.setattr(A,"DEFAULT_DIR",directory)
    calls = []
    async def auth(request, ns):
        if request.headers.get("x-test") != "owner":
            raise HTTPException(403)
        return 42
    async def rpc(owner,op,**args):
        calls.append((op,args))
        if op == "identity":
            return {"owner":42}
        if op == "search_selected":
            return {"matches":[{"peer_id":"11","id":9},{"peer_id":"99","id":10}],"failed":[],"capped":[]}
        if op == "transcribe":
            return {"text":"synthetic","pending":False}
        raise AssertionError(op)
    monkeypatch.setattr(A,"require_owner",auth)
    monkeypatch.setattr(API,"rpc",rpc)
    app = FastAPI()
    API.register(app,{})
    client = TestClient(app)
    path = "/api/android/telegram/command"
    def post(op, **args):
        return client.post(path,headers={"x-test":"owner"},json={"op":op,**args})
    for op,args in [("archive",{"peer":"11","enabled":True}),("search_selected",{"peers":["11"],"query":"x"}),("transcribe",{"peer":"11","message_id":9,"confirm":True})]:
        assert client.post(path,json={"op":op,**args}).status_code == 403
    assert calls == []
    assert post("archive",peer="11",enabled=True).status_code == 200
    assert post("list").json()["archived"] == ["11"]
    assert post("search_selected",peers=["11","99"],query="x").status_code == 404
    assert post("search_selected",peers=["11"],query="x").json()["matches"] == [{"peer_id":"11","id":9}]
    assert post("transcribe",peer="11",message_id=9,confirm=False).status_code == 422
    assert post("transcribe",peer="99",message_id=9,confirm=True).status_code == 404
    assert post("transcribe",peer="11",message_id=9,confirm=True).json()["text"] == "synthetic"


def test_chats8_gateway_scopes_new_actions(tmp_path, monkeypatch):
    from user_telegram_commands import execute
    directory = tmp_path / "private"
    store = A.Selection(42,42,directory)
    store.add("11",{"11"})
    monkeypatch.setattr(A,"DEFAULT_DIR",directory)
    calls = []
    async def auth(request, ns):
        if request.headers.get("x-test") != "owner":
            raise HTTPException(403)
        return 42
    async def rpc(owner,op,**args):
        calls.append((owner,op,args))
        assert owner==42
        if op=="identity":
            return {"owner":42}
        if op=="activity" and args.get("peer")!="11":
            raise HTTPException(403)
        if op=="activity":
            return {"activity":None}
        if op=="peer_profile":
            return {"title":"Synthetic"}
        if op=="pinned_messages":
            return {"messages":[],"more":False}
        if op=="mark_unread":
            return {"ok":True}
        raise AssertionError(op)
    monkeypatch.setattr(A,"require_owner",auth)
    monkeypatch.setattr(API,"rpc",rpc)
    app = FastAPI()
    API.register(app,{})
    client = TestClient(app)
    path="/api/android/telegram/command"
    def post(op,peer="11",**args):
        return client.post(path,headers={"x-test":"owner"},json={"op":op,"peer":peer,**args})
    for op,args in [("activity",{}),("peer_profile",{}),("pinned_messages",{"offset":0}),("mark_unread",{"confirm":True})]:
        assert client.post(path,json={"op":op,"peer":"11",**args}).status_code==403
        assert post(op,"99",**args).status_code in (403,404)
        assert post(op,**args).status_code==200
        assert post(op,owner=43,**args).status_code==422
    assert post("activity","invalid").status_code==422
    class FakeBridge:
        async def dispatch(self,req):
            if req["owner"]!=42 or (req["op"]!="identity" and req.get("peer")!="11"):
                raise B.Denied()
            return await rpc(req["owner"],req["op"],**{k:v for k,v in req.items() if k not in ("owner","op")})
    async def scenario():
        bridge=FakeBridge()
        for op,args in [("activity",{}),("peer_profile",{}),("pinned_messages",{"offset":0}),("mark_unread",{"confirm":True})]:
            assert isinstance(await execute(42,{"op":op,"peer":"11",**args},bridge,directory),dict)
            with pytest.raises(HTTPException):
                await execute(42,{"op":op,"peer":"99",**args},bridge,directory)
            with pytest.raises(HTTPException):
                await execute(43,{"op":op,"peer":"11",**args},bridge,directory)
            with pytest.raises(HTTPException):
                await execute(42,{"op":op,"peer":"11","owner":43,**args},bridge,directory)
    asyncio.run(scenario())

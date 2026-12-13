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

    async def delete_messages(self, entity, ids, **kw):
        self.calls.append(("delete", entity, ids, kw))

    async def send_file(self, entity, stream, **kw):
        self.calls.append(("file", entity, stream.name, stream.read(), kw))
        return msg(entity)

    async def download_media(self, media, file, thumb=None):
        self.calls.append(("download_media", thumb))
        file.write(b"\xff\xd8\xff\xd9" if thumb is not None else b"abc")
        return file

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
        assert len((await call("catalog"))["dialogs"]) == 3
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
        import base64
        raw = base64.b64encode(b"abc").decode()
        await call("upload", peer="11", name="file.txt", base64=raw)
        assert c.calls[-1][:4] == ("file", 11, "file.txt", b"abc")
        for bad in ("../file", "x/y", "x\\\\y", "x\u0000y"):
            with pytest.raises(ValueError):
                await call("upload", peer="11", name=bad, base64=raw)
        with pytest.raises(ValueError):
            await call("upload", peer="11", name="bad.ogg", base64=raw, voice=True)
        c.old.file = NS(name="test.txt", size=3)
        c.old.media = object()
        assert await call("download", peer="11", message_id=9) == {"name": "test.txt", "mime": "application/octet-stream", "base64": raw}
        c.old.file.size = B.MAX_FILE + 1
        with pytest.raises(ValueError):
            await call("download", peer="11", message_id=9)
        with pytest.raises(B.Denied):
            await call("delete", peer="11", message_id=9, confirm=False)
        await call("delete", peer="11", message_id=9, confirm=True)
        assert c.calls[-1] == ("delete", 11, [9], {"revoke": True})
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
    assert post("avatar", peer="11").status_code == 404
    assert post("add", peer="11").status_code == 200
    assert post("history", peer="11").status_code == 200
    assert post("avatar", peer="11").status_code == 200
    assert post("avatar", peer="11", message_id=1).status_code == 422
    assert post("avatar", peer="12").status_code == 404
    assert post("history", peer="11", owner=43).status_code == 422
    assert post("remove", peer="11").status_code == 200
    assert post("avatar", peer="11").status_code == 404
    assert post("send", peer="11", text="blocked").status_code == 404
    assert post("notifications", peer="11", enabled=True).status_code == 404
    assert post("delete", peer="11").status_code == 404


def test_photo_metadata_and_bounded_download(tmp_path):
    directory = tmp_path / "private"
    A.Selection(42, 42, directory).add("11", {"11"})
    c = Client()
    c.old.photo = object()
    c.old.media = object()
    c.old.file = NS(name=None, size=None, mime_type="image/jpeg", ext=".jpg")
    assert B.message(c.old)["attachment"] == {"name": "telegram-9.jpg", "size": None, "mime": "image/jpeg"}
    result = asyncio.run(B.Bridge(c, directory).dispatch({"owner":42,"op":"download","peer":"11","message_id":9}))
    assert result["mime"] == "image/jpeg"
    assert result["name"] == "telegram-9.jpg"
    buf = B.BoundedMedia()
    with pytest.raises(ValueError):
        buf.write(b"x" * (B.MAX_FILE + 1))
    assert buf.tell() == 0
    c.old.file = NS(name="../../test.png", size=3, mime_type="image/png", ext=".png")
    assert B.message(c.old)["attachment"]["name"] == "test.png"

    c.old.file.name = r'..\..\test.png'
    assert B.message(c.old)["attachment"]["name"] == "test.png"


def test_preview_and_album_metadata(tmp_path):
    directory = tmp_path / "private"
    A.Selection(42, 42, directory).add("11", {"11"})
    c = Client()
    c.old.photo = object()
    c.old.media = object()
    c.old.grouped_id = 9007199254740993
    c.old.file = NS(name=None, size=B.MAX_FILE + 1, mime_type="image/jpeg", ext=".jpg")
    assert B.message(c.old)["group_id"] == "9007199254740993"
    async def scenario():
        b = B.Bridge(c, directory)
        req = {"owner":42,"op":"preview","peer":"11","message_id":9}
        result = await b.dispatch(req)
        assert result["mime"] == "image/jpeg"
        assert result["base64"] == "/9j/2Q=="
        assert c.calls[-1] == ("download_media", 0)
        with pytest.raises(ValueError):
            await b.dispatch({**req,"op":"download"})
        with pytest.raises(B.Denied):
            await b.dispatch({**req,"peer":"12"})
        c.old.file = None
        assert B.message(c.old)["attachment"]["mime"] == "image/jpeg"
        A.Selection(42, 42, directory).remove("11")
        with pytest.raises(B.Denied):
            await b.dispatch(req)
    asyncio.run(scenario())


def test_conversation_metadata_and_forwarding(tmp_path):
    directory = tmp_path / "private"
    store = A.Selection(42, 42, directory)
    store.add("11", {"11", "12"})
    c = Client()
    original = msg(11, out=False, mid=3, text="original")
    original.sender = NS(first_name="Test", last_name="Sender")
    answer = msg(11, out=True, mid=9, text="answer")
    answer.reply_to_msg_id = 3
    answer.edit_date = datetime.now(timezone.utc)
    external = msg(11, mid=10, text="external")
    external.reply_to_msg_id = 3
    external.reply_to = NS(reply_to_peer_id=object())
    foreign = msg(12, mid=3, text="foreign")

    async def dialogs(**kw):
        yield NS(id=11, name="Selected", unread_count=1, input_entity=11,
                 message=answer, dialog=NS(read_outbox_max_id=9, read_inbox_max_id=3))
        yield NS(id=12, name="Unselected", unread_count=0, input_entity=12,
                 message=foreign, dialog=None)

    async def messages(entity, **kw):
        assert entity == 11
        if kw.get("ids") == [3]:
            return [original, foreign]
        if kw.get("ids") == 9:
            return answer
        return [answer, external]

    async def forward(target, mid, **kw):
        c.calls.append(("forward", target, mid, kw))

    c.iter_dialogs = dialogs
    c.get_messages = messages
    c.forward_messages = forward

    async def scenario():
        b = B.Bridge(c, directory)
        async def call(op, **args):
            return await b.dispatch({"owner":42,"op":op,**args})
        catalog = (await call("catalog"))["dialogs"]
        assert next(row for row in catalog if row["peer_id"] == "11")["last_text"] == "answer"
        assert "last_text" not in next(row for row in catalog if row["peer_id"] == "12")
        h = await call("history", peer="11")
        assert h["read_outbox_max_id"] == 9
        assert h["read_inbox_max_id"] == 3
        assert h["messages"][0]["reply_preview"]["text"] == "original"
        assert h["messages"][0]["reply_preview"]["sender_name"] == "Test Sender"
        assert h["messages"][0]["edited"] is True
        assert "reply_preview" not in h["messages"][1]
        with pytest.raises(B.Denied):
            await call("forward", peer="11", target_peer="12", message_id=9, confirm=True)
        store.add("12", {"11", "12"})
        with pytest.raises(ValueError):
            await call("forward", peer="11", target_peer="12", message_id=9, confirm=False)
        assert await call("forward", peer="11", target_peer="12", message_id=9, confirm=True) == {"ok": True}
        assert c.calls[-1] == ("forward", 12, 9, {"from_peer": 11})
        store.remove("11")
        with pytest.raises(B.Denied):
            await call("forward", peer="11", target_peer="12", message_id=9, confirm=True)
    asyncio.run(scenario())


def test_saved_messages_absent_from_catalog_and_captionless_upload(tmp_path):
    directory = tmp_path / "private"
    store = A.Selection(42, 42, directory)
    c = Client()
    async def get_messages(entity, **kw):
        assert entity == "me"
        return [msg(42, mid=10), msg(12)] if "ids" not in kw else msg(42, mid=kw["ids"])
    async def send_file(entity, stream, **kw):
        assert entity == "me"
        c.calls.append(("file", stream.name, stream.read(), kw))
        return msg(42, text=kw["caption"])
    c.get_messages = get_messages
    c.send_file = send_file

    async def scenario():
        b = B.Bridge(c, directory)
        async def call(op, **args):
            return await b.dispatch({"owner": 42, "op": op, **args})
        catalog = (await call("catalog"))["dialogs"]
        assert catalog[0] == {"peer_id":"42", "title":"Избранное", "unread":0, "last_id":0, "is_saved":True}
        with pytest.raises(B.Denied):
            await call("history", peer="42")
        store.add("42", {row["peer_id"] for row in catalog})
        assert len((await call("history", peer="42"))["messages"]) == 1
        for args, caption in [({}, ""), ({"text":""}, ""), ({"text":"   "}, ""), ({"text":"Подпись"}, "Подпись")]:
            await call("upload", peer="42", name="a.txt", base64="YWJj", **args)
            assert c.calls[-1] == ("file", "a.txt", b"abc", {"caption":caption, "reply_to":None, "voice_note":False, "parse_mode":None})
        store.remove("42")
        with pytest.raises(B.Denied):
            await call("upload", peer="42", name="a.txt", base64="YWJj", text="")
    asyncio.run(scenario())


def test_presence_is_private_scoped_and_preserves_telegram_precision(tmp_path):
    from datetime import timedelta
    directory = tmp_path / "private"
    store = A.Selection(42, 42, directory)
    store.add("11", {"11", "12"})
    c = Client()
    now = datetime.now(timezone.utc)
    def status(name, **kwargs):
        return type(name, (), kwargs)()
    online = status("UserStatusOnline", expires=now + timedelta(minutes=2))
    offline = status("UserStatusOffline", was_online=now - timedelta(hours=1))
    recent = status("UserStatusRecently")
    ent = NS(id=11, bot=False, status=online)
    async def dialogs(**kwargs):
        yield NS(id=11, name="Selected", unread_count=1, input_entity=11, entity=ent)
        yield NS(id=12, name="Unselected", unread_count=1, input_entity=12,
                 entity=NS(id=12, bot=False, status=online))
    c.iter_dialogs = dialogs
    async def scenario():
        b = B.Bridge(c, directory)
        async def call(op, **args):
            return await b.dispatch({"owner": 42, "op": op, **args})
        rows = {r["peer_id"]: r for r in (await call("catalog"))["dialogs"]}
        assert rows["11"]["presence"] == {"kind": "online", "expires_at": int(online.expires.timestamp())}
        assert "presence" not in rows["12"]
        assert "presence" not in rows["42"]
        ent.status = offline
        assert (await call("history", peer="11"))["presence"] == {"kind": "offline", "last_seen": int(offline.was_online.timestamp())}
        ent.status = recent
        assert (await call("history", peer="11"))["presence"] == {"kind": "recently"}
        ent.status = status("UserStatusOnline", expires=now-timedelta(seconds=2))
        assert (await call("history", peer="11"))["presence"] == {"kind": "unknown"}
        assert B.user_presence(NS(id=11, bot=True, status=online), "11") is None
        assert B.user_presence(ent, "-11") is None
        assert B.user_presence(ent, "12") is None
        assert B.user_presence(NS(id=11, status=status("UserStatusLastWeek")), "11") == {"kind":"last_week"}
        assert B.user_presence(NS(id=11, status=status("UserStatusLastMonth")), "11") == {"kind":"last_month"}
        assert B.user_presence(NS(id=11, status=status("UserStatusEmpty")), "11") == {"kind":"unknown"}
        with pytest.raises(B.Denied):
            await call("history", peer="12")
        with pytest.raises(B.Denied):
            await b.dispatch({"owner": 43, "op": "catalog"})
        store.remove("11")
        rows = {r["peer_id"]: r for r in (await call("catalog"))["dialogs"]}
        assert "presence" not in rows["11"]
        assert not any(x[0] == "read" for x in c.calls)
    asyncio.run(scenario())


def test_chats8_incoming_activity_is_ephemeral_and_scoped(tmp_path):
    directory = tmp_path / "private"
    store = A.Selection(42, 42, directory)
    store.add("11", {"11", "12"})
    c = Client()
    def update(uid, action):
        return type("UpdateUserTyping", (), {"user_id": uid, "action": type(action, (), {})()})()
    async def scenario():
        b = B.Bridge(c, directory)
        async def activity(peer="11", owner=42):
            return await b.dispatch({"owner":owner,"op":"activity","peer":peer})
        assert await activity() == {"activity":None}
        await b.on_update(update(12, "SendMessageTypingAction"))
        await b.on_update(update(42, "SendMessageTypingAction"))
        assert not b.incoming_activity
        await b.on_update(update(11, "SendMessageTypingAction"))
        a = (await activity())["activity"]
        assert a["kind"] == "typing" and 0 < a["ttl_ms"] <= 6000
        await b.on_update(update(11, "SendMessageRecordAudioAction"))
        assert (await activity())["activity"]["kind"] == "recording_audio"
        await b.on_update(update(11, "SendMessageRecordRoundAction"))
        assert (await activity())["activity"]["kind"] == "recording_video"
        await b.on_update(update(11, "SendMessageCancelAction"))
        assert await activity() == {"activity":None}
        b.incoming_activity[(42,"11")] = ("typing", B.time.monotonic()-1)
        assert await activity() == {"activity":None}
        with pytest.raises(B.Denied):
            await activity("12")
        with pytest.raises(B.Denied):
            await activity(owner=43)
        store.remove("11")
        with pytest.raises(B.Denied):
            await activity()
        await b.on_update(update(11,"SendMessageTypingAction"))
        assert not b.incoming_activity
        assert c.calls == []
    asyncio.run(scenario())


def test_chats8_unread_pins_profile_and_read_lock(tmp_path):
    from telethon import functions, types
    directory = tmp_path / "private"
    store = A.Selection(42, 42, directory)
    store.add("11", {"11", "12"})
    class Chats8Client(Client):
        def __init__(self):
            super().__init__()
            self.state = NS(unread_mark=False)
        async def iter_dialogs(self, **kw):
            yield NS(id=11, name="Selected", unread_count=0, input_entity=types.InputPeerUser(11,123),
                     entity=NS(id=11,first_name="Synthetic",last_name="Person",username="test_user",phone="secret",bot=False),
                     dialog=self.state,message=msg(11))
            yield NS(id=12,name="Other",unread_count=0,input_entity=12)
        async def __call__(self, request):
            assert isinstance(request, functions.messages.MarkDialogUnreadRequest)
            assert request.peer.peer.user_id == 11
            self.state.unread_mark = request.unread
            self.calls.append(("unread_mark",request.unread))
            return True
        async def get_messages(self, entity, **kw):
            if "filter" in kw:
                assert kw["filter"] is types.InputMessagesFilterPinned
                assert kw["limit"] == 30
                return [msg(11,mid=9,text="pinned"),msg(12,mid=8,text="other private")]
            return self.old
    c = Chats8Client()
    async def scenario():
        b = B.Bridge(c,directory)
        async def call(op,peer="11",owner=42,**args):
            return await b.dispatch({"owner":owner,"op":op,"peer":peer,**args})
        for op,args in [("peer_profile",{}),("pinned_messages",{"offset":0}),("mark_unread",{"confirm":True})]:
            with pytest.raises(B.Denied):
                await call(op,peer="12",**args)
            with pytest.raises(B.Denied):
                await call(op,owner=43,**args)
        profile = await call("peer_profile")
        assert profile["username"] == "test_user"
        assert profile["title"] == "Synthetic Person"
        assert "phone" not in profile and "secret" not in str(profile)
        pins = await call("pinned_messages",offset=0)
        assert [x["id"] for x in pins["messages"]] == [9]
        assert not pins["more"]
        with pytest.raises(ValueError):
            await call("pinned_messages",offset=-1)
        with pytest.raises(ValueError):
            await call("mark_unread")
        assert c.calls == []
        store.set_privacy(True,False,"hidden")
        assert await call("mark_unread",confirm=True) == {"ok":True}
        rows = (await b.dispatch({"owner":42,"op":"catalog"}))["dialogs"]
        assert next(x for x in rows if x["peer_id"]=="11")["unread_mark"] is True
        with pytest.raises(B.Denied):
            await call("read",message_id=9)
        assert c.calls == [("unread_mark",True)]
        store.set_privacy(False,False,"hidden")
        assert await call("read",message_id=9) == {"ok":True}
        assert c.calls[-1] == ("unread_mark",False)
        assert not c.state.unread_mark
    asyncio.run(scenario())


def test_catalog_self_presence_is_verified_and_never_uses_another_peer(tmp_path):
    from datetime import timedelta
    directory = tmp_path / "private"
    c = Client()
    now = datetime.now(timezone.utc)
    def status(name, **kwargs):
        return type(name, (), kwargs)()
    own = NS(id=42, bot=False, status=status("UserStatusOffline", was_online=now-timedelta(hours=3)))
    async def get_me():
        return own
    c.get_me = get_me
    async def dialogs(**kwargs):
        yield NS(id=11, name="Other", unread_count=1, input_entity=11,
                 entity=NS(id=11, bot=False, status=status("UserStatusOnline", expires=now+timedelta(minutes=2))))
        yield NS(id=42, name="Saved", unread_count=0, input_entity=42,
                 entity=NS(id=42, bot=False, status=status("UserStatusOnline", expires=now+timedelta(minutes=2))))
    c.iter_dialogs = dialogs
    async def scenario():
        b = B.Bridge(c,directory)
        async def catalog(owner=42):
            return await b.dispatch({"owner":owner,"op":"catalog"})
        result = await catalog()
        assert result["self_presence"] == {"kind":"offline","last_seen":int(own.status.was_online.timestamp())}
        assert all("presence" not in row for row in result["dialogs"])
        own.status = status("UserStatusOnline", expires=now+timedelta(minutes=2))
        assert (await catalog())["self_presence"] == {"kind":"online","expires_at":int(own.status.expires.timestamp())}
        own.status = status("UserStatusRecently")
        assert (await catalog())["self_presence"] == {"kind":"recently"}
        own.status = status("UserStatusOnline", expires=now-timedelta(seconds=1))
        assert (await catalog())["self_presence"] == {"kind":"unknown"}
        own.status = None
        assert (await catalog())["self_presence"] is None
        with pytest.raises(B.Denied):
            await catalog(43)
        own.id = 43
        with pytest.raises(B.Denied):
            await catalog()
        assert c.calls == []
    asyncio.run(scenario())

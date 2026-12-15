import asyncio
import base64
from datetime import datetime, timezone
from types import SimpleNamespace as NS

import pytest
from telethon import types
from fastapi import HTTPException

import android_telegram_access as access
import npcore_telegram_bridge as bridge
from user_telegram_commands import execute


PEER = "-1000000000100"
OTHER = "-1000000000200"


def topic(mid, closed=False):
    row = object.__new__(types.ForumTopic)
    row.id = mid
    row.title = "Общее" if mid == 1 else "Тема " + str(mid)
    row.unread_count = 2
    row.top_message = {1: 31, 10: 12, 20: 21}[mid]
    row.closed = closed
    row.hidden = False
    row.pinned = False
    row.my = True
    row.date = datetime.now(timezone.utc)
    row.notify_settings = NS(mute_until=None)
    return row


def msg(mid, tid, peer=PEER):
    header = NS(forum_topic=True, reply_to_top_id=tid, reply_to_msg_id=tid) if tid != 1 else None
    return NS(id=mid, chat_id=int(peer), reply_to=header, reply_to_msg_id=tid if header else None,
              message="Message " + str(mid), out=False, sender_id=42,
              date=datetime.now(timezone.utc), media=None, file=None)


class Client:
    def __init__(self):
        self.uid = 42
        self.calls = []
        self.rows = {n.id:n for n in [msg(11,10),msg(12,10),msg(21,20),msg(31,1),msg(99,10,OTHER)]}
        self.topics = {n:topic(n) for n in (1,10,20)}
        self.profile = NS(forum=True, creator=True, broadcast=False)
        self.entity = types.InputPeerChannel(100,123)

    async def get_me(self):
        return NS(id=self.uid,bot=False)

    async def iter_dialogs(self, **kwargs):
        yield NS(id=int(PEER),name="Forum",unread_count=3,input_entity=self.entity,
                 entity=self.profile,message=self.rows[12],dialog=None)
        yield NS(id=int(OTHER),name="Ordinary",unread_count=0,input_entity=types.InputPeerChannel(200,456),
                 entity=NS(forum=False),message=None,dialog=None)

    async def __call__(self, request):
        name = type(request).__name__
        self.calls.append((name,request))
        if name == "GetForumTopicsRequest":
            return NS(topics=list(self.topics.values()),messages=list(self.rows.values()),order_by_create_date=False)
        if name == "GetForumTopicsByIDRequest":
            return NS(topics=[self.topics[n] for n in request.topics if n in self.topics])
        if name == "SearchRequest":
            assert request.top_msg_id in self.topics
            return NS(messages=list(self.rows.values()))
        if name in ("ReadDiscussionRequest","UpdateNotifySettingsRequest"):
            return True
        return NS()

    async def get_messages(self, entity, **kwargs):
        self.calls.append(("get_messages", kwargs))
        if "ids" in kwargs:
            ids = kwargs["ids"]
            return [self.rows.get(n) for n in ids] if isinstance(ids,list) else self.rows.get(ids)
        return list(self.rows.values())

    async def send_message(self, entity, text, **kwargs):
        self.calls.append(("send_message",text,kwargs))
        return NS()

    async def send_file(self, entity, file, **kwargs):
        self.calls.append(("send_file",file.name,file.read(),kwargs))
        return NS()

    async def pin_message(self, entity, mid, **kwargs):
        self.calls.append(("pin_message",mid))

    async def send_read_acknowledge(self, *args, **kwargs):
        raise AssertionError("Group-wide read is forbidden")


def test_forum_identity_history_search_and_scope(tmp_path):
    async def run():
        path = tmp_path / "scope"
        store = access.Selection(42,42,path)
        store.add(PEER,{PEER,OTHER})
        c = Client()
        b = bridge.Bridge(c,path)
        async def call(action,**kwargs):
            return await b.dispatch({"owner":42,"op":"forum","peer":PEER,"action":action,**kwargs})
        result = await b.dispatch({"owner":42,"op":"catalog"})
        row = next(x for x in result["dialogs"] if x["peer_id"] == PEER)
        assert row["forum"] is True and row["last_topic_id"] == 10
        assert [r["id"] for r in (await call("list"))["topics"]] == [1,10,20]
        assert {m["id"] for m in (await call("history",topic_id=10))["messages"]} == {11,12}
        assert {m["id"] for m in (await call("history",topic_id=1))["messages"]} == {31}
        assert {m["id"] for m in (await call("history",topic_id=20,query="test"))["messages"]} == {21}
        assert (await call("resolve",topic_id=10,message_id=12))["topic"]["id"] == 10
        for kw in ({"topic_id":10,"message_id":21},{"topic_id":10,"message_id":99},{"topic_id":999,"message_id":12}):
            with pytest.raises(bridge.Denied):
                await call("resolve",**kw)
        for op in ("read","send","history"):
            with pytest.raises(bridge.Denied):
                await b.dispatch({"owner":42,"op":op,"peer":PEER,"message_id":12,"text":"wrong destination"})
        with pytest.raises(bridge.Denied):
            await b.dispatch({"owner":43,"op":"forum","peer":PEER,"action":"list"})
        with pytest.raises(bridge.Denied):
            await b.dispatch({"owner":42,"op":"forum","peer":OTHER,"action":"list"})
        store.remove(PEER)
        with pytest.raises(bridge.Denied):
            await call("list")
    asyncio.run(run())


def test_forum_text_file_read_and_closed_topic(tmp_path):
    async def run():
        path = tmp_path / "scope"
        store = access.Selection(42,42,path)
        store.add(PEER,{PEER})
        c = Client()
        b = bridge.Bridge(c,path)
        async def call(action,**kwargs):
            return await b.dispatch({"owner":42,"op":"forum","peer":PEER,"action":action,**kwargs})
        assert (await call("send",topic_id=10,text="A",request_id="a"*32))["ok"]
        assert ("send_message","A",{"reply_to":10,"parse_mode":None}) in c.calls
        assert (await call("send",topic_id=10,text="A",request_id="a"*32))["deduplicated"]
        assert sum(x[0]=="send_message" for x in c.calls)==1
        with pytest.raises(ValueError):
            await call("send",topic_id=20,text="A",request_id="a"*32)
        await call("send",topic_id=1,text="General",request_id="b"*32)
        assert ("send_message","General",{"reply_to":None,"parse_mode":None}) in c.calls
        await call("send",topic_id=10,text="Reply",reply_to=12,request_id="c"*32)
        request = next(x[1] for x in c.calls if x[0]=="SendMessageRequest")
        assert request.reply_to.reply_to_msg_id==12 and request.reply_to.top_msg_id==10
        with pytest.raises(bridge.Denied):
            await call("send",topic_id=10,text="Wrong reply",reply_to=21,request_id="d"*32)
        await call("upload",topic_id=20,text="",name="test.txt",base64=base64.b64encode(b"abc").decode(),request_id="e"*32)
        assert ("send_file","test.txt",b"abc",{"caption":"","reply_to":20,"parse_mode":None}) in c.calls
        with pytest.raises(bridge.Denied):
            await call("read",topic_id=10,message_id=21,confirm=True)
        with pytest.raises(ValueError):
            await call("read",topic_id=10,message_id=12,confirm=False)
        await call("read",topic_id=10,message_id=12,confirm=True)
        reads = [x[1] for x in c.calls if x[0]=="ReadDiscussionRequest"]
        assert len(reads)==1 and reads[0].msg_id==10 and reads[0].read_max_id==12
        store.set_privacy(True,False,"hidden")
        with pytest.raises(bridge.Denied):
            await call("read",topic_id=10,message_id=12,confirm=True)
        c.topics[10].closed=True
        with pytest.raises(bridge.Denied):
            await call("send",topic_id=10,text="Closed",request_id="f"*32)
        with pytest.raises(bridge.Denied):
            await call("pin_message",topic_id=20,message_id=12,enabled=True,confirm=True)
    asyncio.run(run())


def test_forum_user_gateway_and_topic_validation(tmp_path):
    async def run():
        path = tmp_path / "scope"
        access.Selection(42,42,path).add(PEER,{PEER})
        c = Client()
        b = bridge.Bridge(c,path)
        assert (await execute(42,{"op":"list"},b,path))["forum_topics"]
        assert (await execute(42,{"op":"forum","peer":PEER,"action":"history","topic_id":10},b,path))["topic"]["id"]==10
        with pytest.raises(HTTPException) as exc:
            await execute(42,{"op":"forum","peer":PEER,"action":"send","topic_id":10,"text":"X","owner":43},b,path)
        assert exc.value.status_code==422
        with pytest.raises(HTTPException) as exc:
            await execute(43,{"op":"forum","peer":PEER,"action":"list"},b,path)
        assert exc.value.status_code==403
    asyncio.run(run())

import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException
from npcore_user_telegram_worker import Manager, read_key, MAX_SLOTS
from user_telegram_commands import execute

D1 = "a"*64
D2 = "b"*64

class QR:
    url = "tg://login?token=synthetic"
    def __init__(self):
        self.ready = asyncio.Event()
        self.expires = datetime.now(timezone.utc)+timedelta(seconds=30)
    async def wait(self,timeout=None):
        await self.ready.wait()
    async def recreate(self):
        self.expires = datetime.now(timezone.utc)+timedelta(seconds=30)

class Client:
    def __init__(self,key):
        self.me = int(key.split("-")[-1]) if key else None
        self.qr = QR()
        self.closed = False
        self.logged_out = False
        self.session = SimpleNamespace(save=lambda: "synthetic-session-"+str(self.me))
    async def connect(self):
        self.closed = False
    async def get_me(self):
        return SimpleNamespace(id=self.me,bot=False) if self.me else None
    async def qr_login(self):
        return self.qr
    async def disconnect(self):
        self.closed = True
    async def log_out(self):
        self.logged_out = True
        self.me = None
        return True
    def add_event_handler(self,*args):
        pass
    def remove_event_handler(self,*args):
        pass

def test_qr_identity_device_binding_encrypted_restore_and_logout(tmp_path):
    async def run():
        clients = []
        def factory(key):
            client = Client(key)
            clients.append(client)
            return client
        codec = Fernet(Fernet.generate_key())
        root = tmp_path/"isolated"
        manager = Manager(root,factory,codec,lambda url:["1"*25]*25)
        async def call(uid,op,device=D1,**kw):
            return await manager.dispatch(uid,device,{"op":op,**kw})
        assert await call(42,"link_status")=={"state":"disconnected"}
        with pytest.raises(HTTPException) as e:
            await call(42,"catalog")
        assert e.value.status_code==428
        with pytest.raises(HTTPException) as e:
            await call(42,"link_begin",confirm=1)
        assert e.value.status_code==422
        result = await call(42,"link_begin",confirm=True)
        assert result["state"]=="pending" and result["qr"]
        assert await call(42,"link_status",D2)=={"state":"pending_other_device"}
        assert await call(43,"link_status")=={"state":"disconnected"}
        with pytest.raises(HTTPException) as e:
            await call(42,"link_cancel",D2)
        assert e.value.status_code==403
        key = root/"42"/"session.enc"
        assert not key.exists()
        task = manager.slots[42].task
        wrong = clients[-1]
        wrong.me = 99
        wrong.qr.ready.set()
        await task
        assert wrong.logged_out and wrong.closed
        assert await call(42,"link_status")=={"state":"wrong_account"}
        assert not key.exists()
        assert (await call(42,"link_begin",confirm=True))["state"]=="pending"
        task = manager.slots[42].task
        correct = clients[-1]
        correct.me = 42
        correct.qr.ready.set()
        await task
        assert await call(42,"link_status")=={"state":"connected"}
        assert key.is_file() and key.stat().st_mode & 0o077==0
        assert b"synthetic-session-42" not in key.read_bytes()
        assert read_key(key,codec)=="synthetic-session-42"
        assert (await call(42,"list"))["selected"]==[]
        assert await call(42,"notification_status")=={"chats":[]}
        await manager.close_client(manager.slots[42])
        manager = Manager(root,factory,codec,lambda url:["1"*25]*25)
        assert await call(42,"link_status")=={"state":"connected"}
        assert await call(43,"link_status")=={"state":"disconnected"}
        with pytest.raises(HTTPException) as e:
            await call(42,"list",owner=43)
        assert e.value.status_code==422
        assert await call(42,"link_disconnect",confirm=True)=={"state":"disconnected"}
        assert not key.exists()
        assert clients[-1].logged_out
    asyncio.run(run())

def test_immediate_cancel_and_slot_limits(tmp_path):
    async def run():
        clients=[]
        def factory(key):
            c=Client(key);clients.append(c);return c
        m=Manager(tmp_path/"private",factory,Fernet(Fernet.generate_key()),lambda _:["1"*25]*25)
        await m.dispatch(1,D1,{"op":"link_begin","confirm":True})
        assert await m.dispatch(1,D1,{"op":"link_cancel"})=={"state":"disconnected"}
        assert clients[-1].closed and not (m.root/"1"/"session.enc").exists()
        for uid in range(2,MAX_SLOTS+1):
            await m.dispatch(uid,D1,{"op":"link_status"})
        with pytest.raises(HTTPException) as e:
            await m.dispatch(MAX_SLOTS+1,D1,{"op":"link_status"})
        assert e.value.status_code==429
    asyncio.run(run())

def test_selected_chats_drafts_and_send_are_separate(tmp_path):
    class FakeBridge:
        def __init__(self,uid,peer):
            self.uid=uid;self.peer=peer;self.calls=[]
        async def dispatch(self,payload):
            self.calls.append(payload)
            assert payload["owner"]==self.uid
            if payload["op"]=="identity":return {"owner":self.uid}
            if payload["op"]=="catalog":return {"owner":self.uid,"dialogs":[{"peer_id":self.peer,"last_text":"private"}]}
            return {"ok":True}
    async def run():
        a,b=FakeBridge(42,"11"),FakeBridge(43,"22")
        ad,bd=tmp_path/"a",tmp_path/"b"
        await execute(42,{"op":"add","peer":"11"},a,ad)
        await execute(42,{"op":"save_draft","peer":"11","text":"private draft"},a,ad)
        assert (await execute(42,{"op":"drafts"},a,ad))["drafts"]=={"11":"private draft"}
        assert (await execute(43,{"op":"drafts"},b,bd))["drafts"]=={}
        with pytest.raises(HTTPException) as e:
            await execute(43,{"op":"send","peer":"11","text":"must not send"},b,bd)
        assert e.value.status_code==404
        assert not any(c["op"]=="send" for c in b.calls)
        await execute(43,{"op":"add","peer":"22"},b,bd)
        await execute(43,{"op":"send","peer":"22","text":"own message"},b,bd)
        assert any(c["op"]=="send" and c["peer"]=="22" for c in b.calls)
    asyncio.run(run())

def test_qr_expiry_rotation_and_no_stale_token(tmp_path):
    async def run():
        class ExpiringQR(QR):
            def __init__(self):
                super().__init__()
                self.expires=datetime.now(timezone.utc)+timedelta(seconds=12)
                self.waits=[]
                self.rotating=asyncio.Event()
                self.resume_rotation=asyncio.Event()
                self.next_wait=asyncio.Event()
            async def wait(self,timeout=None):
                self.waits.append(timeout)
                if len(self.waits)==1:
                    raise asyncio.TimeoutError
                self.next_wait.set()
                await self.ready.wait()
            async def recreate(self):
                self.rotating.set()
                await self.resume_rotation.wait()
                self.url="tg://login?token=renewed"
                self.expires=datetime.now(timezone.utc)+timedelta(seconds=20)
        client=Client(None)
        client.qr=ExpiringQR()
        manager=Manager(tmp_path/"private",lambda _:client,Fernet(Fernet.generate_key()),lambda url:[url])
        async def call(op,device=D1,**kw):
            return await manager.dispatch(42,device,{"op":op,**kw})
        initial=await call("link_begin",confirm=True)
        assert initial["state"]=="pending" and 3000<initial["ttl_ms"]<=12000
        assert initial["qr"]==["tg://login?token=synthetic"]
        await asyncio.wait_for(client.qr.rotating.wait(),2)
        assert 0<client.qr.waits[0]<=12
        assert await call("link_status")=={"state":"refreshing"}
        assert await call("link_status",D2)=={"state":"pending_other_device"}
        client.qr.resume_rotation.set()
        await asyncio.wait_for(client.qr.next_wait.wait(),2)
        fresh=await call("link_status")
        assert fresh["qr"]==["tg://login?token=renewed"] and 3000<fresh["ttl_ms"]<=20000
        assert 0<client.qr.waits[1]<=20
        slot=manager.slots[42]
        slot.qr_deadline=0
        assert await call("link_status")=={"state":"refreshing"}
        await call("link_cancel")
        assert client.closed and not (slot.directory/"session.enc").exists()
    asyncio.run(run())

def test_qr_failure_trace_does_not_log_secrets(tmp_path,capsys):
    async def run():
        class FailedQR(QR):
            async def wait(self,timeout=None):
                raise RuntimeError("PRIVATE_QR_TOKEN_DO_NOT_LOG")
        c=Client(None)
        c.qr=FailedQR()
        m=Manager(tmp_path/"private",lambda _:c,Fernet(Fernet.generate_key()),lambda _:["1"*25]*25)
        await m.dispatch(42,D1,{"op":"link_begin","confirm":True})
        task=m.slots[42].task
        await task
        assert await m.dispatch(42,D1,{"op":"link_status"})=={"state":"unavailable"}
        assert c.logged_out and c.closed
    asyncio.run(run())
    output=capsys.readouterr().out
    assert "event=token_created" in output and "event=failure_wait error=RuntimeError" in output
    assert "event=cleanup_unavailable" in output
    assert "PRIVATE_QR_TOKEN_DO_NOT_LOG" not in output and D1 not in output

def test_qr_accepted_identity_mismatch_is_rejected(tmp_path,capsys):
    async def run():
        class WrongQR(QR):
            async def wait(self,timeout=None):
                return SimpleNamespace(id=99,bot=False)
        c=Client(None)
        c.qr=WrongQR()
        m=Manager(tmp_path/"private",lambda _:c,Fernet(Fernet.generate_key()),lambda _:["1"*25]*25)
        await m.dispatch(42,D1,{"op":"link_begin","confirm":True})
        await m.slots[42].task
        assert await m.dispatch(42,D1,{"op":"link_status"})=={"state":"wrong_account"}
        assert c.logged_out and not (m.root/"42"/"session.enc").exists()
    asyncio.run(run())
    assert "event=accepted_identity_mismatch" in capsys.readouterr().out

def test_user_real_bridge_send_with_receipt_and_isolation(tmp_path,capsys):
    from test_android_telegram_bridge import Client as BridgeClient
    from npcore_user_telegram_worker import UserBridge
    async def run():
        c=BridgeClient()
        directory=tmp_path/"private"
        b=UserBridge(c,directory)
        await execute(42,{"op":"add","peer":"11"},b,directory)
        payload={"op":"send","peer":"11","text":"private synthetic text","request_id":"a"*32}
        result=await execute(42,payload,b,directory)
        assert result["message"]["text"]==payload["text"]
        assert await execute(42,payload,b,directory)=={"ok":True,"deduplicated":True}
        assert len([x for x in c.calls if x[0]=="send"])==1
        with pytest.raises(HTTPException):
            await execute(42,{**payload,"peer":"12"},b,directory)
        class Rejected(Exception):
            pass
        async def reject(*args,**kwargs):
            raise Rejected("secret error message")
        c.send_message=reject
        failed={**payload,"request_id":"b"*32}
        with pytest.raises(HTTPException) as exc:
            await execute(42,failed,b,directory)
        assert exc.value.status_code==409
    asyncio.run(run())
    log=capsys.readouterr().out
    assert "event=telegram_accepted" in log and "event=deduplicated" in log
    assert "event=telegram_rejected error=Rejected" in log
    assert "secret error message" not in log and "private synthetic text" not in log

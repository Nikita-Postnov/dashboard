"""Independent per-account MTProto service. QR consent only; no owner client, passwords, or OTP."""
import asyncio
import json
import os
import re
import secrets
import signal
import socket
import stat
import struct
import time
from pathlib import Path
from dataclasses import dataclass, field
from fastapi import HTTPException
from npcore_telegram_bridge import Bridge, private_dir
from user_telegram_commands import execute
import android_telegram_access as access

ROOT = Path("/var/lib/npcore-user-telegram")
LIMIT = 12 * 1024 * 1024
MAX_SLOTS = 8
IDLE_SECONDS = 180
QR_LINK_SECONDS = 300
QR_HIDE_SECONDS = 3

def qr_trace(slot, event, error=None):
    # No account IDs, QR tokens, API credentials, session strings or exception messages.
    if slot.attempt:
        name = type(error).__name__ if error is not None else "none"
        name = name if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,80}",name) else "UnknownError"
        print(f"USER_QR attempt={slot.attempt} event={event} error={name}",flush=True)


def fail(status):
    raise HTTPException(status, "User Telegram operation unavailable")

def read_key(path, codec):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return None
    with os.fdopen(fd,"rb") as file:
        st = os.fstat(file.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
            fail(503)
        data = file.read(8193)
    if not 1 <= len(data) <= 8192:
        fail(503)
    raw = codec.decrypt(data)
    if not 1 <= len(raw) <= 4096:
        fail(503)
    return raw.decode("ascii")

def save_key(path, value, codec):
    data = value.encode("ascii")
    if not 1 <= len(data) <= 4096:
        fail(503)
    data = codec.encrypt(data)
    tmp = path.with_name(".session-"+secrets.token_hex(16))
    try:
        fd = os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,"wb") as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        os.replace(tmp,path)
    finally:
        tmp.unlink(missing_ok=True)

def qr_matrix(url):
    import qrcode
    if not re.fullmatch(r"tg://login\?token=[A-Za-z0-9_=-]{1,2048}",url):
        fail(503)
    qr = qrcode.QRCode(border=4,box_size=1)
    qr.add_data(url)
    qr.make(fit=True)
    return ["".join("1" if p else "0" for p in row) for row in qr.get_matrix()]

@dataclass
class Slot:
    directory: Path
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    client: object = None
    bridge: object = None
    task: object = None
    pending_client: object = None
    device: str = ""
    qr: object = None
    qr_deadline: float = 0.0
    attempt: str = ""
    state: str = "disconnected"
    touched: float = field(default_factory=time.monotonic)

class UserBridge(Bridge):
    async def outgoing(self, req, invoke):
        async def traced():
            try:
                result = await invoke()
            except Exception as exc:
                name = type(exc).__name__
                if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,80}",name):
                    name = "UnknownError"
                print(f"USER_SEND op={req['op']} event=telegram_rejected error={name}",flush=True)
                raise
            print(f"USER_SEND op={req['op']} event=telegram_accepted error=none",flush=True)
            return result
        try:
            replay,result = await super().outgoing(req,traced)
        except Exception as exc:
            name = type(exc).__name__
            if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,80}",name):
                name = "UnknownError"
            print(f"USER_SEND op={req['op']} event=outgoing_failed error={name}",flush=True)
            raise
        print(f"USER_SEND op={req['op']} event={'deduplicated' if replay else 'confirmed'} error=none",flush=True)
        return replay,result

class Manager:
    def __init__(self, root, factory, codec, matrix=qr_matrix):
        self.root = Path(root)
        private_dir(self.root)
        self.factory = factory
        self.codec = codec
        self.matrix = matrix
        self.slots = {}

    def slot(self, uid):
        if type(uid) is not int or not 0 < uid <= 2**63-1:
            fail(403)
        if uid not in self.slots:
            if len(self.slots)>=MAX_SLOTS:
                fail(429)
            directory = self.root / str(uid)
            private_dir(directory)
            self.slots[uid] = Slot(directory)
        slot = self.slots[uid]
        slot.touched = time.monotonic()
        return slot

    async def close_client(self, slot):
        client, bridge = slot.client, slot.bridge
        slot.client = slot.bridge = None
        if client:
            if bridge:
                client.remove_event_handler(bridge.on_update)
            await client.disconnect()

    def attach(self, slot, client):
        bridge = UserBridge(client,slot.directory)
        client.add_event_handler(bridge.on_update)
        slot.client,slot.bridge = client,bridge
        slot.state = "connected"

    async def load(self, uid, slot):
        if slot.task:
            return False
        key = slot.directory / "session.enc"
        if slot.client is None:
            value = read_key(key,self.codec)
            if value is None:
                if slot.state=="connected":
                    slot.state="disconnected"
                return False
            client = self.factory(value)
            try:
                await client.connect()
                me = await client.get_me()
                if not me or me.id != uid or me.bot:
                    slot.state = "wrong_account" if me else "disconnected"
                    key.unlink(missing_ok=True)
                    await client.disconnect()
                    return False
                self.attach(slot,client)
                return True
            except BaseException:
                await client.disconnect()
                raise
        me = await slot.client.get_me()
        if not me or me.id != uid or me.bot:
            await self.close_client(slot)
            key.unlink(missing_ok=True)
            slot.state = "wrong_account" if me else "disconnected"
            return False
        return True

    def publish_qr(self, slot, qr, deadline):
        remaining = min(qr.expires.timestamp()-time.time(), deadline-time.monotonic())
        slot.qr_deadline = time.monotonic()+max(0,remaining)
        slot.qr = self.matrix(qr.url) if remaining>QR_HIDE_SECONDS else None

    def pending(self, slot, device):
        if slot.task:
            if slot.device != device:
                return {"state":"pending_other_device"}
            remaining = int((slot.qr_deadline-time.monotonic())*1000)
            if slot.qr is None or remaining<=QR_HIDE_SECONDS*1000:
                return {"state":"refreshing"}
            return {"state":"pending","qr":slot.qr,"ttl_ms":remaining}
        return {"state":slot.state}

    async def stop_pending(self, slot):
        task = slot.task
        if task:
            qr_trace(slot,"cancel_requested")
            pending = slot.pending_client
            task.cancel()
            await asyncio.gather(task,return_exceptions=True)
            if slot.pending_client is pending and pending is not None:
                try:
                    await asyncio.wait_for(pending.log_out(),5)
                except Exception:
                    pass
                await pending.disconnect()
            slot.pending_client = None
            slot.task = slot.qr = None
            slot.qr_deadline = 0.0
            slot.device = ""
            slot.state = "disconnected"

    async def wait_qr(self, uid, slot, client, qr, deadline):
        keep = False
        wrote = False
        state = "expired"
        phase = "wait"
        try:
            qr_trace(slot,"waiting_for_scan")
            for _ in range(24):
                if time.monotonic()>=deadline:
                    return
                remaining = min(slot.qr_deadline-time.monotonic(),deadline-time.monotonic())
                if remaining>0:
                    try:
                        accepted = await qr.wait(timeout=remaining)
                        qr_trace(slot,"telegram_accepted")
                        if accepted is not None and (getattr(accepted,"id",None)!=uid or getattr(accepted,"bot",False)):
                            state = "wrong_account"
                            qr_trace(slot,"accepted_identity_mismatch")
                            return
                        break
                    except Exception as exc:
                        if not isinstance(exc,asyncio.TimeoutError) and type(exc).__name__!="AuthTokenExpiredError":
                            raise
                # Never serve the old QR while obtaining a replacement.
                slot.qr = None
                slot.qr_deadline = 0.0
                remaining = deadline-time.monotonic()
                if remaining<=QR_HIDE_SECONDS:
                    return
                phase = "rotate"
                qr_trace(slot,"token_rotation")
                await asyncio.wait_for(qr.recreate(),timeout=min(15,remaining))
                self.publish_qr(slot,qr,deadline)
                phase = "wait"
            else:
                return
            phase = "identity"
            qr_trace(slot,"identity_check")
            me = await client.get_me()
            if me is None:
                # A successful QR response can precede a usable get_me response.
                # Retry only this read-only check, never bypass it.
                for _ in range(2):
                    await asyncio.sleep(0.5)
                    me = await client.get_me()
                    if me is not None:
                        break
            if me is None:
                state = "identity_unavailable"
                qr_trace(slot,"identity_missing")
                return
            if me.id != uid or me.bot:
                state = "wrong_account"
                qr_trace(slot,"identity_mismatch")
                return
            qr_trace(slot,"identity_verified")
            phase = "persist"
            async with slot.lock:
                if slot.task is not asyncio.current_task():
                    return
                save_key(slot.directory/"session.enc",client.session.save(),self.codec)
                wrote = True
                qr_trace(slot,"session_saved")
                phase = "attach"
                self.attach(slot,client)
                keep = True
                state = "connected"
                qr_trace(slot,"connected")
        except asyncio.CancelledError:
            state = "disconnected"
            qr_trace(slot,"cancelled")
            raise
        except Exception as exc:
            state = "two_factor" if type(exc).__name__=="SessionPasswordNeededError" else {
                "identity":"identity_unavailable","persist":"session_storage_failed","attach":"session_attach_failed"
            }.get(phase,"unavailable")
            qr_trace(slot,"failure_"+phase,exc)
        finally:
            if not keep:
                qr_trace(slot,"cleanup_"+state)
                if wrote:
                    (slot.directory/"session.enc").unlink(missing_ok=True)
                try:
                    await asyncio.wait_for(client.log_out(),5)
                except Exception:
                    pass
                try:
                    await client.disconnect()
                except Exception:
                    pass
            if slot.task is asyncio.current_task():
                slot.task = slot.qr = None
                slot.qr_deadline = 0.0
                slot.pending_client = None
                slot.device = ""
                slot.state = state
                slot.touched = time.monotonic()

    async def dispatch(self, uid, device, payload):
        if type(device) is not str or not re.fullmatch("[a-f0-9]{64}",device):
            fail(403)
        if type(payload) is not dict or type(payload.get("op")) is not str:
            fail(422)
        if {"uid","owner","device","session","proof","token"} & payload.keys():
            fail(422)
        if uid==0 and payload=={"op":"service_probe"}:
            client = self.factory(None)
            try:
                await client.connect()
                qr = await client.qr_login()
                if not self.matrix(qr.url):
                    fail(503)
                return {"ok":True}
            finally:
                await client.disconnect()
        slot = self.slot(uid)
        async with slot.lock:
            slot.touched = time.monotonic()
            op = payload["op"]
            if op in ("link_status","link_cancel","link_disconnect"):
                if set(payload)!={"op"} and not (op=="link_disconnect" and set(payload)=={"op","confirm"} and payload.get("confirm") is True):
                    fail(422)
                if op=="link_status":
                    if slot.task:
                        return self.pending(slot,device)
                    if await self.load(uid,slot):
                        return {"state":"connected"}
                    return self.pending(slot,device)
                if op=="link_cancel":
                    if slot.task and slot.device != device:
                        fail(403)
                    await self.stop_pending(slot)
                    return self.pending(slot,device)
                if set(payload)!={"op","confirm"} or payload.get("confirm") is not True:
                    fail(422)
                await self.stop_pending(slot)
                if await self.load(uid,slot):
                    if not await slot.client.log_out():
                        fail(503)
                    await self.close_client(slot)
                    (slot.directory/"session.enc").unlink(missing_ok=True)
                slot.state = "disconnected"
                return {"state":"disconnected"}
            if op=="link_begin":
                if set(payload)!={"op","confirm"} or payload.get("confirm") is not True:
                    fail(422)
                if slot.task:
                    return self.pending(slot,device)
                if await self.load(uid,slot):
                    return {"state":"connected"}
                slot.attempt = secrets.token_hex(6)
                qr_trace(slot,"begin")
                client = self.factory(None)
                try:
                    await client.connect()
                    qr_trace(slot,"transport_connected")
                    qr = await client.qr_login()
                    qr_trace(slot,"token_created")
                    deadline = time.monotonic()+QR_LINK_SECONDS
                    self.publish_qr(slot,qr,deadline)
                    slot.device = device
                    slot.state = "pending"
                    slot.pending_client = client
                    slot.task = asyncio.create_task(self.wait_qr(uid,slot,client,qr,deadline))
                    return self.pending(slot,device)
                except BaseException as exc:
                    qr_trace(slot,"failure_begin",exc)
                    await client.disconnect()
                    raise
            if op=="notification_status":
                if set(payload)!={"op"}:
                    fail(422)
                if not await self.load(uid,slot):
                    return {"chats":[]}
                store = access.Selection(uid,uid,slot.directory)
                if (await asyncio.to_thread(store.privacy))["notifications"]=="none":
                    return {"chats":[]}
                peers = {x["peer_id"] for x in await asyncio.to_thread(store.list) if x["notifications"]}
                if not peers:
                    return {"chats":[]}
                catalog = await slot.bridge.dispatch({"owner":uid,"op":"catalog"})
                access.verify_telegram_account(uid,catalog["owner"])
                rows = []
                for item in catalog["dialogs"]:
                    if item["peer_id"] not in peers:
                        continue
                    row = {k:item[k] for k in ("peer_id","last_id","unread")}
                    if item.get("forum") is True:
                        row["forum"] = True
                        topic = item.get("last_topic_id")
                        if type(topic) is int and 0 < topic <= 2147483647 and item["unread"] > 0:
                            try:
                                detail = await slot.bridge.dispatch({"owner":uid,"op":"forum","peer":item["peer_id"],
                                    "action":"resolve","topic_id":topic,"message_id":item["last_id"]})
                                if detail["topic"]["id"] == topic:
                                    row["topic_id"] = topic
                                    row["topic_muted"] = detail["topic"]["muted"] is True
                            except Exception:
                                pass
                    rows.append(row)
                peers = {x["peer_id"] for x in await asyncio.to_thread(store.list) if x["notifications"]}
                if (await asyncio.to_thread(store.privacy))["notifications"] == "none":
                    return {"chats":[]}
                return {"chats":[row for row in rows if row["peer_id"] in peers]}
            if not await self.load(uid,slot):
                fail(428)
            outgoing = op in ("send","upload","album","schedule","forward","forward_many")
            if outgoing:
                print(f"USER_SEND op={op} event=command_received error=none",flush=True)
            try:
                result = await execute(uid,payload,slot.bridge,slot.directory)
            except Exception as exc:
                if outgoing:
                    name = type(exc).__name__
                    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,80}",name):
                        name = "UnknownError"
                    status = exc.status_code if isinstance(exc,HTTPException) else 503
                    print(f"USER_SEND op={op} event=command_failed error={name} status={status}",flush=True)
                raise
            if outgoing:
                print(f"USER_SEND op={op} event=command_completed error=none",flush=True)
            return result

    async def reap(self):
        for uid,slot in list(self.slots.items()):
            if slot.task or slot.lock.locked() or time.monotonic()-slot.touched<IDLE_SECONDS:
                continue
            async with slot.lock:
                if slot.task or time.monotonic()-slot.touched<IDLE_SECONDS:
                    continue
                touched = slot.touched
                try:
                    await self.close_client(slot)
                except Exception:
                    pass
                if slot.touched==touched:
                    self.slots.pop(uid,None)

    async def handle(self, reader, writer):
        try:
            sock = writer.get_extra_info("socket")
            _,uid,_ = struct.unpack("3i",sock.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,struct.calcsize("3i")))
            if uid!=0:
                fail(403)
            raw = await asyncio.wait_for(reader.readline(),5)
            if not raw.endswith(b"\n") or len(raw)>LIMIT:
                fail(422)
            value = json.loads(raw)
            if type(value) is not dict or set(value)!={"uid","device","payload"}:
                fail(422)
            result = await asyncio.wait_for(self.dispatch(value["uid"],value["device"],value["payload"]),90)
            reply = {"ok":True,"data":result}
        except HTTPException as exc:
            reply = {"ok":False,"status":exc.status_code}
        except Exception:
            reply = {"ok":False,"status":503}
        try:
            data = json.dumps(reply,ensure_ascii=False).encode()+b"\n"
            if len(data)>LIMIT:
                data = b'{"ok":false,"status":503}\n'
            writer.write(data)
            await asyncio.wait_for(writer.drain(),5)
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass

async def main():
    import fcntl
    from telethon import TelegramClient
    from telethon.sessions import StringSession
    from cryptography.fernet import Fernet
    codec = Fernet(os.environ["NPCORE_USER_TELEGRAM_SESSION_KEY"].encode("ascii"))
    api_id = int(os.environ["NPCORE_USER_TELEGRAM_API_ID"])
    api_hash = os.environ["NPCORE_USER_TELEGRAM_API_HASH"]
    if api_id<=0 or not re.fullmatch("[0-9a-fA-F]{32}",api_hash):
        raise RuntimeError("Invalid app credentials")
    proxy = None
    port = os.environ.get("NPCORE_USER_TELEGRAM_SOCKS_PORT")
    if port:
        if not 1<=int(port)<=65535:
            raise RuntimeError("Invalid SOCKS port")
        proxy = ("socks5","127.0.0.1",int(port),True)
    manager = Manager(ROOT,lambda key: TelegramClient(StringSession(key or ""),api_id,api_hash,
                      device_model="NPCore User",app_version="1.0.4",proxy=proxy,
                      connection_retries=2,request_retries=2,timeout=10),codec)
    lock_fd = os.open(ROOT/"worker.lock",os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    fcntl.flock(lock_fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    path = ROOT/"bridge.sock"
    if path.exists() or path.is_symlink():
        if not stat.S_ISSOCK(path.lstat().st_mode):
            raise RuntimeError("Unsafe socket")
        path.unlink()
    server = await asyncio.start_unix_server(manager.handle,path=str(path),limit=LIMIT)
    os.chmod(path,0o600)
    stop = asyncio.Event()
    asyncio.get_running_loop().add_signal_handler(signal.SIGTERM,stop.set)
    try:
        async with server:
            while not stop.is_set():
                try:
                    await asyncio.wait_for(stop.wait(),30)
                except asyncio.TimeoutError:
                    await manager.reap()
    finally:
        server.close()
        await server.wait_closed()
        for slot in list(manager.slots.values()):
            async with slot.lock:
                await manager.stop_pending(slot)
                await manager.close_client(slot)
        path.unlink(missing_ok=True)
        os.close(lock_fd)

if __name__=="__main__":
    asyncio.run(main())

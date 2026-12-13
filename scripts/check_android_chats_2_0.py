"""Offline preflight for Chats 2.0. All Telegram operations use a synthetic client."""
import asyncio
import base64
import importlib.util
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace as NS, ModuleType

ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from check_android_conversation_ui import Client as OldClient, load

def load_access():
    # Test the real storage implementation without loading the production dashboard.
    # HTTPException is the only FastAPI dependency used by storage.
    class HTTPException(Exception):
        def __init__(self, status_code, detail=""):
            self.status_code = status_code
            super().__init__(detail)
    fa = ModuleType("fastapi")
    fa.HTTPException = HTTPException
    previous = {k: sys.modules.get(k) for k in ("fastapi", "android_app_api")}
    try:
        sys.modules["fastapi"] = fa
        sys.modules["android_app_api"] = ModuleType("android_app_api")
        spec = importlib.util.spec_from_file_location("candidate_access", ROOT / "android_telegram_access.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        for key, value in previous.items():
            if value is None:
                sys.modules.pop(key, None)
            else:
                sys.modules[key] = value

def msg(mid, peer=11, text="synthetic", out=False):
    return NS(id=mid, chat_id=peer, message=text, date=None, out=out, sender_id=11,
              reply_to_msg_id=None, media=None, file=None)

class Client(OldClient):
    def __init__(self):
        super().__init__()
        self.calls = []
        self.old = msg(9)
        self.items = {9: self.old, 10: msg(10, out=True), 11: msg(11)}
    async def get_messages(self, entity, **kw):
        if "ids" in kw:
            return self.items.get(kw["ids"])
        return list(self.items.values())
    async def iter_messages(self, entity, **kw):
        assert kw == {"min_id": 8, "reverse": True, "limit": 200}
        for item in (msg(9, out=True), msg(10, peer=12), msg(11)):
            yield item
    async def pin_message(self, entity, mid, **kw):
        self.calls.append(("pin", entity, mid, kw))
    async def unpin_message(self, entity, mid):
        self.calls.append(("unpin", entity, mid))
    async def __call__(self, request):
        self.calls.append(("reaction", request))
    async def send_file(self, entity, file, **kw):
        if isinstance(file, list):
            assert len(file) == 2
            assert all(x.read().startswith(b"\xff\xd8\xff") for x in file)
            self.calls.append(("album", entity, kw))
            return [msg(20, out=True), msg(21, out=True)]
        self.calls.append(("file", entity, file.read(), kw))
        return msg(22, out=True)
    async def send_message(self, entity, body, **kw):
        self.calls.append(("send", entity, body, kw))
        return msg(23, text=body, out=True)
    async def send_read_acknowledge(self, *args, **kw):
        raise AssertionError("Implicit read acknowledgement is forbidden")

async def run(B, A):
    with tempfile.TemporaryDirectory(prefix="npcore-chats-v2-") as tmp:
        root = Path(tmp) / "private"
        a = A.Selection(42, 42, root)
        other = A.Selection(43, 43, root)
        a.add("11", {"11", "12"})
        a.add("12", {"11", "12"})
        a.save_draft("11", "unsent")
        assert A.Selection(42, 42, root).drafts() == {"11": "unsent"}
        assert other.drafts() == {}
        try:
            other.save_draft("11", "denied")
        except A.HTTPException as e:
            assert e.status_code == 404
        else:
            raise AssertionError("Cross-owner draft accepted")
        a.save_draft("11", "")
        assert a.drafts() == {}
        a.save_draft("12", "remove me")
        a.remove("12")
        assert a.drafts() == {}
        a.add("12", {"12"})
        assert a.drafts() == {}
        print("CHATS_DRAFT_SCOPE=PASS")
        c = Client()
        bridge = B.Bridge(c, root)
        async def call(op, **kw):
            return await bridge.dispatch({"owner": 42, "peer": "11", "op": op, **kw})
        async def deny(exc, op, **kw):
            try:
                await call(op, **kw)
            except exc:
                return
            raise AssertionError("Expected rejection: " + op)
        assert await call("first_unread") == {"message_id": 11}
        await call("pin", message_id=9, enabled=True, confirm=True)
        assert c.calls[-1] == ("pin", 11, 9, {"notify": False})
        await call("pin", message_id=9, enabled=False, confirm=True)
        assert c.calls[-1] == ("unpin", 11, 9)
        await deny(ValueError, "pin", message_id=9, enabled=True, confirm=False)
        await call("react", message_id=9, emoji="👍")
        reaction = c.calls[-1][1]
        assert reaction.msg_id == 9 and reaction.reaction[0].emoticon == "👍"
        for emoji in ("🥰", "🤔", "🤩", "😱", "🙏", "💯", "🤝", "😍", "😎", "💔", "😡", "👀", "😁", "🤗", "⚡", "👌"):
            await call("react", message_id=9, emoji=emoji)
            assert c.calls[-1][1].reaction[0].emoticon == emoji
        await call("react", message_id=9, emoji="")
        assert c.calls[-1][1].reaction == []
        await deny(ValueError, "react", message_id=9, emoji="invalid")
        await deny(B.Denied, "react", message_id=9, peer="99", emoji="👍")
        await call("forward_many", message_ids=[10, 9, 10], target_peer="12", confirm=True)
        assert c.forwarded[-1] == (12, [9, 10], {"from_peer": 11})
        await deny(ValueError, "forward_many", message_ids=[], target_peer="12", confirm=True)
        await deny(B.Denied, "forward_many", message_ids=[9, 999], target_peer="12", confirm=True)
        a.remove("12")
        await deny(B.Denied, "forward_many", message_ids=[9], target_peer="12", confirm=True)
        print("CHATS_READ_REACTION_PIN_FORWARD=PASS")
        image = base64.b64encode(b"\xff\xd8\xff\xd9").decode()
        files = [{"name": "a.jpg", "base64": image}, {"name": "b.jpg", "base64": image}]
        result = await call("album", files=files, text="")
        assert len(result["messages"]) == 2 and c.calls[-1] == ("album", 11, {"caption": "", "reply_to": None, "parse_mode": None})
        await deny(ValueError, "album", files=[files[0]], text="")
        await deny(ValueError, "album", files=[files[0], {"name": "fake.jpg", "base64": "YWJj"}])
        await deny(ValueError, "album", files=[files[0], {"name": "../x.jpg", "base64": image}])
        await call("upload", name="a.jpg", base64=image, text="", force_document=True)
        assert c.calls[-1][3]["force_document"] is True
        await deny(ValueError, "upload", name="a.jpg", base64=image, force_document="true")
        print("CHATS_MEDIA=PASS")
        await call("send", text="**bold**", format="markdown")
        assert c.calls[-1][3]["parse_mode"] == "md"
        await call("send", text="**plain**")
        assert c.calls[-1][3]["parse_mode"] is None
        await deny(ValueError, "send", text="test", format="invalid")
        at = int(time.time()) + 600
        await call("schedule", text="later", at=at, confirm=True)
        assert int(c.calls[-1][3]["schedule"].timestamp()) == at
        await deny(ValueError, "schedule", text="later", at=at, confirm=False)
        await deny(ValueError, "schedule", text="later", at=1, confirm=True)
        print("CHATS_FORMAT_SCHEDULE=PASS")
        a.remove("11")
        await deny(B.Denied, "album", files=files)
        await deny(B.Denied, "first_unread")
    print("SYNTHETIC_CHATS_2_0_PREFLIGHT=PASS")

if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Assertions required")
    asyncio.run(run(load(ROOT / "npcore_telegram_bridge.py"), load_access()))

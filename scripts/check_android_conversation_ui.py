"""Synthetic attachment preflight: no real Telegram session, credentials or messages."""
import asyncio
import base64
import importlib.util
import json
import sqlite3
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace as NS


def load(path):
    spec = importlib.util.spec_from_file_location("media_candidate", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Client:
    def __init__(self):
        self.uid = 42
        self.downloads = 0
        self.forwarded = []
        self.avatar_data = b"\xff\xd8\xff\xd9"
        self.avatar_calls = 0
        self.avatar_hook = None
        self.data = b"\xff\xd8\xff\xd9"
        self.old = NS(id=9, chat_id=11, message="test", date=None, out=False,
                      sender_id=11, reply_to_msg_id=None, media=object(),
                      photo=object(), file=NS(name=None, size=None,
                      mime_type="image/jpeg", ext=".jpg"))

    async def get_me(self):
        return NS(id=self.uid, bot=False)

    async def iter_dialogs(self, **kw):
        yield NS(id=11, input_entity=11, name="Synthetic", unread_count=1,
                 message=self.old, entity=NS(id=11, photo=NS(photo_id=9007199254740993)),
                 dialog=NS(read_outbox_max_id=9, read_inbox_max_id=8))
        yield NS(id=12, input_entity=12, name="Other", unread_count=0,
                 message=NS(id=4, chat_id=12, message="not selected", out=False, date=None,
                            media=None, file=None), entity=NS(photo=NS(photo_id=1234)), dialog=None)

    async def get_messages(self, entity, **kw):
        if kw.get("ids") == [8]:
            return [NS(id=8, chat_id=11, message="Original message", out=True, date=None,
                       media=None, file=None, sender=NS(first_name="Test", last_name="Sender")),
                    NS(id=8, chat_id=12, message="wrong peer", out=True, date=None,
                       media=None, file=None)]
        return self.old if "ids" in kw else [self.old]

    async def forward_messages(self, target, mid, **kw):
        self.forwarded.append((target, mid, kw))

    async def send_file(self, entity, stream, **kw):
        assert entity == "me"
        assert stream.read() == b"abc"
        assert kw["caption"] in ("", "caption")
        return NS(id=10, chat_id=42, message=kw["caption"], date=None, out=True,
                  sender_id=42, reply_to_msg_id=None, media=None, file=None)

    async def download_profile_photo(self, entity, file, download_big):
        assert entity.id == 11 and entity.photo.photo_id == 9007199254740993 and download_big is False
        self.avatar_calls += 1
        if self.avatar_hook:
            self.avatar_hook()
        if self.avatar_data is None:
            return None
        file.write(self.avatar_data)
        return file

    async def download_media(self, old, file, thumb=None):
        assert old is self.old
        self.downloads += 1
        file.write(b"\xff\xd8\xff\xd9" if thumb is not None else self.data)
        return file


async def run(B):
    with tempfile.TemporaryDirectory(prefix="npcore-media-test-") as directory:
        root = Path(directory)
        db = root / "selected.sqlite3"
        with sqlite3.connect(db) as c:
            c.execute("CREATE TABLE selected(owner TEXT, peer TEXT)")
            c.execute("INSERT INTO selected VALUES (?,?)", ("42", "11"))
        db.chmod(0o600)
        client = Client()
        bridge = B.Bridge(client, root)
        request = {"owner": 42, "op": "download", "peer": "11", "message_id": 9}

        async def reject(expected, **changes):
            try:
                await bridge.dispatch({**request, **changes})
            except expected:
                return
            raise AssertionError("Expected request rejection")

        original_download = await bridge.dispatch(request)
        assert original_download == {"name": "telegram-9.jpg", "mime": "image/jpeg",
                        "base64": base64.b64encode(client.data).decode()}
        history = await bridge.dispatch({**request, "op": "history"})
        assert history["messages"][0]["attachment"] == {
            "name": "telegram-9.jpg", "size": None, "mime": "image/jpeg"}
        assert history["read_outbox_max_id"] == 9
        assert history["read_inbox_max_id"] == 8
        catalog = await bridge.dispatch({"owner": 42, "op": "catalog"})
        assert catalog["dialogs"][0]["title"] == "Избранное"
        assert catalog["dialogs"][0]["peer_id"] == "42"
        assert catalog["dialogs"][0]["is_saved"] is True
        assert catalog["dialogs"][1]["last_text"] == "test"
        assert "last_text" not in catalog["dialogs"][2]
        assert catalog["dialogs"][1]["avatar_key"] == "9007199254740993"
        assert "avatar_key" not in catalog["dialogs"][2]
        async def avatar(**changes):
            return await bridge.dispatch({"owner":42,"op":"avatar","peer":"11",**changes})
        assert await avatar() == {"mime":"image/jpeg","base64":"/9j/2Q=="}
        await reject(B.Denied, op="avatar", owner=43)
        await reject(B.Denied, op="avatar", peer="12")
        assert client.avatar_calls == 1
        for mime, avatar_bytes in [("image/png", b"\x89PNG\r\n\x1a\n"), ("image/webp", b"RIFF0000WEBP")]:
            client.avatar_data = avatar_bytes
            assert await avatar() == {"mime":mime,"base64":base64.b64encode(avatar_bytes).decode()}
        client.avatar_data = None
        assert await avatar() == {"mime":None,"base64":""}
        client.avatar_data = b"not an image"
        await reject(ValueError, op="avatar")
        client.avatar_data = b"x" * (B.MAX_AVATAR + 1)
        await reject(ValueError, op="avatar")
        client.avatar_data = b"\xff\xd8\xff\xd9"
        def revoke_during_download():
            with sqlite3.connect(db) as c:
                c.execute("DELETE FROM selected WHERE peer='11'")
        client.avatar_hook = revoke_during_download
        await reject(B.Denied, op="avatar")
        client.avatar_hook = None
        with sqlite3.connect(db) as c:
            c.execute("INSERT INTO selected VALUES (?,?)", ("42", "11"))
        print("SYNTHETIC_AVATAR_SCOPE_AND_LIMITS=PASS")
        await reject(B.Denied, op="history", peer="42")
        with sqlite3.connect(db) as c:
            c.execute("INSERT INTO selected VALUES (?,?)", ("42", "42"))
        count_avatar = client.avatar_calls
        assert await avatar(peer="42") == {"mime":None,"base64":""}
        assert client.avatar_calls == count_avatar
        for caption in ("", "   ", "caption"):
            sent = await bridge.dispatch({"owner":42,"op":"upload","peer":"42",
                "name":"file.txt","base64":"YWJj","text":caption})
            assert sent["message"]["text"] == (caption if caption.strip() else "")
        with sqlite3.connect(db) as c:
            c.execute("DELETE FROM selected WHERE peer='42'")
        await reject(B.Denied, op="upload", peer="42", name="file.txt", base64="YWJj", text="")
        client.old.reply_to_msg_id = 8
        history = await bridge.dispatch({**request, "op": "history"})
        assert history["messages"][0]["reply_preview"]["text"] == "Original message"
        assert history["messages"][0]["reply_preview"]["sender_name"] == "Test Sender"
        client.old.reply_to = NS(reply_to_peer_id=object())
        history = await bridge.dispatch({**request, "op": "history"})
        assert history["messages"][0]["reply_external"] is True
        assert "reply_preview" not in history["messages"][0]
        client.old.reply_to = None
        client.old.reply_to_msg_id = None
        await reject(B.Denied, op="forward", target_peer="12", confirm=True)
        with sqlite3.connect(db) as c:
            c.execute("INSERT INTO selected VALUES (?,?)", ("42", "12"))
        await reject(ValueError, op="forward", target_peer="12", confirm=False)
        assert await bridge.dispatch({**request, "op": "forward", "target_peer": "12", "confirm": True}) == {"ok": True}
        assert client.forwarded == [(12, 9, {"from_peer": 11})]
        with sqlite3.connect(db) as c:
            c.execute("DELETE FROM selected WHERE peer='12'")
        await reject(B.Denied, op="forward", target_peer="12", confirm=True)
        client.old.file.name = r"..\..\sample.jpg"
        assert B.message(client.old)["attachment"]["name"] == "sample.jpg"
        client.old.file.mime_type = ""
        assert B.message(client.old)["attachment"]["mime"] == "image/jpeg"
        client.old.file.size = 999
        assert (await bridge.dispatch(request))["base64"] == original_download["base64"]
        count = client.downloads
        await reject(B.Denied, owner=43)
        await reject(B.Denied, peer="12")
        client.old.chat_id = 12
        await reject(B.Denied)
        client.old.chat_id = 11
        client.old.file.size = B.MAX_FILE + 1
        await reject(ValueError)
        assert client.downloads == count
        preview = await bridge.dispatch({**request, "op": "preview"})
        assert preview["mime"] == "image/jpeg" and preview["base64"] == "/9j/2Q=="
        await reject(B.Denied, op="preview", owner=43)
        client.old.grouped_id = 9007199254740993
        assert B.message(client.old)["group_id"] == "9007199254740993"
        client.old.file.size = None
        client.data = b"x" * (B.MAX_FILE + 1)
        await reject(ValueError)
        client.data = b"\xff\xd8\xff\xd9"
        async with B.serve(client, root):
            reader, writer = await asyncio.open_unix_connection(str(root / "bridge.sock"))
            writer.write((json.dumps(request) + "\n").encode())
            await writer.drain()
            result = json.loads(await reader.readline())
            writer.close()
            await writer.wait_closed()
            assert result["ok"] and result["data"]["mime"] == "image/jpeg"
            assert (root / "bridge.sock").stat().st_mode & 0o077 == 0
        assert not (root / "bridge.sock").exists()


if __name__ == "__main__":
    if len(sys.argv) != 2 or not __debug__:
        raise SystemExit("Pass candidate bridge path and enable assertions")
    asyncio.run(run(load(Path(sys.argv[1]))))
    print("SYNTHETIC_SAVED_MESSAGES_AND_ATTACHMENT_PREFLIGHT=PASS")

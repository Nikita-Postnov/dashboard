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
        self.data = b"\xff\xd8\xff\xd9"
        self.old = NS(id=9, chat_id=11, message="test", date=None, out=False,
                      sender_id=11, reply_to_msg_id=None, media=object(),
                      photo=object(), file=NS(name=None, size=None,
                      mime_type="image/jpeg", ext=".jpg"))

    async def get_me(self):
        return NS(id=self.uid, bot=False)

    async def iter_dialogs(self, **kw):
        yield NS(id=11, input_entity=11, name="Synthetic", unread_count=1)

    async def get_messages(self, entity, **kw):
        return self.old if "ids" in kw else [self.old]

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

        data = await bridge.dispatch(request)
        assert data == {"name": "telegram-9.jpg", "mime": "image/jpeg",
                        "base64": base64.b64encode(client.data).decode()}
        history = await bridge.dispatch({**request, "op": "history"})
        assert history["messages"][0]["attachment"] == {
            "name": "telegram-9.jpg", "size": None, "mime": "image/jpeg"}
        client.old.file.name = r"..\..\sample.jpg"
        assert B.message(client.old)["attachment"]["name"] == "sample.jpg"
        client.old.file.mime_type = ""
        assert B.message(client.old)["attachment"]["mime"] == "image/jpeg"
        client.old.file.size = 999
        assert (await bridge.dispatch(request))["base64"] == data["base64"]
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
    print("SYNTHETIC_MEDIA_PREFLIGHT=PASS")

"""«Спроси свои заметки» в Mini App (/api/recall): прокси к боту на 127.0.0.1:9102.

Проверяем: гейт, uid берётся только из initData (не из тела), ключ HMAC уходит боту,
ошибки бота превращаются в понятный ответ. Бот подменён локальным aiohttp-сервером.
"""
import asyncio
import hashlib
import hmac
import json
import os
import socket
import sys
import threading

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O, X = 111, 333
_PROXIED = "proxychains" in os.environ.get("LD_PRELOAD", "")


def test_key_formula(monkeypatch):
    monkeypatch.setattr(D, "_bot_token", lambda: "123:abc")
    assert D._recall_key() == hmac.new(b"123:abc", b"recall-v1", hashlib.sha256).hexdigest()
    monkeypatch.setattr(D, "_bot_token", lambda: "")
    assert D._recall_key() == ""


@pytest.fixture
def cl(monkeypatch):
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (O, X))
    monkeypatch.setattr(D, "_bot_token", lambda: "123:abc")
    c = TestClient(D.app)

    def call(uid, body):
        h = {"X-Telegram-Init-Data": f"uid:{uid}"} if uid else {}
        r = c.post("/api/recall", json=body, headers=h)
        return r.status_code, r.json()
    return call


@pytest.fixture
def bot(monkeypatch):
    """Фальшивый бот: проверяет ключ и возвращает, кого и о чём спросили."""
    web = pytest.importorskip("aiohttp.web")   # в окружении dashboard aiohttp может не быть
    seen = []

    async def handler(request):
        if request.headers.get("X-Recall-Key") != hmac.new(b"123:abc", b"recall-v1", hashlib.sha256).hexdigest():
            return web.json_response({"ok": False}, status=403)
        data = await request.json()
        seen.append(data)
        return web.json_response({"ok": True, "answer": f"ответ для {data['uid']} [1]", "ai": True,
                                  "found": 1, "sources": [{"n": 1, "id": "note:1", "label": "📝 Заметка",
                                                           "title": "AdGuard", "date": "", "snippet": "…"}]})
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    loop = asyncio.new_event_loop()

    async def start():
        app = web.Application()
        app.router.add_post("/recall", handler)
        runner = web.AppRunner(app)
        await runner.setup()
        await web.TCPSite(runner, "127.0.0.1", port).start()
        return runner
    runner = loop.run_until_complete(start())
    t = threading.Thread(target=loop.run_forever, daemon=True)
    t.start()
    monkeypatch.setattr(D, "_RECALL_URL", f"http://127.0.0.1:{port}/recall")
    yield seen
    loop.call_soon_threadsafe(loop.stop)


def test_gate(cl):
    assert cl(None, {"q": "x"})[0] == 403


def test_empty_question(cl):
    assert cl(O, {"q": "   "})[1] == {"ok": False, "error": "Задай вопрос"}


@pytest.mark.skipif(_PROXIED, reason="под proxychains локальные соединения идут через прокси")
def test_proxy_uses_gate_uid_not_body(cl, bot):
    st, d = cl(O, {"q": "  что про   AdGuard? ", "uid": X})        # подмена uid в теле игнорируется
    assert st == 200 and d["ok"] and d["answer"] == f"ответ для {O} [1]"
    assert bot == [{"uid": O, "q": "что про AdGuard?"}]


@pytest.mark.skipif(_PROXIED, reason="под proxychains локальные соединения идут через прокси")
def test_wrong_key_reported(cl, bot, monkeypatch):
    monkeypatch.setattr(D, "_bot_token", lambda: "другой")
    assert cl(O, {"q": "x"})[1] == {"ok": False, "error": "бот ответил 403"}


def test_bot_down(cl, monkeypatch):
    monkeypatch.setattr(D, "_RECALL_URL", "http://127.0.0.1:9/recall")
    st, d = cl(O, {"q": "x"})
    assert d["ok"] is False and d["error"].startswith("бот недоступен")

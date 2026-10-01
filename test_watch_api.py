"""Слежение в Mini App (/api/watch): через настоящий HTTP-роутинг и гейт.

Сеть — локальный http-сервер (для него в ядре временно разрешены приватные адреса).
Отдельно проверяем, что по умолчанию dashboard НЕ откроет внутренний адрес (SSRF).
Под proxychains (LD_PRELOAD) сетевые тесты пропускаются — их гоняет deploy.
"""
import http.server
import os
import sys
import tempfile
import threading

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O, X = 111, 333
PAGE = ('<html><head><title>Товар</title><script type="application/ld+json">'
        '{"@type":"Offer","price":"4990","priceCurrency":"RUB"}</script></head><body><p>Есть</p></body></html>')
_PROXIED = "proxychains" in os.environ.get("LD_PRELOAD", "")
net = pytest.mark.skipif(_PROXIED, reason="под proxychains DNS подменяется; гоняется в deploy")


class _H(http.server.BaseHTTPRequestHandler):
    page = PAGE

    def log_message(self, *a):
        pass

    def do_GET(self):
        body = (_H.page if self.path == "/item" else "<p>about</p>").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body)


@pytest.fixture
def cl(monkeypatch):
    fd, db = tempfile.mkstemp(suffix=".db"); os.close(fd)
    monkeypatch.setattr(D, "DB_PATH", db)
    monkeypatch.setattr(D, "_watch_mod", None)
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (O, X))
    c = TestClient(D.app)

    def call(uid, method, path, body=None):
        h = {"X-Telegram-Init-Data": f"uid:{uid}"} if uid else {}
        r = c.request(method, path, json=body, headers=h)
        return r.status_code, r.json()
    yield call
    os.unlink(db)


@pytest.fixture
def srv():
    W = D._watch()
    W.ALLOW_PRIVATE = True
    _H.page = PAGE
    s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{s.server_address[1]}"
    s.shutdown()
    W.ALLOW_PRIVATE = False


def test_gate(cl):
    assert cl(None, "GET", "/api/watch")[0] == 403


def test_ssrf_blocked_by_default(cl):
    for url in ("http://127.0.0.1:9102/healthz", "http://169.254.169.254/", "http://100.64.1.1/", "file:///etc/passwd"):
        st, d = cl(O, "POST", "/api/watch", {"url": url})
        assert st == 200 and d["ok"] is False, (url, d)
    assert cl(O, "GET", "/api/watch")[1]["items"] == []


@net
def test_flow(cl, srv):
    st, d = cl(O, "POST", "/api/watch", {"url": srv + "/item", "cond": "ниже 4500", "interval": 60})
    assert d["ok"] and d["item"]["last_value"] == "4 990" and d["item"]["op"] == "<" and d["note"] == ""
    wid = d["id"]
    st, d = cl(O, "GET", "/api/watch")
    it = d["items"][0]
    assert it["interval_label"] == "1 ч" and it["threshold_label"] == "4 500" and it["history"] == [4990.0]
    assert [i["value"] for i in d["intervals"]] == [30, 60, 180, 360, 720, 1440]
    _H.page = PAGE.replace("4990", "4390")
    st, d = cl(O, "POST", f"/api/watch/{wid}/check")
    assert d["ok"] and d["changed"] and d["notified"]
    W = D._watch()
    ev = W.take_events()
    assert len(ev) == 1 and ev[0]["uid"] == O and "4 390" in ev[0]["text"] and "ниже 4 500 ✓" in ev[0]["text"]
    assert cl(O, "GET", "/api/watch")[1]["items"][0]["history"] == [4990.0, 4390.0]
    assert cl(O, "PATCH", f"/api/watch/{wid}", {"status": "paused", "interval": 1440, "cond": ""})[1]["ok"]
    it = cl(O, "GET", "/api/watch")[1]["items"][0]
    assert (it["status"], it["interval_min"], it["op"]) == ("paused", 1440, "")
    assert cl(O, "PATCH", f"/api/watch/{wid}", {"interval": 7})[1]["ok"] is False
    assert cl(O, "DELETE", f"/api/watch/{wid}")[1]["ok"]
    assert cl(O, "GET", "/api/watch")[1]["items"] == []


@net
def test_page_mode_and_isolation(cl, srv):
    st, d = cl(O, "POST", "/api/watch", {"url": srv + "/about"})
    assert d["ok"] and d["item"]["mode"] == "page" and "Цену не нашёл" in d["note"]
    wid = d["id"]
    assert cl(O, "POST", "/api/watch", {"url": srv + "/about", "cond": "ниже 5"})[1]["ok"] is False
    assert cl(X, "GET", "/api/watch")[1]["items"] == []
    assert cl(X, "POST", f"/api/watch/{wid}/check")[1]["ok"] is False
    assert cl(X, "PATCH", f"/api/watch/{wid}", {"status": "paused"})[1]["ok"] is False
    assert cl(X, "DELETE", f"/api/watch/{wid}")[1]["ok"] is False
    assert cl(O, "GET", "/api/watch")[1]["items"][0]["status"] == "active"

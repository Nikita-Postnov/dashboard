"""WATCHDEMO v1: тестовый товар /api/demo/shop для наглядной проверки «👁 Слежения».

Сторож проходит весь путь как с настоящим магазином: открытая страница → цена из JSON-LD → сторож
с условием «ниже 5000» → «🔁 Проверить сейчас» по кругу цен. Проверяем, что уведомления приходят
ровно там, где должны, и бот молчит, когда цена выше порога или подросла.
"""
import os
import sqlite3
import sys
import tempfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O = 111
URL = "https://45-15-252-19.sslip.io/api/demo/shop?item=t1"


@pytest.fixture
def env(monkeypatch):
    fd, db = tempfile.mkstemp(suffix=".db"); os.close(fd)
    monkeypatch.setattr(D, "DB_PATH", db)
    monkeypatch.setattr(D, "_watch_mod", None)
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u == O)
    monkeypatch.setattr(D, "_DEMO_STEP", {})
    c = TestClient(D.app)
    W = D._watch()
    opened = []

    def fake_fetch(url):                     # «сеть»: сторож открывает тот же dashboard, без initData
        path = url.split("sslip.io", 1)[1]
        r = c.get(path)
        assert r.status_code == 200, (path, r.status_code)
        opened.append(path)
        return url, r.text
    monkeypatch.setattr(W, "fetch", fake_fetch)

    def call(method, path, body=None):
        r = c.request(method, path, json=body, headers={"X-Telegram-Init-Data": f"uid:{O}"})
        return r.status_code, r.json()
    yield c, call, W, db, opened
    os.unlink(db)


def _events(db):
    con = sqlite3.connect(db)
    rows = [r[0] for r in con.execute("SELECT text FROM watch_events ORDER BY id")]
    con.close()
    return rows


def test_page_is_open_without_initdata_and_has_jsonld_price(env):
    c, *_ = env
    r = c.get("/api/demo/shop?item=a")
    assert r.status_code == 200 and "application/ld+json" in r.text and '"price": 5400' in r.text
    assert "5 400 ₽" in r.text and r.headers["cache-control"] == "no-store"
    assert '"price": 5200' in c.get("/api/demo/shop?item=a").text          # следующее открытие — следующая цена
    assert '"price": 5400' in c.get("/api/demo/shop?item=b").text          # у другого товара свой круг
    assert c.get("/api/demo/shop?item=<script>").status_code == 200
    assert "<script>alert" not in c.get("/api/demo/shop?item=<script>alert(1)</script>").text


def test_other_api_still_closed(env):
    c, *_ = env
    assert c.get("/api/watch").status_code == 403
    assert c.get("/api/demo/shopX").status_code in (403, 404)


def test_condition_below_5000_full_cycle(env):
    c, call, W, db, opened = env
    st, d = call("POST", "/api/watch", {"url": URL, "cond": "ниже 5000"})
    assert st == 200 and d["ok"], d
    wid, item = d["id"], d["item"]
    assert item["mode"] == "price" and item["last_num"] == 5400 and item["currency"] == "RUB"
    assert item["title"] == "Тестовый товар №t1"
    seen = []
    for _ in range(8):                                                      # 5200 4900 4700 4800 4500 5300 5400 5200
        st, r = call("POST", f"/api/watch/{wid}/check")
        assert st == 200
        seen.append(r)
    ev = _events(db)
    assert len(ev) == 3, ev                                                # 4900, 4700, 4500 — и только они
    assert ev[0].startswith("📉 Цена: Тестовый товар №t1\n4 900 RUB (было 5 200)\nУсловие: ниже 5 000 ✓")
    assert "4 700 RUB (было 4 900)" in ev[1] and "4 500 RUB (было 4 800)" in ev[2]
    assert len(opened) == 9


def test_without_condition_every_change_notifies(env):
    c, call, W, db, opened = env
    d = call("POST", "/api/watch", {"url": URL.replace("t1", "t2")})[1]
    for _ in range(3):
        call("POST", f"/api/watch/{d['id']}/check")
    ev = _events(db)
    assert len(ev) == 3 and all(e.startswith("📉 Цена: Тестовый товар №t2") for e in ev)
    assert "5 200 RUB (было 5 400)" in ev[0] and "4 700 RUB (было 4 900)" in ev[2]

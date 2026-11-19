"""End-to-end HTTP-to-SQLite Watch CRUD against the installed real watch_core.

The real core is copied into tmp_path, its DB_PATH redirected to a temporary
database and snapshot() stubbed to avoid all external HTTP/DNS. Real persistence,
ownership, status changes and deletion are exercised. No real monitor is created.
"""
from pathlib import Path
import shutil
import sqlite3

import pytest
from fastapi.testclient import TestClient

import dashboard as D


@pytest.fixture
def watch_on_temp_sqlite(tmp_path, monkeypatch):
    source = Path(D._WATCH_CORE_PATH)
    if not source.is_file():
        pytest.skip("Real watch_core.py is not installed")
    core_copy = tmp_path / "watch_core.py"
    shutil.copy2(source, core_copy)
    database = tmp_path / "watch_core.sqlite"
    owner = D._ADMIN_USER_ID

    monkeypatch.setattr(D, "DB_PATH", str(database))
    monkeypatch.setattr(D, "_WATCH_CORE_PATH", str(core_copy))
    monkeypatch.setattr(D, "_watch_mod", None)
    monkeypatch.setattr(D, "_verify_init_data",
                        lambda token: owner if token == "qa-owner" else
                        333 if token == "qa-guest" else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (owner, 333))
    monkeypatch.setattr(D.browser_watch, "init", lambda *args: None)
    monkeypatch.setattr(D.browser_watch, "status", lambda *args: {"ok": True})

    core = D._watch()
    # Only remote retrieval is replaced; all other real core CRUD methods remain.
    monkeypatch.setattr(core, "snapshot", lambda url, mode, selector: {
        "mode": "price",
        "title": "QA Test Price",
        "value": "100",
        "num": 100,
        "currency": "RUB",
        "hash": "sha256-fixture-value",
        "text": "",
    })
    with TestClient(D.app) as client:
        client.headers["X-Telegram-Init-Data"] = "qa-owner"
        yield client, core, database


def test_watch_real_sqlite_crud_and_owner_isolation(watch_on_temp_sqlite):
    client, core, database = watch_on_temp_sqlite
    url = "https://example.org/qa-monitor-test"

    # The API writes a real watcher, using core.create() and SQLite.
    created = client.post("/api/watch", json={
        "url": url, "interval": core.INTERVALS[0],
    })
    assert created.status_code == 200 and created.json()["ok"], created.text
    wid = created.json()["id"]

    # Reading back through the API reloads data from SQLite.
    owned = client.get("/api/watch")
    assert owned.status_code == 200 and owned.json()["ok"]
    assert len(owned.json()["items"]) == 1
    assert owned.json()["items"][0]["id"] == wid
    assert owned.json()["items"][0]["url"] == url
    with sqlite3.connect(database) as conn:
        assert conn.execute(
            "SELECT count(*) FROM watchers WHERE id=? AND uid=?",
            (wid, D._ADMIN_USER_ID)
        ).fetchone()[0] == 1

    # A different valid user may not read, edit or delete it.
    guest = {"X-Telegram-Init-Data": "qa-guest"}
    assert client.get("/api/watch", headers=guest).json()["items"] == []
    assert client.patch(
        f"/api/watch/{wid}", json={"status": "paused"}, headers=guest
    ).json()["ok"] is False
    assert client.delete(
        f"/api/watch/{wid}", headers=guest
    ).json()["ok"] is False

    paused = client.patch(f"/api/watch/{wid}", json={
        "status": "paused", "interval": core.INTERVALS[-1],
    })
    assert paused.status_code == 200 and paused.json()["ok"], paused.text
    saved = client.get("/api/watch").json()["items"][0]
    assert saved["status"] == "paused"
    assert saved["interval_min"] == core.INTERVALS[-1]

    assert client.delete(f"/api/watch/{wid}").json()["ok"]
    assert client.get("/api/watch").json()["items"] == []
    with sqlite3.connect(database) as conn:
        assert conn.execute("SELECT count(*) FROM watchers").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM watch_history").fetchone()[0] == 0


def test_watch_real_core_rejects_duplicate_and_invalid_interval(watch_on_temp_sqlite):
    client, core, _ = watch_on_temp_sqlite
    payload = {"url": "https://example.org/other-item", "interval": core.INTERVALS[0]}
    first = client.post("/api/watch", json=payload)
    assert first.json()["ok"], first.text
    duplicate = client.post("/api/watch", json=payload).json()
    assert duplicate["ok"] is False
    bad_interval = client.patch(f"/api/watch/{first.json()['id']}", json={
        "interval": 999999
    }).json()
    assert bad_interval["ok"] is False
    assert client.get("/api/watch").json()["items"][0]["interval_min"] == core.INTERVALS[0]

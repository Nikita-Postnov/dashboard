"""Read-only and fake-store contract tests for previously uncovered tabs.

This file deliberately does not contact third-party shops, launch deployments,
modify production files, or create real watch jobs.
"""
import json

import pytest
from fastapi.testclient import TestClient

import dashboard as D


@pytest.fixture
def client_with_fakes(tmp_path, monkeypatch):
    owner = D._ADMIN_USER_ID
    monkeypatch.setattr(D, "_verify_init_data",
                        lambda value: owner if value == "qa-owner" else
                        333 if value == "qa-guest" else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (owner, 333))

    help_path = tmp_path / "help.json"
    help_path.write_text(json.dumps([{"section": "QA test", "commands": []}]), encoding="utf-8")
    cache_path = tmp_path / "qa_cache.json"
    cache_path.write_text(json.dumps({"s:qa тема": "Тестовый кэш"}), encoding="utf-8")
    monkeypatch.setattr(D, "_HELP_PATH", str(help_path))
    monkeypatch.setattr(D, "_QA_CACHE_PATH", str(cache_path))
    monkeypatch.setattr(D, "_DEV_REPOS", [])
    monkeypatch.setattr(D, "_DEV_TESTS", {})
    monkeypatch.setattr(D, "_dev_deploys", lambda: [])
    async def fake_system():
        return {"qa_fixture": True}
    monkeypatch.setattr(D, "get_system", fake_system)
    with TestClient(D.app) as client:
        client.headers["X-Telegram-Init-Data"] = "qa-owner"
        yield client


class FakeWatch:
    """In-memory fake: tests route orchestration, NOT real watch_core persistence."""
    INTERVALS = (15, 60)
    DEFAULT_INTERVAL = 60
    FetchError = ValueError

    def __init__(self):
        self.items = {}
        self.next_id = 1

    @staticmethod
    def parse_condition(condition):
        if not condition.strip():
            return None, None
        raise ValueError("unexpected condition in fake")

    @staticmethod
    def snapshot(url, mode, selector):
        if not url.startswith("https://example.org/"):
            raise ValueError("bad url")
        return {"mode": "price", "title": "QA объект", "last_num": 100}

    def create(self, uid, url, snap, op, thr, interval, selector):
        wid = self.next_id
        self.next_id += 1
        self.items[wid] = {
            "id": wid, "owner": uid, "url": url, "title": snap["title"],
            "mode": snap["mode"], "selector": selector,
            "op": op, "threshold": thr, "interval_min": interval,
            "status": "active", "history": [], "last_value": "100",
            "last_num": 100,
        }
        return wid

    def get(self, uid, wid):
        item = self.items.get(wid)
        return dict(item) if item is not None and item["owner"] == uid else None

    def list_for(self, uid):
        return [dict(row) for row in self.items.values() if row["owner"] == uid]

    def update(self, uid, wid, **fields):
        if self.get(uid, wid) is None:
            raise ValueError("not found")
        self.items[wid].update(fields)

    def delete(self, uid, wid):
        if self.get(uid, wid) is None:
            return False
        del self.items[wid]
        return True

    @staticmethod
    def interval_label(interval):
        return str(interval) + " мин"

    @staticmethod
    def ago(ts):
        return ""

    @staticmethod
    def _fmt_num(number):
        return str(number)


def test_watch_route_create_read_edit_delete_without_network(client_with_fakes, monkeypatch):
    client = client_with_fakes
    fake = FakeWatch()
    monkeypatch.setattr(D, "_watch", lambda: fake)
    monkeypatch.setattr(D.browser_watch, "init", lambda *_: None)
    monkeypatch.setattr(D.browser_watch, "status", lambda *args: {"ok": True})

    response = client.post("/api/watch", json={
        "url": "https://example.org/qa", "interval": 15,
    })
    assert response.status_code == 200 and response.json()["ok"], response.text
    wid = response.json()["id"]
    owned = client.get("/api/watch").json()["items"]
    assert len(owned) == 1 and owned[0]["id"] == wid

    guest = {"X-Telegram-Init-Data": "qa-guest"}
    assert client.get("/api/watch", headers=guest).json()["items"] == []
    assert client.patch(f"/api/watch/{wid}", json={"status": "paused"}, headers=guest).json()["ok"] is False
    assert client.delete(f"/api/watch/{wid}", headers=guest).json()["ok"] is False

    edited = client.patch(f"/api/watch/{wid}", json={"status": "paused", "interval": 60})
    assert edited.json()["ok"], edited.text
    rows = client.get("/api/watch").json()["items"]
    assert rows[0]["status"] == "paused" and rows[0]["interval_min"] == 60
    assert client.delete(f"/api/watch/{wid}").json()["ok"]
    assert client.get("/api/watch").json()["items"] == []


def test_help_read_contract_from_temporary_file(client_with_fakes):
    response = client_with_fakes.get("/api/help")
    assert response.status_code == 200 and response.json()["pages"] == [
        {"section": "QA test", "commands": []}
    ]


def test_qa_cached_learning_does_not_call_external_model(client_with_fakes):
    client = client_with_fakes
    assert client.post("/api/qa_learn", json={"topic": ""}).json()["error"]
    response = client.post("/api/qa_learn", json={"topic": "QA Тема"})
    assert response.status_code == 200
    assert response.json()["cached"] is True
    assert response.json()["content"] == "Тестовый кэш"


def test_dev_read_status_does_not_launch_tests_or_deployments(client_with_fakes):
    client = client_with_fakes
    response = client.get("/api/dev/status")
    assert response.status_code == 200 and response.json()["ok"], response.text
    assert response.json()["repos"] == []
    assert response.json()["tests"] == []
    assert client.get("/api/dev/status", headers={"X-Telegram-Init-Data": "qa-guest"}).status_code == 403


def test_system_resources_read_contract_is_not_cached(client_with_fakes):
    client = client_with_fakes
    response = client.get("/api/system/resources")
    assert response.status_code == 200
    assert response.json()["system"] == {"qa_fixture": True}
    assert "no-store" in response.headers["cache-control"]
    assert client.get("/api/system/resources", headers={"X-Telegram-Init-Data": "qa-guest"}).status_code == 403

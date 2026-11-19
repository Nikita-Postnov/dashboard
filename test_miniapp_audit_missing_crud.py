"""Extra isolated lifecycle scenarios for MiniApp tabs absent from the initial matrix.

All persistence paths are patched to tmp_path. Requests are made against the
real FastAPI routes with synthetic signed-identity verification.
"""
from datetime import date
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import dashboard as D


@pytest.fixture
def isolated_app(tmp_path, monkeypatch):
    owner = D._ADMIN_USER_ID
    database = tmp_path / "records.sqlite3"
    places = tmp_path / "map_places.json"
    places.write_text("[]", encoding="utf-8")
    monkeypatch.setattr(D, "DB_PATH", str(database))
    monkeypatch.setattr(D, "_PLACES_PATH", str(places))
    monkeypatch.setattr(D, "_NOTES_PATH", str(tmp_path / "notes.json"))
    monkeypatch.setattr(D, "_subs_mod", None)
    monkeypatch.setattr(D, "_exp_today", lambda uid: date(2026, 11, 19))
    monkeypatch.setattr(D, "_verify_init_data",
                        lambda value: owner if value == "qa-owner"
                        else 333 if value == "qa-guest" else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (owner, 333))
    with TestClient(D.app) as client:
        client.headers["X-Telegram-Init-Data"] = "qa-owner"
        yield client, database, places
    assert database.exists() or places.exists()


def test_map_create_read_edit_delete_and_other_user_isolation(isolated_app):
    client, _, places = isolated_app
    assert client.post("/api/map/places", json={
        "name": "QA Место", "lat": 55.75, "lon": 37.61,
        "label": "Исходный адрес",
    }).json()["ok"]
    created = client.get("/api/map/places").json()["items"]
    assert len(created) == 1 and created[0]["name"] == "QA Место"
    assert created[0]["label"] == "Исходный адрес"

    changed = client.patch("/api/map/places/edit", json={
        "old_name": "QA Место", "new_name": "QA Место обновлено",
        "lat": 55.8, "lon": 37.65, "label": "Новый адрес",
    })
    assert changed.json()["ok"], changed.text
    edited = client.get("/api/map/places").json()["items"]
    assert len(edited) == 1 and edited[0]["name"] == "QA Место обновлено"
    assert edited[0]["lat"] == 55.8 and edited[0]["label"] == "Новый адрес"

    guest = {"X-Telegram-Init-Data": "qa-guest"}
    assert client.get("/api/map/places", headers=guest).json()["items"] == []
    assert client.delete("/api/map/places/QA%20Место%20обновлено").json()["ok"]
    assert client.get("/api/map/places").json()["items"] == []
    assert "QA Место обновлено" not in places.read_text(encoding="utf-8")


def test_meter_create_read_edit_reading_delete_and_scope(isolated_app):
    client, database, _ = isolated_app
    res = client.post("/api/meters", json={
        "kind": "other", "name": "QA Счётчик", "unit": "м³",
        "tariff": 12.5, "initial": "100",
    })
    assert res.status_code == 200 and res.json()["ok"], res.text
    mid = res.json()["id"]
    row = next(m for m in client.get("/api/meters").json()["meters"] if m["id"] == mid)
    assert row["name"] == "QA Счётчик"
    assert row["last"]["value"] == 100

    response = client.patch(f"/api/meters/{mid}", json={
        "kind": "other", "name": "QA Счётчик изменён",
        "unit": "м³", "tariff": "13.25",
    })
    assert response.json()["ok"], response.text

    entered = client.post("/api/meters/readings", json={
        "day": "2026-11-19", "items": [{"meter_id": mid, "value": "120"}],
    })
    assert entered.json()["ok"], entered.text
    current = client.get("/api/meters").json()["meters"]
    assert len(current) == 1 and current[0]["name"] == "QA Счётчик изменён"
    assert current[0]["last"]["value"] == 120

    guest = {"X-Telegram-Init-Data": "qa-guest"}
    assert client.get("/api/meters", headers=guest).json()["meters"] == []
    denied = client.delete(f"/api/meters/{mid}", headers=guest)
    assert denied.json()["ok"] is False
    assert client.delete(f"/api/meters/{mid}").json()["ok"]
    assert client.get("/api/meters").json()["meters"] == []


def test_subscription_create_read_edit_delete_and_isolation(isolated_app):
    client, _, _ = isolated_app
    if not Path(D._SUBS_CORE_PATH).is_file():
        pytest.skip("Subscription core is not installed in this environment")
    body = {"name": "QA Подписка", "amount": 199, "currency": "RUB",
            "period": "month", "anchor_day": 19, "remind_before": 3}
    made = client.post("/api/subs", json=body)
    assert made.json()["ok"], made.text
    sid = made.json()["id"]
    owned = client.get("/api/subs").json()
    assert owned["ok"]
    assert any(item["id"] == sid for item in owned["items"])

    guest = {"X-Telegram-Init-Data": "qa-guest"}
    assert client.get("/api/subs", headers=guest).json()["items"] == []
    updated = client.patch(f"/api/subs/{sid}", json={"name": "QA Подписка изменена", "amount": 249})
    assert updated.json()["ok"], updated.text
    after = client.get("/api/subs").json()["items"]
    assert next(item for item in after if item["id"] == sid)["name"] == "QA Подписка изменена"
    assert client.delete(f"/api/subs/{sid}", headers=guest).json()["ok"] is False
    assert client.delete(f"/api/subs/{sid}").json()["ok"]
    assert all(item["id"] != sid for item in client.get("/api/subs").json()["items"])


def test_all_three_sections_require_valid_authorization(isolated_app):
    client, _, _ = isolated_app
    for path in ("/api/map/places", "/api/meters", "/api/subs"):
        response = client.get(path, headers={"X-Telegram-Init-Data": "invalid"})
        assert response.status_code == 403, path

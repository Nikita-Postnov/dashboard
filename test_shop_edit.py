import json
import pathlib
import shutil
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import dashboard as D


@pytest.fixture
def shop_client(monkeypatch, tmp_path):
    storage = tmp_path / "shop.json"
    items = [
        {"id": 1, "text": "Хлеб", "done": False, "user_id": D._ADMIN_USER_ID,
         "created_at": "2026-10-01 12:00", "attachments": [{"id": "example"}]},
        {"id": 2, "text": "Чужая покупка", "done": False, "user_id": 333,
         "created_at": "2026-10-01 12:01"},
    ]
    storage.write_text(json.dumps(items, ensure_ascii=False), encoding="utf-8")
    monkeypatch.setattr(D, "_SHOP_PATH", str(storage))
    monkeypatch.setattr(D, "_verify_init_data", lambda value: int(value[4:]) if value.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (D._ADMIN_USER_ID, 333))
    client = TestClient(D.app)
    client.headers["X-Telegram-Init-Data"] = f"uid:{D._ADMIN_USER_ID}"
    yield client, storage
    client.close()


@pytest.mark.parametrize("done", [False, True])
def test_edit_preserves_status_and_metadata(shop_client, done):
    client, storage = shop_client
    items = json.loads(storage.read_text(encoding="utf-8"))
    items[0]["done"] = done
    if done:
        items[0]["done_at"] = "2026-10-02 09:00"
    storage.write_text(json.dumps(items, ensure_ascii=False), encoding="utf-8")
    expected = [dict(item) for item in items]
    expected[0]["text"] = "Хлеб цельнозерновой"
    response = client.patch("/api/shop/1", json={"text": "  Хлеб цельнозерновой  "})
    assert response.status_code == 200
    assert response.json() == {"ok": True, "text": "Хлеб цельнозерновой", "done": done}
    assert json.loads(storage.read_text(encoding="utf-8")) == expected


@pytest.mark.parametrize("text", ["", " \n ", None, 123, [], {}])
def test_edit_rejects_empty_or_invalid_text_without_toggling(shop_client, text):
    client, storage = shop_client
    original = storage.read_bytes()
    response = client.patch("/api/shop/1", json={"text": text})
    assert response.status_code == 200 and response.json()["ok"] is False
    assert storage.read_bytes() == original


@pytest.mark.parametrize("payload", [{}, {"done": True}, {"attachments": []}])
def test_body_without_text_does_not_toggle(shop_client, payload):
    client, storage = shop_client
    original = storage.read_bytes()
    response = client.patch("/api/shop/1", json=payload)
    assert response.status_code == 200 and response.json()["ok"] is False
    assert storage.read_bytes() == original


def test_edit_cannot_change_owner_id_status_or_creation_date(shop_client):
    client, storage = shop_client
    items = json.loads(storage.read_text(encoding="utf-8"))
    items[0]["text"] = "Молоко"
    response = client.patch("/api/shop/1", json={
        "text": "Молоко", "id": 999, "user_id": 333, "done": True,
        "created_at": "2030-01-01", "attachments": [],
    })
    assert response.status_code == 200 and response.json()["ok"]
    assert json.loads(storage.read_text(encoding="utf-8")) == items


def test_edit_denies_other_users_purchase(shop_client):
    client, storage = shop_client
    original = storage.read_bytes()
    response = client.patch("/api/shop/2", json={"text": "Подмена"})
    assert response.status_code == 200 and response.json()["ok"] is False
    assert storage.read_bytes() == original
    response = client.patch("/api/shop/1", json={"text": "Подмена"},
                            headers={"X-Telegram-Init-Data": "uid:333"})
    assert response.status_code == 200 and response.json()["ok"] is False
    assert storage.read_bytes() == original


def test_guest_can_edit_own_purchase(shop_client):
    client, storage = shop_client
    response = client.patch("/api/shop/2", json={"text": "Своя покупка"},
                            headers={"X-Telegram-Init-Data": "uid:333"})
    assert response.status_code == 200 and response.json()["ok"]
    items = json.loads(storage.read_text(encoding="utf-8"))
    assert items[0]["text"] == "Хлеб"
    assert items[1]["text"] == "Своя покупка" and items[1]["user_id"] == 333


def test_edit_missing_purchase_does_not_create_one(shop_client):
    client, storage = shop_client
    original = storage.read_bytes()
    response = client.patch("/api/shop/999", json={"text": "Не создавать"})
    assert response.status_code == 200 and response.json()["ok"] is False
    assert storage.read_bytes() == original


def test_toggle_without_body_remains_compatible(shop_client):
    client, storage = shop_client
    response = client.patch("/api/shop/1")
    assert response.status_code == 200 and response.json()["done"] is True
    bought = json.loads(storage.read_text(encoding="utf-8"))[0]
    assert bought["text"] == "Хлеб" and "done_at" in bought
    response = client.patch("/api/shop/1")
    assert response.status_code == 200 and response.json()["done"] is False
    assert "done_at" not in json.loads(storage.read_text(encoding="utf-8"))[0]


@pytest.mark.parametrize("payload", [[], "invalid", 42])
def test_invalid_body_shape_does_not_toggle(shop_client, payload):
    client, storage = shop_client
    original = storage.read_bytes()
    response = client.patch("/api/shop/1", json=payload)
    assert response.status_code == 422
    assert storage.read_bytes() == original


def test_shop_editor_and_password_interactions():
    node = shutil.which("node")
    if node is None:
        pytest.skip("Node.js is required for MiniApp interaction tests")
    test_path = pathlib.Path(__file__).with_name("test_shop_password.cjs")
    result = subprocess.run(
        [node, "--test", str(test_path)], capture_output=True,
        text=True, encoding="utf-8", timeout=30, check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr

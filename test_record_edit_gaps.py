"""#НП: Проверки изменения старых записей без доступа к данным production."""
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import dashboard as D


@pytest.fixture
def editor(monkeypatch, tmp_path):
    owner = D._ADMIN_USER_ID
    guest = 333444
    paths = {
        "_TIME_PATH": tmp_path / "time_entries.json",
        "_PLACES_PATH": tmp_path / "map_places.json",
        "_ORDERS_PATH": tmp_path / "orders.json",
        "_USERS_JSON_PATH": tmp_path / "users.json",
    }
    for name, path in paths.items():
        monkeypatch.setattr(D, name, str(path))
    paths["_TIME_PATH"].write_text(json.dumps({
        "items": [{"id": 7, "label": "Работа", "start": 100, "end": 200,
                   "sec": 100, "metadata": "сохранить"}], "active": None
    }), encoding="utf-8")
    paths["_PLACES_PATH"].write_text(json.dumps([
        {"name": "Дом", "lat": 55.7, "lon": 37.5,
         "label": "Основной адрес", "extra": "сохранить"},
        {"name": "Офис", "lat": 56.0, "lon": 38.0, "label": ""},
    ], ensure_ascii=False), encoding="utf-8")
    paths["_ORDERS_PATH"].write_text(json.dumps({
        str(owner): {"Иван": [{"t": "Первый", "d": True, "extra": 1},
                              {"t": "Второй", "d": False}]},
        str(guest): {"Иван": [{"t": "Чужая позиция", "d": False}]}
    }, ensure_ascii=False), encoding="utf-8")
    paths["_USERS_JSON_PATH"].write_text(json.dumps({
        str(owner): {"name": "Владелец", "role": "owner", "added_by": owner},
        str(guest): {"name": "Гость", "role": "admin", "added_by": owner,
                     "custom": "сохранить"}
    }, ensure_ascii=False), encoding="utf-8")
    monkeypatch.setattr(D, "_verify_init_data",
                        lambda token: int(token[4:]) if token.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (owner, guest))
    with TestClient(D.app) as client:
        client.headers["X-Telegram-Init-Data"] = f"uid:{owner}"
        yield client, paths, owner, guest


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def place_expected():
    return {"name": "Дом", "lat": 55.7, "lon": 37.5, "label": "Основной адрес"}


def test_time_update_keeps_identity_other_fields_and_total(editor):
    client, paths, *_ = editor
    response = client.patch("/api/time/7", json={
        "label": "Обновлённая работа", "sec": 80,
        "expected_label": "Работа", "expected_sec": 100
    })
    assert response.status_code == 200 and response.json()["ok"]
    data = read(paths["_TIME_PATH"])
    assert data["items"] == [{
        "id": 7, "label": "Обновлённая работа", "start": 120,
        "end": 200, "sec": 80, "metadata": "сохранить"
    }]
    assert data["active"] is None


def test_time_rejects_stale_invalid_missing_and_foreign(editor):
    client, paths, _, guest = editor
    before = paths["_TIME_PATH"].read_bytes()
    assert client.patch("/api/time/7", json={
        "label": "Не записать", "sec": 80, "expected_label": "Не тот",
        "expected_sec": 100
    }).status_code == 409
    for value in (-1, 1.2, True, 31622401):
        assert client.patch("/api/time/7", json={
            "sec": value, "expected_label": "Работа", "expected_sec": 100
        }).status_code == 422
    assert client.patch("/api/time/999", json={
        "sec": 100, "expected_label": "Работа", "expected_sec": 100
    }).status_code == 404
    assert client.patch("/api/time/7", json={"sec": 1}).status_code == 422
    client.headers["X-Telegram-Init-Data"] = f"uid:{guest}"
    assert client.patch("/api/time/7", json={
        "sec": 80, "expected_label": "Работа", "expected_sec": 100
    }).status_code == 404
    assert paths["_TIME_PATH"].read_bytes() == before


def test_saved_place_can_be_renamed_without_loss_of_coordinates(editor):
    client, paths, *_ = editor
    result = client.patch("/api/map/places/%D0%94%D0%BE%D0%BC", json={
        "name": "Квартира", "expected": place_expected()
    })
    assert result.status_code == 200 and result.json()["ok"]
    data = read(paths["_PLACES_PATH"])
    assert data[0] == {
        "name": "Квартира", "lat": 55.7, "lon": 37.5,
        "label": "Основной адрес", "extra": "сохранить"
    }
    assert data[1]["name"] == "Офис"


def test_saved_place_rejects_duplicate_and_stale_edit(editor):
    client, paths, *_ = editor
    before = paths["_PLACES_PATH"].read_bytes()
    for item, status in [
        ({"name": "офис", "expected": place_expected()}, 409),
        ({"name": "Дом", "expected": dict(place_expected(), lat=10)}, 409),
        ({"name": "Дом", "lat": 91, "expected": place_expected()}, 422),
        ({"name": "Дом", "lon": "NaN", "expected": place_expected()}, 422),
        ({"name": "Дом", "expected": {}}, 422),
    ]:
        assert client.patch("/api/map/places/Дом", json=item).status_code == status
    assert paths["_PLACES_PATH"].read_bytes() == before


def test_saved_places_isolated_by_user(editor):
    client, paths, _, guest = editor
    before = paths["_PLACES_PATH"].read_bytes()
    client.headers["X-Telegram-Init-Data"] = f"uid:{guest}"
    response = client.patch("/api/map/places/Дом", json={
        "name": "Чужое", "expected": place_expected()
    })
    assert response.status_code == 404
    assert paths["_PLACES_PATH"].read_bytes() == before


def test_order_item_edit_preserves_status_and_other_users(editor):
    client, paths, owner, guest = editor
    response = client.post("/api/orders/edit", json={
        "name": "Иван", "idx": 0, "text": "Новое название",
        "expected_text": "Первый"
    })
    assert response.status_code == 200 and response.json()["ok"]
    data = read(paths["_ORDERS_PATH"])
    assert data[str(owner)]["Иван"][0] == {"t": "Новое название", "d": True, "extra": 1}
    assert data[str(owner)]["Иван"][1]["t"] == "Второй"
    assert data[str(guest)]["Иван"][0]["t"] == "Чужая позиция"


def test_order_edit_rejects_conflict_foreign_and_invalid(editor):
    client, paths, owner, guest = editor
    before = paths["_ORDERS_PATH"].read_bytes()
    for body, status in [
        ({"name": "Иван", "idx": 0, "text": "Новая", "expected_text": "Не тот"}, 409),
        ({"name": "Иван", "idx": -1, "text": "Новая", "expected_text": "Первый"}, 422),
        ({"name": "Иван", "idx": True, "text": "Новая", "expected_text": "Первый"}, 422),
        ({"name": "Иван", "idx": 0, "text": "  ", "expected_text": "Первый"}, 422),
        ({"name": "Иван", "idx": 9, "text": "Новая", "expected_text": "Первый"}, 404),
        ({"name": "Иван", "idx": 0, "text": "Новая"}, 422),
    ]:
        assert client.post("/api/orders/edit", json=body).status_code == status
    client.headers["X-Telegram-Init-Data"] = f"uid:{guest}"
    assert client.post("/api/orders/edit", json={
        "name": "Иван", "idx": 1, "text": "Запретить", "expected_text": "Второй"
    }).status_code == 404
    assert paths["_ORDERS_PATH"].read_bytes() == before


def test_routes_not_available_without_auth(editor):
    client, paths, *_ = editor
    client.headers.pop("X-Telegram-Init-Data")
    assert client.patch("/api/time/7", json={}).status_code == 403
    assert client.patch("/api/map/places/Дом", json={}).status_code == 403
    assert client.post("/api/orders/edit", json={}).status_code == 403


def test_miniapp_loads_editor_and_module_route(editor):
    client, _, *_ = editor
    html = Path(D.__file__).with_name("miniapp.html").read_text(encoding="utf-8")
    assert '<script src="/miniapp/record-edit.js" defer></script>' in html
    response = client.get("/miniapp/record-edit.js")
    assert response.status_code == 200
    assert "enhanceTime" in response.text and "enhancePlaces" in response.text


def test_user_rename_keeps_identity_role_and_other_metadata(editor):
    client, paths, owner, guest = editor
    result = client.patch(f"/api/users/{guest}", json={
        "name": "Новый администратор", "expected_name": "Гость"
    })
    assert result.status_code == 200 and result.json()["ok"]
    users = read(paths["_USERS_JSON_PATH"])
    assert users[str(guest)] == {
        "name": "Новый администратор", "role": "admin", "added_by": owner,
        "custom": "сохранить"
    }
    assert users[str(owner)]["name"] == "Владелец"


def test_user_rename_denies_stale_edits_and_foreign_access(editor):
    client, paths, owner, guest = editor
    before = paths["_USERS_JSON_PATH"].read_bytes()
    for value, code in [
        ({"name": "", "expected_name": "Гость"}, 422),
        ({"name": "Новое", "expected_name": "Устарело"}, 409),
        ({"name": "Новое"}, 422),
    ]:
        assert client.patch(f"/api/users/{guest}", json=value).status_code == code
    assert client.patch("/api/users/987654321", json={
        "name": "Новое", "expected_name": ""
    }).status_code == 404
    client.headers["X-Telegram-Init-Data"] = f"uid:{guest}"
    assert client.patch(f"/api/users/{owner}", json={
        "name": "Изменить владельца", "expected_name": "Владелец"
    }).status_code == 403
    assert paths["_USERS_JSON_PATH"].read_bytes() == before

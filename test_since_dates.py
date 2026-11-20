"""Separate elapsed-date tracking must not change countdown events."""
import pytest
from fastapi.testclient import TestClient
import dashboard as D

OWNER, GUEST = D._ADMIN_USER_ID, 333


@pytest.fixture
def call(monkeypatch, tmp_path):
    monkeypatch.setattr(D, "_SD_PATH", str(tmp_path / "since_dates.json"))
    monkeypatch.setattr(D, "_CD_PATH", str(tmp_path / "countdowns.json"))
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (OWNER, GUEST))
    client = TestClient(D.app)

    def request(uid, method, path, body=None):
        resp = client.request(method, path, json=body,
                              headers={"X-Telegram-Init-Data": f"uid:{uid}"})
        assert resp.status_code == 200
        return resp.json()

    return request


def test_elapsed_dates_crud_and_user_isolation(call):
    a = call(OWNER, "POST", "/api/since-dates",
             {"title": "  Начало   проекта ", "date": "2022-01-31"})
    assert a["ok"] and a["items"] == [{"id": 1, "title": "Начало проекта", "date": "2022-01-31"}]
    b = call(GUEST, "POST", "/api/since-dates", {"title": "Другая дата", "date": "2023-05-10"})
    assert b["ok"] and b["items"][0]["id"] == 1
    assert not call(GUEST, "DELETE", "/api/since-dates/2")["ok"]
    assert call(OWNER, "GET", "/api/since-dates")["items"][0]["title"] == "Начало проекта"
    c = call(OWNER, "POST", "/api/since-dates",
             {"id": 1, "title": "Новая дата", "date": "2021-04-05"})
    assert c["ok"] and c["items"][0]["date"] == "2021-04-05"
    assert call(OWNER, "DELETE", "/api/since-dates/1")["items"] == []
    assert call(GUEST, "GET", "/api/since-dates")["items"][0]["title"] == "Другая дата"


def test_elapsed_dates_validate_input(call):
    for entry in [
        {"title": "", "date": "2020-01-01"},
        {"title": "Ошибка", "date": "2020-02-30"},
        {"title": "Ошибка", "date": "2050-01-01"},
        {"title": "Ошибка", "date": ""},
    ]:
        assert call(OWNER, "POST", "/api/since-dates", entry)["ok"] is False


def test_countdown_persistence_not_shared(call):
    assert call(OWNER, "POST", "/api/countdowns",
                {"title": "Отпуск", "date": "2026-12-01"})["ok"]
    assert call(OWNER, "POST", "/api/since-dates",
                {"title": "Прошлая дата", "date": "2020-01-01"})["ok"]
    assert [x["title"] for x in call(OWNER, "GET", "/api/countdowns")["items"]] == ["Отпуск"]
    assert [x["title"] for x in call(OWNER, "GET", "/api/since-dates")["items"]] == ["Прошлая дата"]

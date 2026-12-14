import json
import pytest
import android_app_api as A
import dashboard as D
from test_android_app_api import client, signed
from test_android_user_pilot import pilot, enroll_full
from test_auth_signatures import keys


def envelope(rows):
    return {"format": "npcore.birthdays", "version": 1, "birthdays": rows}


@pytest.fixture
def records(pilot, monkeypatch, tmp_path):
    path = tmp_path / "birthdays.json"
    monkeypatch.setattr(D, "_BDAY_PATH", str(path))
    data = [
        {"user_id": D._ADMIN_USER_ID, "chat_id": 100, "thread_id": 10, "name": "Владелец", "day": 3, "month": 2, "birth_year": None},
        {"user_id": 12345, "chat_id": 12345, "thread_id": 9, "name": "Алёна Иванова", "day": 7, "month": 5, "birth_year": 1995, "gifts": ["Книга"]},
        {"user_id": 67890, "chat_id": 67890, "thread_id": None, "name": "Борис", "day": 8, "month": 6, "birth_year": None},
        {"user_id": 12345, "chat_id": 12345, "thread_id": 9, "name": "Семён", "day": 29, "month": 2, "birth_year": 2000},
    ]
    path.write_text(json.dumps(data, ensure_ascii=False))
    return path, data


def test_birthdays_export_import_all_accounts_and_retry(pilot, records):
    path, original = records
    one, bearer_one, cookie_one = enroll_full(pilot, 12345)
    _, _, cookie_two = enroll_full(pilot, 67890)
    _, _, cookie_owner = enroll_full(pilot, D._ADMIN_USER_ID)
    ep = "/api/birthdays/export"
    ip = "/api/birthdays/import"
    write = {**cookie_two, "Origin": A.FULL_ORIGIN, "Sec-Fetch-Site": "same-origin"}
    for auth, expected in ((signed(), {"Владелец"}), (signed(12345), {"Алёна Иванова", "Семён"}),
                           (cookie_one, {"Алёна Иванова", "Семён"}), (cookie_two, {"Борис"}),
                           (cookie_owner, {"Владелец"})):
        result = pilot.get(ep, headers=auth)
        assert result.status_code == 200, result.text
        assert result.headers["cache-control"] == "no-store"
        assert "attachment" in result.headers["content-disposition"]
        payload = result.json()
        assert set(payload) == {"format", "version", "birthdays"}
        assert payload["format"] == "npcore.birthdays" and payload["version"] == 1
        assert {b["name"] for b in payload["birthdays"]} == expected
        assert all(set(b) == {"name", "day", "month", "birth_year", "gifts"} for b in payload["birthdays"])
    exported = pilot.get(ep, headers=cookie_one).json()
    assert any(b["gifts"] == ["Книга"] and b["birth_year"] == 1995 for b in exported["birthdays"])
    before = path.read_bytes()
    assert pilot.post(ip, headers=signed(12345), json=exported).json() == {"ok": True, "added": 0, "skipped": 2, "total": 2}
    assert path.read_bytes() == before
    result = pilot.post(ip, headers=write, json=exported)
    assert result.status_code == 200, result.text
    assert result.json() == {"ok": True, "added": 2, "skipped": 0, "total": 2}
    saved = json.loads(path.read_text())
    assert saved[:len(original)] == original
    assert all(b["user_id"] == 67890 and b["chat_id"] == 67890 and b["thread_id"] is None for b in saved[len(original):])
    assert {b["name"] for b in saved[len(original):]} == {"Алёна Иванова", "Семён"}
    before = path.read_bytes()
    assert pilot.post(ip, headers=write, json=exported).json()["skipped"] == 2
    assert path.read_bytes() == before
    assert pilot.post(ip, headers=signed(12345), json=envelope([
        {"name": " АЛЕНА   ИВАНОВА ", "day": 7, "month": 5, "birth_year": 1996, "gifts": ["Другое"]},
        {"name": "Новая", "day": 5, "month": 1},
        {"name": "новая", "day": 5, "month": 1}
    ])).json() == {"ok": True, "added": 1, "skipped": 2, "total": 3}
    assert json.loads(path.read_text())[:len(original)] == original
    assert pilot.get(ep, headers=bearer_one).status_code == 403
    assert pilot.get(ep).status_code == 403
    assert pilot.post(ip, json=exported).status_code == 403
    assert pilot.post("/api/android/revoke", headers=signed(12345), json={"device_id": one["device_id"]}).json()["ok"]
    assert pilot.get(ep, headers=cookie_one).status_code in (401, 403)


@pytest.mark.parametrize("bad", [
    {"name": "X", "day": 31, "month": 2},
    {"name": "X", "day": True, "month": 1},
    {"name": "X", "day": 1.5, "month": 1},
    {"name": "X", "day": 1, "month": 1, "birth_year": "1990"},
    {"name": "X", "day": 1, "month": 1, "gifts": [{"text": "not a string"}]},
    {"name": "X", "day": 1, "month": 1, "user_id": 67890},
    {"name": "X", "day": 1, "month": 1, "chat_id": 67890},
    {"name": " ", "day": 1, "month": 1},
    {"name": 42, "day": 1, "month": 1},
])
def test_bad_row_aborts_entire_import(pilot, records, bad):
    path, _ = records
    before = path.read_bytes()
    result = pilot.post("/api/birthdays/import", headers=signed(12345),
                        json=envelope([{"name": "Valid", "day": 1, "month": 1}, bad]))
    assert result.status_code == 422, result.text
    assert "№2" in result.json()["detail"]
    assert path.read_bytes() == before


def test_transfer_limits_and_corrupt_storage(pilot, records, monkeypatch):
    path, _ = records
    ip = "/api/birthdays/import"
    ep = "/api/birthdays/export"
    before = path.read_bytes()
    for payload in ([], {"format": "npcore.birthdays", "version": 2, "birthdays": []},
                    {"format": "npcore.birthdays", "version": True, "birthdays": []}):
        assert pilot.post(ip, headers=signed(12345), json=payload).status_code == 422
    assert pilot.post(ip, headers=signed(12345), content=b'{"oops":').status_code == 422
    assert path.read_bytes() == before
    with monkeypatch.context() as m:
        m.setattr(D, "_BDAY_TRANSFER_LIMIT", 32)
        assert pilot.post(ip, headers=signed(12345), json=envelope([])).status_code == 413
        assert pilot.get(ep, headers=signed(12345)).status_code == 413
    assert path.read_bytes() == before
    path.write_bytes(b'{"broken":')
    assert pilot.get(ep, headers=signed(12345)).status_code == 503
    assert pilot.post(ip, headers=signed(12345), json=envelope([{"name":"New","day":1,"month":1}])).status_code == 503
    assert path.read_bytes() == b'{"broken":'


def test_export_legacy_date_strings_and_missing_year_without_writes(pilot, records):
    path, original = records
    original[1].update(day="07", month="05", birth_year="")
    original[3].update(birth_year=0)
    path.write_text(json.dumps(original, ensure_ascii=False))
    before = path.read_bytes()
    response = pilot.get("/api/birthdays/export", headers=signed(12345))
    assert response.status_code == 200, response.text
    rows = {r["name"]:r for r in response.json()["birthdays"]}
    assert rows["Алёна Иванова"]["day"] == 7
    assert rows["Алёна Иванова"]["month"] == 5
    assert rows["Алёна Иванова"]["birth_year"] is None
    assert rows["Семён"]["birth_year"] is None
    assert path.read_bytes() == before

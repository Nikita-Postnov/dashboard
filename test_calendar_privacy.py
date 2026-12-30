"""Изоляция личного календаря с настоящими подписанными входами Telegram."""
import json
import sqlite3
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

import dashboard as D
from test_auth_signatures import keys, telegram  # noqa: F401


OWNER, OTHER = D._ADMIN_USER_ID, 333444
WHEN = "2026-11-20T12:00"


def signed(uid):
    return {"X-Telegram-Init-Data": telegram(user=json.dumps({"id": uid}))}


@pytest.fixture
def private_calendar(monkeypatch, tmp_path):
    users = tmp_path / "users.json"
    users.write_text(json.dumps({str(OWNER): {"role": "owner"}, str(OTHER): {"role": "user"}}))
    monkeypatch.setattr(D, "_USERS_JSON_PATH", str(users))
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (OWNER, OTHER))

    db = tmp_path / "reminders.db"
    conn = sqlite3.connect(db)
    conn.executescript("""CREATE TABLE reminders (
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, text TEXT NOT NULL,
      next_run_utc_ts INTEGER NOT NULL, enabled INTEGER NOT NULL,
      kind TEXT NOT NULL, source TEXT NOT NULL);
    """)
    due = int(datetime(2026, 11, 20, 12, tzinfo=D.MSK).timestamp())
    conn.execute("INSERT INTO reminders VALUES (1,?,?,?,?,?,?)",
                 (OWNER, "Секретное напоминание владельца", due, D.ENABLED_ACTIVE, "once", "tg"))
    conn.execute("INSERT INTO reminders VALUES (2,?,?,?,?,?,?)",
                 (OTHER, "Личное напоминание другого пользователя", due, D.ENABLED_ACTIVE, "once", "tg"))
    conn.commit()
    conn.close()
    todos = tmp_path / "todos.json"
    todos.write_text(json.dumps({
        str(OWNER): {"default": [{"id": 1, "text": "Задача владельца", "done": False, "deadline_at": due}]},
        str(OTHER): {"default": [{"id": 2, "text": "Задача пользователя", "done": False, "deadline_at": due}]},
    }))
    bdays = tmp_path / "birthdays.json"
    bdays.write_text(json.dumps([
        {"user_id": OWNER, "name": "ДР владельца", "day": 20, "month": 11},
        {"user_id": OTHER, "name": "ДР пользователя", "day": 20, "month": 11},
    ]))
    monkeypatch.setattr(D, "DB_PATH", str(db))
    monkeypatch.setattr(D, "_TODOS_PATH", str(todos))
    monkeypatch.setattr(D, "_BDAY_PATH", str(bdays))
    with TestClient(D.app) as client:
        yield client, db


def calendar(client, uid):
    response = client.get("/api/calendar/2026/11", headers=signed(uid))
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()["days"]["20"]


def test_signed_accounts_cannot_see_each_others_reminders_tasks_or_birthdays(private_calendar):
    client, _ = private_calendar
    first = calendar(client, OWNER)
    second = calendar(client, OTHER)
    a = json.dumps(first, ensure_ascii=False)
    b = json.dumps(second, ensure_ascii=False)
    assert "Секретное напоминание владельца" in a
    assert "Задача владельца" in a and "ДР владельца" in a
    assert "Личное напоминание другого пользователя" not in a
    assert "Задача пользователя" not in a and "ДР пользователя" not in a
    assert "Личное напоминание другого пользователя" in b
    assert "Задача пользователя" in b and "ДР пользователя" in b
    assert "Секретное напоминание владельца" not in b
    assert "Задача владельца" not in b and "ДР владельца" not in b


def test_paused_reminders_are_not_calendar_events_until_scheduler_resumes(private_calendar):
    client, db = private_calendar

    def timestamp(day, hour=12):
        return int(datetime(2026, 11, day, hour, tzinfo=D.MSK).timestamp())

    def reminders_by_day():
        response = client.get("/api/calendar/2026/11", headers=signed(OWNER))
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        return {
            day: [(r["id"], r["kind"], r["time"]) for r in rows if r["type"] == "reminder"]
            for day, rows in response.json()["days"].items()
            if any(r["type"] == "reminder" for r in rows)
        }

    with sqlite3.connect(db) as conn:
        conn.execute("ALTER TABLE reminders ADD COLUMN pause_until_utc_ts INTEGER")
        conn.executemany("INSERT INTO reminders VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
            (3, OWNER, "Активное повторяющееся", timestamp(21), D.ENABLED_ACTIVE, "weekly", "tg", None),
            (4, OWNER, "Бессрочная пауза", timestamp(20), D.ENABLED_PAUSED, "weekdays", "tg", None),
            (5, OWNER, "Временная пауза", timestamp(22), D.ENABLED_PAUSED, "weekdays", "tg", timestamp(24)),
            (6, OWNER, "Пауза до запланированной даты", timestamp(26), D.ENABLED_PAUSED, "once", "tg", timestamp(24)),
            (7, OWNER, "Удалённое", timestamp(20), D.ENABLED_DISABLED, "once", "tg", None),
        ])
        before = conn.execute("SELECT * FROM reminders ORDER BY id").fetchall()

    # Even a stored time after expiry is not a confirmed active schedule.
    # An indefinite pause must not produce a badge or day event.
    assert reminders_by_day() == {"20": [(1, "once", "12:00")], "21": [(3, "weekly", "12:00")]}
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT * FROM reminders ORDER BY id").fetchall() == before
        # The bot scheduler activates expired pauses and recomputes the actual
        # next run. Calendar reads that persisted value, not the stale date.
        conn.execute("UPDATE reminders SET enabled=?, next_run_utc_ts=?, pause_until_utc_ts=NULL WHERE id=5",
                     (D.ENABLED_ACTIVE, timestamp(25, 9)))
        conn.execute("UPDATE reminders SET enabled=?, pause_until_utc_ts=NULL WHERE id=6", (D.ENABLED_ACTIVE,))

    assert reminders_by_day() == {
        "20": [(1, "once", "12:00")], "21": [(3, "weekly", "12:00")],
        "25": [(5, "weekdays", "09:00")], "26": [(6, "once", "12:00")],
    }


def test_calendar_events_are_private_and_owner_is_taken_from_signature(private_calendar):
    client, db = private_calendar
    response = client.post("/api/calendar/events", headers=signed(OTHER), json={
        "text": "Событие пользователя", "datetime": WHEN, "uid": OWNER, "user_id": OWNER,
    })
    assert response.status_code == 200 and response.json()["ok"]
    record_id = response.json()["event"]["id"]
    with sqlite3.connect(db) as conn:
        owner = conn.execute(
            "SELECT user_id FROM np_personal_calendar_events WHERE id=?", (record_id,)
        ).fetchone()[0]
    assert owner == OTHER
    assert "Событие пользователя" not in json.dumps(calendar(client, OWNER), ensure_ascii=False)
    assert "Событие пользователя" in json.dumps(calendar(client, OTHER), ensure_ascii=False)


def test_other_user_cannot_edit_or_delete_event_even_by_exact_id(private_calendar):
    client, _ = private_calendar
    record = client.post("/api/calendar/events", headers=signed(OWNER), json={
        "text": "Частная встреча", "datetime": WHEN,
    }).json()["event"]
    event_id = record["id"]
    update = client.patch(f"/api/calendar/events/{event_id}", headers=signed(OTHER), json={
        "text": "Похищенная встреча", "datetime": WHEN, "user_id": OWNER,
    })
    delete = client.delete(f"/api/calendar/events/{event_id}", headers=signed(OTHER))
    assert update.status_code == 404 and delete.status_code == 404
    assert "Похищенная встреча" not in json.dumps(calendar(client, OWNER), ensure_ascii=False)
    assert "Частная встреча" in json.dumps(calendar(client, OWNER), ensure_ascii=False)


def test_owner_can_edit_and_delete_own_event(private_calendar):
    client, _ = private_calendar
    record = client.post("/api/calendar/events", headers=signed(OWNER), json={
        "text": "Встреча", "datetime": WHEN,
    }).json()["event"]
    event_id = record["id"]
    update = client.patch(f"/api/calendar/events/{event_id}", headers=signed(OWNER), json={
        "text": "Изменённая встреча", "datetime": "2026-11-21T13:45",
    })
    assert update.status_code == 200 and update.json()["ok"]
    assert "Изменённая встреча" in json.dumps(client.get("/api/calendar/2026/11", headers=signed(OWNER)).json(), ensure_ascii=False)
    delete = client.delete(f"/api/calendar/events/{event_id}", headers=signed(OWNER))
    assert delete.status_code == 200 and delete.json()["ok"]
    assert "Изменённая встреча" not in json.dumps(client.get("/api/calendar/2026/11", headers=signed(OWNER)).json(), ensure_ascii=False)


@pytest.mark.parametrize("bad", [
    {"text": "", "datetime": WHEN},
    {"text": "Мероприятие", "datetime": "2026-02-30T12:00"},
    {"text": "Мероприятие", "datetime": "2026-11-20T25:30"},
    {"text": "Мероприятие", "datetime": "2026-11-20"},
    {"text": "Мероприятие", "datetime": WHEN, "user_id": 0, "irrelevant": "ignored"},
])
def test_event_validation_and_spoofed_fields(private_calendar, bad):
    client, _ = private_calendar
    response = client.post("/api/calendar/events", headers=signed(OTHER), json=bad)
    if bad.get("text") == "Мероприятие" and bad.get("datetime") == WHEN:
        assert response.status_code == 200 and response.json()["ok"]
    else:
        assert response.status_code == 400 and not response.json()["ok"]


def test_unauthenticated_requests_and_tampered_signature_are_rejected(private_calendar):
    client, _ = private_calendar
    url = "/api/calendar/2026/11"
    valid = signed(OTHER)["X-Telegram-Init-Data"]
    tampered = valid.replace(str(OTHER), str(OWNER))
    for headers in [{}, {"X-Telegram-Init-Data": tampered}]:
        assert client.get(url, headers=headers).status_code == 403
        assert client.post("/api/calendar/events", headers=headers, json={
            "text": "Неавторизованное событие", "datetime": WHEN
        }).status_code == 403


@pytest.mark.parametrize("path", ["/api/calendar/2026/0", "/api/calendar/2026/13", "/api/calendar/1800/11"])
def test_invalid_calendar_month_is_rejected(private_calendar, path):
    client, _ = private_calendar
    assert client.get(path, headers=signed(OTHER)).status_code == 422

def test_unified_calendar_uses_structured_plan_and_keeps_independent_entries(private_calendar):
    from pathlib import Path
    client, db = private_calendar
    path = Path(D._TODOS_PATH)
    data = json.loads(path.read_text())
    due = int(datetime(2026, 11, 20, 17, 15, tzinfo=D.MSK).timestamp())
    different = int(datetime(2026, 11, 22, 8, 30, tzinfo=D.MSK).timestamp())
    data[str(OWNER)]["default"] += [
        {"id": 10, "text": "Совмещённый план", "plan_day": "2026-11-20", "plan_time": "09:30", "deadline_at": due},
        {"id": 11, "text": "План без времени", "plan_day": "2026-11-20", "deadline_at": different},
        {"id": 12, "text": "Выполненный план", "plan_day": "2026-11-20", "plan_time": "15:00", "done": True, "deadline_at": due},
        {"id": 13, "text": "2026-11-20 — недатированный текст"},
        {"id": 14, "text": "Неверная дата", "plan_day": "2026-11-31", "deadline_at": due},
        {"id": 15, "text": "Неверное время", "plan_day": "2026-11-20", "plan_time": "24:00"},
        {"id": 16, "text": "Другой месяц", "plan_day": "2026-12-01", "deadline_at": due},
    ]
    data[str(OTHER)]["default"].append({"id": 10, "text": "Личный план другого", "plan_day": "2026-11-20"})
    path.write_text(json.dumps(data))
    with sqlite3.connect(db) as conn:
        conn.execute("INSERT INTO reminders VALUES (3,?,?,?,?,?,?)",
                     (OWNER, "Совмещённый план", due, D.ENABLED_ACTIVE, "once", "tg"))
        rows_before = conn.execute("SELECT COUNT(*) FROM reminders").fetchone()[0]
    before = path.read_bytes()
    response = client.get("/api/calendar/2026/11", headers=signed(OWNER))
    assert response.status_code == 200 and response.json()["plans_included"] is True
    days = response.json()["days"]
    day20 = days["20"]
    assert [r["type"] for r in day20 if r.get("id") == 10] == ["plan"]
    merged = next(r for r in day20 if r.get("id") == 10)
    assert merged["plan_day"] == "2026-11-20" and merged["time"] == "09:30"
    assert merged["deadline_time"] == "17:15" and not merged["done"]
    assert any(r["type"] == "reminder" and r["text"] == merged["text"] for r in day20)
    untimed = next(r for r in day20 if r.get("id") == 11)
    assert untimed["type"] == "plan" and untimed["time"] is None and "deadline_time" not in untimed
    assert any(r.get("id") == 11 and r["type"] == "todo" and r["time"] == "08:30" for r in days["22"])
    completed = next(r for r in day20 if r.get("id") == 12)
    assert completed["type"] == "plan" and completed["done"] and "deadline_time" not in completed
    assert not any(r.get("id") == 13 for r in day20)
    assert next(r for r in day20 if r.get("id") == 14)["type"] == "todo"
    invalid_clock = next(r for r in day20 if r.get("id") == 15)
    assert invalid_clock["time"] is None and invalid_clock["plan_time_unknown"]
    assert next(r for r in day20 if r.get("id") == 16)["type"] == "todo"
    december = client.get("/api/calendar/2026/12", headers=signed(OWNER)).json()["days"]["1"]
    assert december[0]["id"] == 16 and december[0]["type"] == "plan"
    assert "Личный план другого" not in json.dumps(days, ensure_ascii=False)
    other = calendar(client, OTHER)
    assert any(r["type"] == "plan" and r.get("text") == "Личный план другого" for r in other)
    assert "Совмещённый план" not in json.dumps(other, ensure_ascii=False)
    assert path.read_bytes() == before
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT COUNT(*) FROM reminders").fetchone()[0] == rows_before


def test_unified_calendar_full_android_user_sees_only_own_plans(private_calendar):
    import android_app_api as A
    from pathlib import Path
    client, _ = private_calendar
    path = Path(D._TODOS_PATH)
    data = json.loads(path.read_text())
    data[str(OWNER)]["default"].append({"id": 10, "text": "План владельца Android", "plan_day": "2026-11-20"})
    data[str(OTHER)]["default"].append({"id": 10, "text": "Личный план Android", "plan_day": "2026-11-20"})
    path.write_text(json.dumps(data))
    issued = client.post("/api/android/full/code", headers=signed(OTHER), json={"confirm_full_access": True})
    assert issued.status_code == 200, issued.text
    paired = client.post("/api/android/full/user-pair", json={"code": issued.json()["code"], "name": "Synthetic calendar"})
    assert paired.status_code == 200, paired.text
    cookie = {"Cookie": A.FULL_COOKIE + "=" + paired.json()["token"]}
    response = client.get("/api/calendar/2026/11", headers=cookie)
    assert response.status_code == 200 and response.json()["plans_included"] is True
    visible = response.json()["days"]["20"]
    assert any(r["type"] == "plan" and r["text"] == "Личный план Android" for r in visible)
    assert "План владельца Android" not in json.dumps(visible, ensure_ascii=False)

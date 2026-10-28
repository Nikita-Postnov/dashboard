"""Task follow-ups must bind to live NPCore rows, never hallucinated positions."""
import datetime as dt
from zoneinfo import ZoneInfo
from unittest.mock import patch
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import desk_companion
import desk_link


NOW = dt.datetime(2026, 10, 28, 13, 0, tzinfo=ZoneInfo("Europe/Moscow"))


def tasks():
    base = int(NOW.timestamp())
    return [
        {"id": 11, "text": "Сдать отчёт", "done": False, "deadline_at": base - 1000, "list": "Работа"},
        {"id": 12, "text": "Исправить тесты", "done": False, "deadline_at": base + 9000, "list": "Работа"},
        {"id": 13, "text": "Написать письмо", "done": True, "deadline_at": base - 3000, "list": "Работа"},
        {"id": 14, "text": "Купить кабель", "done": False, "deadline_at": None, "list": "Дом"},
    ]


def app_for(rows):
    app = FastAPI()
    async def ai(uid, messages):
        return {"content": "Нужно уточнить"}
    desk_companion.install(
        app, lambda: None, lambda uid: uid == 17,
        lambda uid: rows, lambda uid, tid: {"ok": True},
        lambda uid, text: {"ok": True}, ai,
    )
    return TestClient(app)


def auth(store, token, allowed):
    if token != "good":
        raise HTTPException(401, "Unauthorized")
    return 17


def chat(client, text, focus=None, token="good"):
    return client.post("/api/desk/chat",
                       json={"text": text, "history": [], "focus": focus},
                       headers={"Authorization": "Bearer " + token})


def test_overdue_and_ordinal_reference_are_exact_and_use_fresh_state():
    rows = tasks()
    client = app_for(rows)
    with patch.object(desk_link, "token_uid", side_effect=auth):
        listing = chat(client, "Покажи мои задачи")
        assert listing.status_code == 200
        assert listing.json()["focus"]["ids"] == [11, 12, 14]
        assert "1. Сдать отчёт [задача №11" in listing.json()["content"]
        overdue = chat(client, "покажи только просроченные", listing.json()["focus"]).json()
        assert overdue["focus"]["ids"] == [11]
        assert "Исправить тесты" not in overdue["content"]
        detail = chat(client, "расскажи подробнее про вторую задачу",
                      listing.json()["focus"]).json()
        assert detail["focus"]["selected"] == 12
        assert "Исправить тесты" in detail["content"]
        rows[:] = [r for r in rows if r["id"] != 12]
        missing = chat(client, "расскажи подробнее про вторую задачу",
                       listing.json()["focus"]).json()
        assert "Не могу определить" in missing["content"]
        assert "focus" not in missing


def test_remind_this_tomorrow_requires_unique_task_and_explicit_time():
    rows = tasks()
    with patch.object(desk_link, "token_uid", side_effect=auth):
        client = app_for(rows)
        listing = chat(client, "покажи задачи").json()
        ambiguous = chat(client, "напомни об этом завтра", listing["focus"]).json()
        assert "Не могу однозначно" in ambiguous["content"]
        detail = chat(client, "расскажи подробнее про вторую задачу",
                      listing["focus"]).json()
        prompt = chat(client, "напомни об этом завтра", detail["focus"]).json()
        assert "На какое время" in prompt["content"]
        assert "reminder_proposal" not in prompt
        assert prompt["focus"]["pending_day"] is not None
        follow = chat(client, "в 9 утра", prompt["focus"]).json()
        proposal = follow["reminder_proposal"]
        assert proposal["task_id"] == 12
        assert proposal["text"] == "Исправить тесты"
        date = dt.datetime.fromtimestamp(proposal["at_ts"], ZoneInfo("Europe/Moscow"))
        assert date.strftime("%H:%M") == "09:00"
        assert date.date() == dt.datetime.now(ZoneInfo("Europe/Moscow")).date() + dt.timedelta(days=1)


def test_explicit_time_still_requires_separate_client_confirmation():
    rows = tasks()
    client = app_for(rows)
    with patch.object(desk_link, "token_uid", side_effect=auth):
        focus = {"kind": "tasks", "ids": [11, 12], "selected": 11}
        proposed = chat(client, "напомни об этом завтра в 19:30", focus).json()
        assert proposed["reminder_proposal"]["task_id"] == 11
        assert "Подтверди создание" in proposed["content"]
        assert "reminder_proposal" not in chat(client, "напомни об этом завтра", None).json()


def test_spoken_wake_prefix_does_not_break_task_followup():
    client = app_for(tasks())
    with patch.object(desk_link, "token_uid", side_effect=auth):
        listing = chat(client, "Николас, покажи мои задачи").json()
        detail = chat(client, "Николас, расскажи подробнее про вторую задачу",
                      listing["focus"]).json()
        assert detail["focus"]["selected"] == 12
        reminder = chat(client, "Николас, напомни об этом завтра в 9 утра",
                        detail["focus"]).json()
        assert reminder["reminder_proposal"]["task_id"] == 12


def test_stale_modified_and_foreign_focus_is_rejected():
    rows = tasks()
    for focus in (
        {"kind": "tasks", "ids": [11, 999], "selected": 999},
        {"kind": "tasks", "ids": [11, 11], "selected": 11},
        {"kind": "tasks", "ids": [11], "selected": True},
        {"kind": "tasks", "ids": ["11"], "selected": "11"},
        {"kind": "tasks", "ids": [11], "selected": 11, "pending_day": "2077-10-29"},
    ):
        with patch.object(desk_link, "token_uid", side_effect=auth):
            client = app_for(rows)
            result = chat(client, "напомни об этом завтра в 9", focus).json()
            assert result.get("reminder_proposal") is None, (focus, result)


def test_closed_task_cannot_be_reminded_from_focus_and_no_write_from_chat():
    rows = tasks()
    writes = []
    app = FastAPI()
    desk_companion.install(
        app, lambda: None, lambda uid: uid == 17,
        lambda uid: rows, lambda uid, tid: writes.append(("done", tid)),
        lambda uid, text: writes.append(("create", text)),
        lambda uid, messages: {"content": "Привет"},
    )
    client = TestClient(app)
    with patch.object(desk_link, "token_uid", side_effect=auth):
        result = chat(client, "напомни об этом завтра в 9",
                      {"kind": "tasks", "ids": [13], "selected": 13}).json()
        assert "завершена" in result["content"]
        assert not writes


def test_missing_auth_blocks_context_read():
    client = app_for(tasks())
    with patch.object(desk_link, "token_uid", side_effect=auth):
        assert chat(client, "Покажи только просроченные задачи", token="bad").status_code == 401


def test_out_of_range_ordinal_and_unrelated_question_are_not_mistaken():
    rows = tasks()
    client = app_for(rows)
    with patch.object(desk_link, "token_uid", side_effect=auth):
        f = chat(client, "мои задачи").json()["focus"]
        missing = chat(client, "расскажи подробнее про десятую задачу", f).json()
        assert "Не могу определить" in missing["content"]
        unrelated = chat(client, "Как погода сегодня?", f).json()
        assert "reminder_proposal" not in unrelated
        assert "focus" not in unrelated

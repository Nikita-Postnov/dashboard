import json
from contextvars import ContextVar
from datetime import datetime

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

import npcore_assistant as S


def rules(**changes):
    return {"overdue": True, "priority": True, "reminders_due": True, **changes}


def sources(now):
    return {"tasks": [
        {"text": "PRIVATE overdue", "done": False, "deadline_at": now - 60, "priority": "high", "attachments": ["never send"]},
        {"text": "PRIVATE future", "done": False, "deadline_at": now + 86400},
        {"text": "PRIVATE completed", "done": True, "deadline_at": now - 60}],
        "reminders": [{"text": "PRIVATE due", "status": "active", "next_run_utc_ts": now},
                      {"text": "PRIVATE paused", "status": "paused", "next_run_utc_ts": now},
                      {"text": "PRIVATE tomorrow", "status": "active", "next_run_utc_ts": now + 86400}],
        "notes": [{"text": "PRIVATE note", "attachments": ["never send"], "_history": ["never send"]}]}


def test_local_summary_and_rules_without_external_text():
    now = int(datetime(2026, 12, 12, 12, tzinfo=S.MSK).timestamp())
    result = S.local_context(["tasks", "reminders"], rules(), False, sources(now), now)
    data = json.loads(result["context"])
    assert data["counts"] == {"tasks": {"open": 2, "overdue": 1, "high_priority": 1},
                               "reminders": {"active": 2, "due_before_end_of_day": 1}}
    assert data["selected_examples"] == {}
    assert "PRIVATE" not in result["context"]
    assert {row["rule"] for row in result["suggestions"]} == set(S.RULES)
    assert "PRIVATE completed" not in json.dumps(result)
    assert "PRIVATE paused" not in json.dumps(result)
    assert "PRIVATE note" not in json.dumps(result)


def test_rules_disabled_and_context_caps():
    now = int(datetime(2026, 12, 12, 23, 59, tzinfo=S.MSK).timestamp())
    rows = sources(now)
    rows["tasks"] *= 40
    rows["notes"] = [{"text": "x"*4000, "private": "never send"}] * 100
    result = S.local_context(["tasks", "notes"], rules(overdue=False, priority=False), True, rows, now)
    assert result["suggestions"] == []
    assert len(result["context"]) <= S.MAX_CONTEXT
    value = json.loads(result["context"])
    assert set(value["counts"]) == {"tasks", "notes"}
    assert "never send" not in result["context"]
    assert "PRIVATE completed" not in result["context"]
    assert "reminders" not in value["selected_examples"]
    assert all(len(x["text"]) <= 240 for x in value["selected_examples"]["notes"])


@pytest.mark.parametrize("body", [
    {}, {"sections": ["vault"], "rules": rules(), "include_text": True},
    {"sections": ["tasks", "tasks"], "rules": rules(), "include_text": False},
    {"sections": ["tasks"], "rules": rules(priority=1), "include_text": False},
    {"sections": ["tasks"], "rules": rules(), "include_text": 1},
])
def test_bad_context_rejected(body):
    with pytest.raises(ValueError):
        S.validate_context(body)


def test_owner_scope_and_external_consent(monkeypatch):
    context = ContextVar("test_uid", default=None)
    calls, read = [], []
    async def require(request, ns):
        if request.headers.get("x-test") != "owner":
            raise HTTPException(403)
        return 42
    async def records(request):
        assert request.state.uid == context.get() == 42
        read.append("tasks")
        return [{"text": "server-only-secret", "done": False}]
    async def forbidden(request):
        raise AssertionError("unselected source accessed")
    async def gpt(body):
        calls.append(body)
        return {"content": "<img src=x onerror=alert(1)>", "model": "synthetic"}
    monkeypatch.setattr(S.access, "require_owner", require)
    app = FastAPI()
    S.register(app, {"_REQ_UID": context, "api_todos": records, "api_notes": forbidden,
                     "api_reminders_list": forbidden, "api_gpt": gpt})
    client = TestClient(app)
    prefix = "/api/android/assistant/"
    headers = {"x-test": "owner"}
    query = {"sections": ["tasks"], "rules": rules(), "include_text": False}
    approved = {"question": "question", "context": "reviewed sample", "confirm_external": True}
    assert client.post(prefix+"context", json=query).status_code == 403
    assert client.post(prefix+"ask", json=approved).status_code == 403
    assert client.get(prefix+"ui.js").status_code == 403
    assert client.get(prefix+"ui.js", headers=headers).status_code == 200
    assert not calls and not read
    response = client.post(prefix+"context", headers=headers, json=query)
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert "server-only-secret" not in response.json()["context"]
    assert read == ["tasks"] and not calls
    assert client.post(prefix+"ask", headers=headers, json={**approved,"confirm_external": False}).status_code == 422
    assert client.post(prefix+"ask", headers=headers, json={**approved,"context": "x"*5201}).status_code == 422
    assert not calls
    result = client.post(prefix+"ask", headers=headers, json=approved)
    assert result.status_code == 200 and result.json()["model"] == "synthetic"
    assert result.headers["cache-control"] == "no-store"
    assert len(calls) == 1 and read == ["tasks"]
    payload = calls[0]["messages"][0]["content"]
    assert "reviewed sample" in payload and "server-only-secret" not in payload
    assert "назови конкретные дела" in payload
    assert "Не выдавай простой пересказ счётчиков за план" in payload
    assert "не придумывай" in payload


def test_recheck_revocation_before_reply(monkeypatch):
    checks = []
    async def auth(request, ns):
        checks.append(True)
        if len(checks) > 2:
            raise HTTPException(401)
        return 42
    async def gpt(body):
        return {"content": "private", "model": "synthetic"}
    monkeypatch.setattr(S.access, "require_owner", auth)
    app = FastAPI()
    S.register(app, {"api_gpt": gpt})
    result = TestClient(app).post("/api/android/assistant/ask", json={
        "question": "q", "context": "", "confirm_external": True})
    assert result.status_code == 401 and "private" not in result.text

def test_selected_text_includes_actual_tasks_and_upcoming_active_reminders():
    now = int(datetime(2026, 12, 12, 12, tzinfo=S.MSK).timestamp())
    result = S.local_context(["tasks", "reminders"], rules(), True, sources(now), now)
    data = json.loads(result["context"])
    assert [row["text"] for row in data["selected_examples"]["tasks"]] == ["PRIVATE overdue", "PRIVATE future"]
    assert [row["text"] for row in data["selected_examples"]["reminders"]] == ["PRIVATE due", "PRIVATE tomorrow"]
    assert data["counts"]["reminders"]["due_before_end_of_day"] == 1
    assert "PRIVATE paused" not in result["context"]
    assert "PRIVATE note" not in result["context"]
    assert "never send" not in result["context"]

@pytest.mark.parametrize("question,mode", [
    ("Какие у меня ближайшие напоминания?", "upcoming"),
    ("Ближайшие напоминания", "upcoming"),
    ("Покажи напоминания на завтра", "завтра"),
    ("Какие напоминания на сегодня?", "сегодня"),
    ("Напоминания на неделю", "week"),
    ("Что мне сделать сегодня?", None),
    ("Придумай напоминания", None),
])
def test_exact_reminder_intent(question, mode):
    assert S.reminder_intent(question) == mode


def test_reminder_lookup_uses_fresh_owner_data_not_gpt(monkeypatch):
    now = int(datetime(2026, 12, 12, 23, 55, tzinfo=S.MSK).timestamp())
    expected = int(datetime(2026, 12, 13, 0, 5, tzinfo=S.MSK).timestamp())
    context = ContextVar("exact_uid", default=None)
    read = []
    async def require(request, ns):
        if request.headers.get("x-test") != "owner":
            raise HTTPException(403)
        return 42
    async def reminders(request):
        assert request.state.uid == context.get() == 42
        read.append(True)
        return {"items": [
            {"text":"Synthetic call", "status":"active", "next_run_utc_ts":expected},
            {"text":"Synthetic paused", "status":"paused", "next_run_utc_ts":expected},
            {"text":"Synthetic completed", "status":"active", "next_run_utc_ts":expected, "precompleted_due_ts":expected},
            {"text":"Synthetic next day", "status":"active", "next_run_utc_ts":expected+86400},
        ]}
    async def forbidden(*args, **kwargs):
        raise AssertionError("External AI must not run")
    monkeypatch.setattr(S.access, "require_owner", require)
    monkeypatch.setattr(S.time, "time", lambda: now)
    app = FastAPI()
    S.register(app, {"_REQ_UID":context, "api_reminders_list":reminders, "api_gpt":forbidden})
    client = TestClient(app)
    url = "/api/android/assistant/reminder-lookup"
    headers = {"x-test":"owner"}
    assert client.post(url, json={"question":"Ближайшие напоминания"}).status_code == 403
    assert client.post(url, headers=headers, json={"question":"Привет"}).json() == {"handled":False}
    assert not read
    data = client.post(url, headers=headers, json={"question":"Напоминания на завтра"}).json()
    assert data["handled"] is True
    assert "13.12.2026 в 00:05 — Synthetic call" in data["text"]
    assert "14.12.2026" not in data["text"]
    assert "Synthetic paused" not in data["text"]
    assert "Synthetic completed" not in data["text"]
    assert len(read) == 1
    assert context.get() is None

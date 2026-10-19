"""НП: Проверка голосовых формулировок быстрого добавления."""

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from quick_relative_dates import parse_date
from test_quick_tabs import cl, _ai, O


NOW = datetime(
    2026, 10, 19, 21, 0,
    tzinfo=ZoneInfo("Europe/Moscow"),
)


@pytest.mark.parametrize(
    "command,expected",
    [
        ("Запиши через 2 недели встречу", "2026-11-02"),
        ("Запишу через 2 недели встречу", "2026-11-02"),
        ("Записать через 2 недели встречу", "2026-11-02"),
        ("Запишите через 2 недели встречу", "2026-11-02"),
        ("Запиши мне через 2 недели встречу", "2026-11-02"),
        ("Добавь через 2 недели встречу", "2026-11-02"),
        ("Добавьте мне через 2 недели встречу", "2026-11-02"),
        ("Создай через 2 недели встречу", "2026-11-02"),
        ("Создайте через 2 недели встречу", "2026-11-02"),
        ("Запиши в послеследующий вторник встречу", "2026-11-03"),
        ("Добавь через 3 среды встречу", "2026-11-04"),
        ("Напомню через 2 недели встречу", "2026-11-02"),
    ],
)
def test_command_date(command, expected):
    result = parse_date(command, NOW)
    assert result is not None
    assert result.isoformat() == expected


def test_note_without_date_is_not_converted(cl, monkeypatch):
    seen = _ai(monkeypatch, {
        "items": [{
            "type": "note",
            "text": "Идея для проекта",
            "when": None,
        }]
    })

    status, result = cl(
        O, "POST", "/api/quick_parse",
        {"text": "Запиши идею для проекта"},
    )

    assert status == 200
    assert result["items"][0]["type"] == "note"
    assert result["items"][0]["text"] == "Идея для проекта"
    assert result["items"][0]["when"] is None
    assert "сами по себе" in seen["prompt"]


def test_reminder_date_corrected(cl, monkeypatch):
    _ai(monkeypatch, {
        "items": [{
            "type": "reminder",
            "text": "Встреча",
            "when": "2026-10-25 15:00",
        }]
    })

    status, result = cl(
        O, "POST", "/api/quick_parse",
        {"text": "Запиши встречу через 2 недели в 15:00"},
    )

    assert status == 200
    assert result["items"][0]["type"] == "reminder"
    assert result["items"][0]["text"] == "Встреча"


def test_task_remains_task(cl, monkeypatch):
    _ai(monkeypatch, {
        "items": [{
            "type": "todo",
            "text": "Починить кран",
            "when": None,
        }]
    })

    status, result = cl(
        O, "POST", "/api/quick_parse",
        {"text": "Добавь задачу починить кран"},
    )

    assert status == 200
    assert result["items"][0]["type"] == "todo"
    assert result["items"][0]["when"] is None


@pytest.mark.parametrize(
    "command,expected",
    [
        ("Запиши встречу через 2 недели в 15:00", "2026-11-02"),
        ("Запишу встречу в следующий вторник", "2026-10-27"),
        ("Добавь встречу в послеследующий вторник", "2026-11-03"),
        ("Создай встречу через 3 среды", "2026-11-04"),
    ],
)
def test_date_after_event(command, expected):
    result = parse_date(command, NOW)
    assert result is not None
    assert result.isoformat() == expected


def test_two_dates_are_not_guessed():
    assert parse_date(
        "Запиши встречу через 2 недели или через 3 недели",
        NOW,
    ) is None


def test_embedded_event_date_is_not_mistaken_for_reminder():
    assert parse_date(
        "Напомни завтра что встреча через 2 недели",
        NOW,
    ) is None


def test_api_corrects_date_after_event(cl, monkeypatch):
    from datetime import timedelta

    now = datetime.now(ZoneInfo("Europe/Moscow"))
    expected = (now + timedelta(weeks=2)).strftime("%Y-%m-%dT15:00")

    _ai(monkeypatch, {
        "items": [{
            "type": "reminder",
            "text": "Встреча",
            "when": "2099-01-01 15:00",
        }]
    })

    status, result = cl(
        O, "POST", "/api/quick_parse",
        {"text": "Запиши встречу через 2 недели в 15:00"},
    )

    assert status == 200
    assert result["items"][0]["type"] == "reminder"
    assert result["items"][0]["text"] == "Встреча"
    assert result["items"][0]["when"] == expected

from datetime import datetime
from zoneinfo import ZoneInfo

import dashboard as D

TZ = ZoneInfo("Europe/Moscow")


def test_next_saturday_from_monday():
    now = datetime(2026, 10, 19, 20, 0, tzinfo=TZ)
    wrong = datetime(2026, 10, 24, 20, 0, tzinfo=TZ)
    items = [{
        "type": "reminder",
        "text": "Пройти тест",
        "when": "2026-10-24T20:00",
        "at_ts": int(wrong.timestamp())
    }]
    result = D._quick_next_saturday(
        "напомни в следующую субботу в 8 вечера пройти тест",
        items, now
    )
    expected = datetime(2026, 10, 31, 20, 0, tzinfo=TZ)
    assert result[0]["text"] == "Пройти тест"
    assert result[0]["when"] == "2026-10-31T20:00"
    assert result[0]["at_ts"] == int(expected.timestamp())


def test_next_saturday_from_sunday():
    now = datetime(2026, 10, 25, 12, 0, tzinfo=TZ)
    wrong = datetime(2026, 10, 31, 20, 0, tzinfo=TZ)
    items = [{
        "type": "reminder", "text": "Пройти тест",
        "when": "2026-10-31T20:00",
        "at_ts": int(wrong.timestamp())
    }]
    result = D._quick_next_saturday(
        "напомни в следующую субботу в 8 вечера пройти тест",
        items, now
    )
    assert result[0]["when"] == "2026-10-31T20:00"


def test_this_saturday_remains_unchanged():
    now = datetime(2026, 10, 19, 12, 0, tzinfo=TZ)
    items = [{
        "type": "reminder", "text": "Пройти тест",
        "when": "2026-10-24T20:00", "at_ts": 123
    }]
    result = D._quick_next_saturday(
        "напомни в эту субботу в 8 вечера пройти тест",
        items, now
    )
    assert result[0]["when"] == "2026-10-24T20:00"
    assert result[0]["at_ts"] == 123


def test_missing_time_not_invented():
    now = datetime(2026, 10, 19, 12, 0, tzinfo=TZ)
    items = [{
        "type": "reminder", "text": "Пройти тест",
        "when": None, "at_ts": None
    }]
    assert D._quick_next_saturday(
        "напомни в следующую субботу пройти тест",
        items, now
    ) == items

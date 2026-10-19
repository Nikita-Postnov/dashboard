from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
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


@pytest.mark.parametrize(
    "phrase,expected",
    [
        ("следующий понедельник", "2026-10-26"),
        ("следующий вторник", "2026-10-27"),
        ("следующую среду", "2026-10-28"),
        ("следующий четверг", "2026-10-29"),
        ("следующую пятницу", "2026-10-30"),
        ("следующую субботу", "2026-10-31"),
        ("следующее воскресенье", "2026-11-01"),
    ],
)
def test_all_next_weekdays(phrase, expected):
    now = datetime(2026, 10, 19, 21, 0, tzinfo=TZ)
    items = [{
        "type": "reminder",
        "text": "Пройти тест",
        "when": "2026-10-25T15:00",
        "at_ts": int(
            datetime(2026, 10, 25, 15, 0, tzinfo=TZ).timestamp()
        ),
    }]
    result = D._quick_next_saturday(
        f"напомни в {phrase} в 3 часа дня пройти тест",
        items, now
    )
    assert result[0]["when"] == expected + "T15:00"
    actual = datetime.fromtimestamp(result[0]["at_ts"], TZ)
    assert actual.strftime("%Y-%m-%dT%H:%M") == expected + "T15:00"


def test_next_sunday_with_voice_punctuation():
    now = datetime(2026, 10, 19, 21, 0, tzinfo=TZ)
    wrong = datetime(2026, 10, 25, 15, 0, tzinfo=TZ)
    items = [{
        "type": "reminder",
        "text": "Пройти тест",
        "when": "2026-10-25T15:00",
        "at_ts": int(wrong.timestamp()),
    }]
    result = D._quick_next_saturday(
        "Напомню, в следующее воскресенье в 3 часа дня пройти тест.",
        items, now
    )
    assert result[0]["when"] == "2026-11-01T15:00"


def test_next_weekday_crosses_year():
    now = datetime(2026, 12, 28, 12, 0, tzinfo=TZ)
    wrong = datetime(2027, 1, 3, 15, 0, tzinfo=TZ)
    items = [{
        "type": "reminder",
        "text": "Пройти тест",
        "when": "2027-01-03T15:00",
        "at_ts": int(wrong.timestamp()),
    }]
    result = D._quick_next_saturday(
        "напомни в следующее воскресенье в 3 дня пройти тест",
        items, now
    )
    assert result[0]["when"] == "2027-01-10T15:00"

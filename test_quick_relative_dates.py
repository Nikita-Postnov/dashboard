"""НП: Проверка относительных дат при быстром добавлении."""

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

import dashboard as D
from quick_relative_dates import parse_date


TZ = ZoneInfo("Europe/Moscow")
NOW = datetime(2026, 10, 19, 21, 0, tzinfo=TZ)


@pytest.mark.parametrize(
    "phrase, expected",
    [
        ("напомни через 2 недели", "2026-11-02"),
        ("напомни через 3 недели", "2026-11-09"),
        ("напомни через 10 дней", "2026-10-29"),
        ("напомни в следующий понедельник", "2026-10-26"),
        ("напомни в следующий вторник", "2026-10-27"),
        ("напомни в следующую среду", "2026-10-28"),
        ("напомни в следующий четверг", "2026-10-29"),
        ("напомни в следующую пятницу", "2026-10-30"),
        ("напомни в следующую субботу", "2026-10-31"),
        ("напомни в следующее воскресенье", "2026-11-01"),
        ("напомни в послеследующий вторник", "2026-11-03"),
        ("напомни в после следующий вторник", "2026-11-03"),
        ("напомни через 3 среды", "2026-11-04"),
        ("напомни через 2 пятницы", "2026-10-30"),
        ("Напомню, в следующее воскресенье", "2026-11-01"),
    ],
)
def test_relative_dates(phrase, expected):
    result = parse_date(phrase, NOW)
    assert result is not None
    assert result.isoformat() == expected


def test_dates_cross_year():
    now = datetime(2026, 12, 28, 12, 0, tzinfo=TZ)
    assert parse_date(
        "напомни в следующее воскресенье", now
    ).isoformat() == "2027-01-10"
    assert parse_date(
        "напомни в послеследующий вторник", now
    ).isoformat() == "2027-01-12"


def test_weekdays_from_same_day():
    now = datetime(2026, 10, 21, 12, 0, tzinfo=TZ)
    assert parse_date(
        "напомни через 1 среду", now
    ).isoformat() == "2026-10-28"


def test_existing_time_is_preserved():
    wrong = datetime(2026, 10, 25, 15, 0, tzinfo=TZ)
    items = [{
        "type": "reminder",
        "text": "Пройти тест",
        "when": "2026-10-25T15:00",
        "at_ts": int(wrong.timestamp()),
    }]

    result = D._quick_next_saturday(
        "Напомню, в следующее воскресенье "
        "в 3 часа дня пройти тест",
        items, NOW,
    )

    expected = datetime(2026, 11, 1, 15, 0, tzinfo=TZ)
    assert result[0]["text"] == "Пройти тест"
    assert result[0]["when"] == "2026-11-01T15:00"
    assert result[0]["at_ts"] == int(expected.timestamp())


def test_unsupported_expression_not_guessed():
    assert parse_date(
        "напомни когда будет возможность", NOW
    ) is None


@pytest.mark.parametrize(
    "command",
    [
        "Напомни через 2 недели пройти тест",
        "Напомню через 2 недели пройти тест",
        "Напомню, через 2 недели пройти тест",
        "Напомните через 2 недели пройти тест",
        "Напомнить через 2 недели пройти тест",
        "Напомню, в после следующий вторник пройти тест",
    ],
)
def test_voice_command_variants(command):
    result = parse_date(command, NOW)
    assert result is not None
    expected = (
        "2026-11-03"
        if "в после следующий вторник" in command
        else "2026-11-02"
    )
    assert result.isoformat() == expected


@pytest.mark.parametrize("phrase,expected",[
    ("Напомни завтра в 09:30 позвонить", "2026-10-20T09:30"),
    ("Напомни через 2 часа выпить воды", "2026-10-19T23:00"),
    ("Напомни в следующее воскресенье в 3 часа дня позвонить", "2026-11-01T15:00"),
    ("Напомни 25.12.2026 в 18:00 позвонить", "2026-12-25T18:00"),
])
def test_explicit_clock_local(phrase,expected):
    from quick_relative_dates import explicit_reminder
    item=explicit_reminder(phrase,NOW)
    assert item["when"]==expected and item["at_ts"]==int(datetime.fromisoformat(expected).replace(tzinfo=TZ).timestamp())


@pytest.mark.parametrize("phrase",[
    "Напомни завтра или послезавтра в 9 позвонить",
    "Напомни в 9:5 позвонить",
    "Напомни 5.10 в 9 позвонить",
    "Напомни купить в 5",
    "Напомни завтра, что встреча в пятницу в 15",
])
def test_explicit_clock_ambiguous_never_guessed(phrase):
    from quick_relative_dates import explicit_reminder
    item=explicit_reminder(phrase,NOW)
    assert item["when"] is None and item["at_ts"] is None and item["needs_review"]


def test_compound_explicit_reminders_need_separate_commands():
    from quick_relative_dates import explicit_reminder
    with pytest.raises(ValueError,match="Раздели"):
        explicit_reminder("Напомни завтра в 9 позвонить маме и в 18 забрать посылку",NOW)


def test_one_off_does_not_silently_drop_repeat():
    from quick_relative_dates import explicit_reminder
    with pytest.raises(ValueError,match="Разовое не создано"):
        explicit_reminder("Напомни завтра в 9 записаться каждый месяц",NOW)
    item=explicit_reminder("Напомни завтра в 9 что встреча каждый месяц",NOW)
    assert item["when"]=="2026-10-20T09:00" and "каждый месяц" in item["text"]

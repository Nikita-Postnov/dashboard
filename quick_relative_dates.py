"""НП: Детерминированный разбор относительных календарных дат."""

import re
from datetime import timedelta


DAYS = {
    "понедельник": 0,
    "вторник": 1,
    "среда": 2,
    "четверг": 3,
    "пятница": 4,
    "суббота": 5,
    "воскресенье": 6,
}

DAY_FORMS = {
    "понедельник": 0,
    "понедельника": 0,
    "вторник": 1,
    "вторника": 1,
    "среда": 2,
    "среду": 2,
    "среды": 2,
    "четверг": 3,
    "четверга": 3,
    "пятница": 4,
    "пятницу": 4,
    "пятницы": 4,
    "суббота": 5,
    "субботу": 5,
    "субботы": 5,
    "воскресенье": 6,
    "воскресенья": 6,
}

DAY_PATTERN = "|".join(
    sorted(map(re.escape, DAY_FORMS), key=len, reverse=True)
)

NUMBER_PATTERN = r"[1-9]\d{0,2}"

PREFIX = (
    r"^\s*(?:напомни|напомню|напомните|напомнить)"
    r"\b[\s,]*(?:мне\s+)?"
)

WEEKDAY = re.compile(
    r"^(?:в\s+)?"
    r"(следующ(?:ий|ую|ее)|"
    r"послеследующ(?:ий|ую|ее)|"
    r"после\s+следующ(?:ий|ую|ее))"
    r"\s+(" + DAY_PATTERN + r")\b",
    re.I,
)

COUNTED_WEEKDAY = re.compile(
    r"^через\s+(" + NUMBER_PATTERN + r")\s+("
    + DAY_PATTERN + r")\b",
    re.I,
)

RELATIVE = re.compile(
    r"^через\s+(" + NUMBER_PATTERN + r")\s+"
    r"(день|дня|дней|неделю|недели|недель)\b",
    re.I,
)


def _next_weekday(today, weekday, occurrence):
    # НП: Первое вхождение — ближайший будущий день недели.
    ahead = (weekday - today.weekday()) % 7
    if ahead == 0:
        ahead = 7
    return today + timedelta(days=ahead + 7 * (occurrence - 1))


def parse_date(text, now):
    """Возвращает дату или None, если выражение не поддерживается."""
    text = " ".join(str(text or "").lower().split())

    # НП: Убираем команду напоминания, сохраняя выражение даты.
    text = re.sub(PREFIX, "", text, count=1)

    match = WEEKDAY.match(text)
    if match:
        descriptor, day = match.groups()
        descriptor = descriptor.replace(" ", "")
        weekday = DAY_FORMS[day]
        occurrence = 2 if descriptor.startswith("после") else 1

        # НП: Следующий день — день следующей календарной недели.
        return (
            now.date()
            + timedelta(
                days=7 - now.weekday() + weekday
                + (occurrence - 1) * 7
            )
        )

    match = COUNTED_WEEKDAY.match(text)
    if match:
        count = int(match.group(1))
        weekday = DAY_FORMS[match.group(2)]
        return _next_weekday(now.date(), weekday, count)

    match = RELATIVE.match(text)
    if match:
        count = int(match.group(1))
        unit = match.group(2)
        if unit.startswith("недел"):
            return now.date() + timedelta(weeks=count)
        return now.date() + timedelta(days=count)

    return None

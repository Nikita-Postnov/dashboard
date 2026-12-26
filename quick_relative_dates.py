"""НП: Детерминированный разбор относительных календарных дат."""

import re
from datetime import datetime, timedelta, timezone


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
    r"^\s*(?:напомни|напомню|напомните|напомнить|"
    r"запиши|запишу|запишите|записать|"
    r"добавь|добавьте|создай|создайте)"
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

    # НП: Для команд записи допускаем дату после названия события.
    middle_allowed = bool(re.match(
        r"^\s*(?:запиши|запишу|запишите|записать|"
        r"добавь|добавьте|создай|создайте)\b",
        text,
    ))

    # НП: Убираем вводную голосовую команду, сохраняя выражение даты.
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

    # НП: Ищем относительную дату после описания события.
    # НП: При нескольких датах не выбираем произвольную.
    if middle_allowed:
        if re.search(r"\b(?:сегодня|завтра|послезавтра)\b", text):
            return None

        found = []
        for pattern in (WEEKDAY, COUNTED_WEEKDAY, RELATIVE):
            search_pattern = r"(?<!\w)" + pattern.pattern.lstrip("^")
            found.extend(
                m.group(0) for m in
                re.finditer(search_pattern, text, re.I)
            )

        if len(found) == 1:
            return parse_date(found[0], now)

    return None


# Explicit creation schedules are parsed locally. A calendar date and a clock
# are separate evidence; neither the model's output nor the event description
# is allowed to supply a missing field.
_MONTHS = {name: i for i, name in enumerate(
    "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split(), 1)}
_DAY = re.compile(
    r"(?P<relative>сегодня|завтра|послезавтра)\b|"
    r"(?P<iso>20\d{2}-\d{2}-\d{2})(?!\d)|"
    r"(?P<dotted>\d{1,2}\.\d{1,2}(?:\.20\d{2})?)(?![\d.])|"
    r"(?P<verbal>\d{1,2}\s+(?:" + "|".join(_MONTHS) + r")(?:\s+20\d{2}(?:\s+года)?)?)\b|"
    r"(?:(?:в|во)\s+)?(?P<weekday>" + DAY_PATTERN + r")\b", re.I)
_CLOCK = re.compile(
    r"(?:(?:в|к)\s+(?P<h>\d{1,2})(?:[:.](?P<m>\d{2}))?(?:\s+час(?:а|ов)?)?"
    r"(?:\s+(?P<part>утра|дня|вечера|ночи))?|(?P<h24>\d{1,2}):(?P<m24>\d{2}))"
    r"(?![\w:\d]|\.\d)", re.I)
_DELTA = re.compile(r"через\s+(?:(?P<n>[1-9]\d{0,2})\s+)?(?P<unit>минут(?:у|ы)?|час(?:а|ов)?)\b", re.I)
_REMINDER_VERB = r"напомни(?:те|ть)?|напомню"
_DIRECT = re.compile(r"^(?:" + _REMINDER_VERB + r")\b[\s,:]*(?:мне\s+|нам\s+)?(?P<rest>.*)$", re.I)
_BEFORE = re.compile(r"^(?P<schedule>.+?)\s+(?:" + _REMINDER_VERB + r")\b[\s,:]*(?:мне\s+|нам\s+)?(?P<rest>.+)$", re.I)
_AMBIGUOUS = re.compile(r"\b(?:или|либо|примерно|около|когда-нибудь)\b", re.I)
_REPEAT = re.compile(r"\b(?:кажд(?:ый|ую|ое|ые)\b|ежедневно\b|еженедельно\b|ежемесячно\b|ежегодно\b|раз\s+в\b|по\s+(?:будням|выходным|понедельникам|вторникам|средам|четвергам|пятницам|субботам|воскресеньям)\b)", re.I)


def _date_token(text, now):
    for pattern in (WEEKDAY, COUNTED_WEEKDAY, RELATIVE):
        if match := pattern.match(text):
            return parse_date(match[0], now), match.end(), False
    match = _DAY.match(text)
    if not match:
        return None
    if match["relative"]:
        day = now.date() + timedelta(days={"сегодня": 0, "завтра": 1, "послезавтра": 2}[match["relative"].casefold()])
    elif match["weekday"]:
        day = now.date() + timedelta(days=(DAY_FORMS[match["weekday"].casefold()] - now.weekday()) % 7)
        return day, match.end(), True
    else:
        if match["iso"]:
            year, month, number = map(int, match["iso"].split("-"))
        elif match["dotted"]:
            fields = list(map(int, match["dotted"].split(".")))
            number, month = fields[:2]
            year = fields[2] if len(fields) == 3 else now.year
        else:
            fields = match["verbal"].casefold().split()
            number, month = int(fields[0]), _MONTHS[fields[1]]
            year = int(fields[2]) if len(fields) > 2 else now.year
        day = datetime(year, month, number).date()
    return day, match.end(), False


def _clock_token(match):
    hour = int(match["h"] if match["h"] is not None else match["h24"])
    minute = int(match["m"] or match["m24"] or 0)
    if match["part"]:
        if not 1 <= hour <= 12:
            raise ValueError("Некорректное время")
        part = match["part"].casefold()
        if part in ("дня", "вечера") and hour < 12:
            hour += 12
        if part in ("утра", "ночи") and hour == 12:
            hour = 0
    if not 0 <= hour <= 23 or not 0 <= minute <= 59:
        raise ValueError("Некорректное время")
    return hour, minute


def _safe_wall(day, clock, now, weekday=False):
    wall = datetime(day.year, day.month, day.day, *clock, tzinfo=now.tzinfo)
    if weekday and wall.timestamp() <= now.timestamp():
        wall += timedelta(days=7)
    if (wall.astimezone(timezone.utc).astimezone(now.tzinfo).replace(tzinfo=None) != wall.replace(tzinfo=None)
            or wall.utcoffset() != wall.replace(fold=1).utcoffset()
            or wall.timestamp() <= now.timestamp()):
        raise ValueError("Укажи будущую однозначную дату и время")
    return wall


def _consume_schedule(source, now):
    day = clock = relative = None
    weekday = False
    rest = source.strip()
    consumed = False
    while rest:
        if match := _DELTA.match(rest):
            if consumed:
                raise ValueError("Указано несколько вариантов расписания")
            if match["n"] is None and match["unit"].casefold() not in ("час", "минуту"):
                raise ValueError("Укажи число единиц времени")
            count = int(match["n"] or 1)
            seconds = count * (60 if match["unit"].casefold().startswith("минут") else 3600)
            relative = datetime.fromtimestamp(now.timestamp() + seconds, now.tzinfo).replace(second=0, microsecond=0)
            end = match.end()
        elif match := _CLOCK.match(rest):
            if clock or relative:
                raise ValueError("Указано несколько вариантов времени")
            clock, end = _clock_token(match), match.end()
        elif token := _date_token(rest, now):
            if day or relative:
                raise ValueError("Указано несколько вариантов даты")
            day, end, weekday = token
        else:
            if consumed and _AMBIGUOUS.match(rest):
                raise ValueError("Расписание неоднозначно")
            # Catch malformed clock notation instead of treating its leading
            # hour as a valid schedule or dropping it from the description.
            if re.match(r"^(?:(?:в|к)\s+)?\d{1,2}[:.]\d", rest):
                raise ValueError("Укажи корректное время ЧЧ:ММ")
            break
        consumed = True
        rest = rest[end:].lstrip(" ,:—.")
    return day, clock, relative, weekday, rest, consumed


def _apply_schedule(item, day, clock, relative, weekday, now):
    item.update(when=None, at_ts=None)
    prior_review = item.get("review_reason") if item.get("needs_review") else None
    if not relative and (day is None or clock is None):
        hints = []
        if day:
            hints.append("Дата: " + day.strftime("%d.%m.%Y"))
            # A bare weekday today with no time may mean either today or
            # next week. Keep the date choice open in this specific case.
            if day >= now.date() and not (weekday and day == now.date()):
                item["known_date"] = day.isoformat()
        if clock:
            item["known_time"] = "%02d:%02d" % clock
            hints.append("Время: " + item["known_time"])
        item.update(schedule_only=not item.get("needs_review"), needs_review=True, review_reason=(
            ("; ".join(hints) + ". " if hints else "") +
            ("Укажи дату и время напоминания" if not hints else
             "Укажи недостающее поле расписания")))
        if prior_review:
            item["review_reason"] = prior_review + ". " + item["review_reason"]
        return item
    try:
        when = relative or _safe_wall(day, clock, now, weekday)
    except ValueError as exc:
        item.update(schedule_only=not item.get("needs_review"), needs_review=True, review_reason=str(exc))
        return item
    item.update(when=when.strftime("%Y-%m-%dT%H:%M"), at_ts=int(when.timestamp()))
    return item


def explicit_reminder(source, now):
    """Parse one explicit command; event dates remain in the original text."""
    clean = " ".join(source.split())
    match = _DIRECT.match(clean)
    before = False
    if not match:
        match = _BEFORE.match(clean)
        before = True
    if not match:
        return None
    body = match["rest"]
    schedule = match["schedule"] if before else body
    if re.search(r"\b(?:" + _REMINDER_VERB + r")\b", body, re.I) or ";" in clean or "\n" in source.strip():
        raise ValueError("Разбери несколько команд напоминаний отдельно")
    try:
        day, clock, relative, weekday, rest, consumed = _consume_schedule(schedule, now)
    except (ValueError, OverflowError):
        # Never silently reinterpret a malformed schedule as a different one.
        if len(clean) > 2000:
            raise ValueError("Текст напоминания слишком длинный. Раздели его на части.")
        return {"type": "reminder", "text": clean, "when": None, "at_ts": None,
                "needs_review": True, "schedule_only": True, "review_reason": "Расписание неоднозначно или некорректно. Укажи дату и время."}
    if before and (not consumed or rest):
        return None
    if not before:
        body = rest
    if consumed and not re.match(r"^(?:что|о\s+том)\b", body, re.I) and re.search(
            r"\b(?:и|а|затем|потом)\s+(?:(?:в|к)\s+\d|сегодня\b|завтра\b|послезавтра\b|через\s+\d)", body, re.I):
        raise ValueError("Похоже на несколько действий с разным временем. Раздели их на отдельные команды.")
    if _REPEAT.search(body) and not re.match(r"^(?:что|о\s+том)\b", body, re.I):
        raise ValueError("Укажи повтор отдельно или сразу после «напомни». Разовое не создано.")
    body = re.sub(r"^(?:о\s+том,?\s+)?что\s+", "", body, flags=re.I).strip(" ,.!")
    if not body:
        raise ValueError("О чём напомнить?")
    if len(body) > 2000:
        raise ValueError("Текст напоминания слишком длинный. Раздели его на части.")
    item = {"type": "reminder", "text": body[:1].upper() + body[1:]}
    return _apply_schedule(item, day, clock, relative, weekday, now)


def verify_ai_reminders(source, items, now):
    """Accept schedule evidence from the original command, never an AI timestamp.

    Multiple different clocks/dates cannot reliably be aligned with generated
    descriptions; in such cases retain the drafts but request an explicit time.
    """
    if not any(item["type"] == "reminder" for item in items):
        return items
    if _REPEAT.search(source):
        raise ValueError("Укажи расписание повторения отдельно; разовое напоминание не создано.")
    days, clocks, deltas, clock_positions = [], [], [], []
    try:
        # Mixed intents may contain dates belonging only to a note, task or
        # purchase. Global schedule evidence cannot safely be assigned here.
        if any(item["type"] != "reminder" for item in items):
            raise ValueError
        # Scan the user's source, taking entire recognized expressions so the
        # component weekday of «следующую субботу» is not counted twice.
        offset = 0
        while offset < len(source):
            rest = source[offset:]
            if offset and source[offset - 1].isalnum():
                offset += 1
                continue
            if match := _DELTA.match(rest):
                if match["n"] is None and match["unit"].casefold() not in ("час", "минуту"):
                    raise ValueError
                count = int(match["n"] or 1)
                seconds = count * (60 if match["unit"].casefold().startswith("минут") else 3600)
                deltas.append(datetime.fromtimestamp(now.timestamp() + seconds, now.tzinfo).replace(second=0, microsecond=0))
                offset += match.end()
            elif match := _CLOCK.match(rest):
                clocks.append(_clock_token(match))
                clock_positions.append((offset, offset + match.end()))
                offset += match.end()
            elif token := _date_token(rest, now):
                days.append((token[0], token[2]))
                offset += token[1]
            else:
                offset += 1
        if _AMBIGUOUS.search(source) or len(days) > 1 or len(deltas) > 1 or (deltas and (days or clocks)):
            raise ValueError
        reminders = [item for item in items if item["type"] == "reminder"]
        day, weekday = days[0] if days else (None, False)
        if len(reminders) > 1:
            # One explicit calendar date can govern a series of independently
            # named actions. Match the literal description to its own clock;
            # never rely on the AI item order or its proposed time.
            if day is None or len(clocks) != len(reminders):
                raise ValueError
            segments = []
            for index, (_, end) in enumerate(clock_positions):
                next_start = clock_positions[index + 1][0] if index + 1 < len(clock_positions) else len(source)
                part = source[end:next_start].casefold()
                segments.append(" ".join(re.findall(r"[^\W_]+", part)))
            assigned = set()
            matches = []
            for item in reminders:
                needle = " ".join(re.findall(r"[^\W_]+", item["text"].casefold()))
                choices = [index for index, part in enumerate(segments)
                           if needle and (" " + needle + " ") in (" " + part + " ") and index not in assigned]
                if len(choices) != 1:
                    raise ValueError
                assigned.add(choices[0])
                matches.append((item, clocks[choices[0]]))
            for item, clock in matches:
                _apply_schedule(item, day, clock, None, weekday, now)
            return items
        if len(clocks) > 1:
            raise ValueError
        return [(_apply_schedule(item, day, clocks[0] if clocks else None, deltas[0] if deltas else None, weekday, now)
                 if item["type"] == "reminder" else item) for item in items]
    except (ValueError, OverflowError):
        for item in items:
            if item["type"] == "reminder":
                item.update(when=None, at_ts=None, schedule_only=not item.get("needs_review"), needs_review=True,
                            review_reason="Укажи точную дату и время для этой записи")
        return items

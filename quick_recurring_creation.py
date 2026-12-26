"""Recognize explicit calendar-repeat creation without asking an AI to guess dates.

Calendar repeat specs use Moscow time, matching the existing reminder engine.
Missing fields are deliberately left blank and must be confirmed by the user.
"""
import re
import rrule_helpers as rr

WEEKDAYS = ("понедельник", "вторник", "среду", "четверг", "пятницу", "субботу", "воскресенье")
PLURAL_WEEKDAYS = ("понедельникам", "вторникам", "средам", "четвергам", "пятницам", "субботам", "воскресеньям")
MONTHS = ("января","февраля","марта","апреля","мая","июня","июля","августа","сентября","октября","ноября","декабря")
VERB = r"напомни(?:те|ть)?|напоминай(?:те)?"
PERIOD = re.compile(
    r"^(?:(?P<monthly>каждый\s+месяц|ежемесячно|раз\s+в\s+месяц)|"
    r"(?P<daily>каждый\s+день|ежедневно|раз\s+в\s+день)|(?P<workdays>по\s+будням|каждый\s+будний\s+день)|"
    r"(?P<weekly>каждую\s+неделю|еженедельно|раз\s+в\s+неделю)|"
    r"(?P<weekday>кажд(?:ый|ую|ое)\s+(?:" + "|".join(WEEKDAYS) + r"))|"
    r"(?P<plural>по\s+(?:" + "|".join(PLURAL_WEEKDAYS) + r"))|"
    r"(?P<yearly>каждый\s+год|ежегодно|раз\s+в\s+год))\b[\s,]*", re.I)
DAY = re.compile(r"^(?:по\s+)?(?P<day>\d{1,2})(?:(?:-?(?:го|е))\b(?:\s+числа)?|\s+числ[ао]\b|(?=\s+в\s+\d))\s*[,]?\s*",re.I)
YEAR_DAY = re.compile(r"^(?P<day>\d{1,2})(?:-го)?\s+(?P<month>"+"|".join(MONTHS)+r")\b[\s,]*",re.I)
WEEKDAY = re.compile(r"^(?:по\s+|в\s+)?(?P<weekday>"+"|".join(WEEKDAYS)+r"|среда|пятница|суббота)\b[\s,]*",re.I)
CLOCK = re.compile(r"^в\s+(?P<hour>\d{1,2})(?:[:.](?P<minute>\d{2}))?(?:\s+час(?:а|ов)?)?(?:\s+(?P<meridiem>утра|вечера|дня|ночи))?(?=\s|[,;!?]|$)[\s,]*",re.I)
DIRECT = re.compile(r"^(?:"+VERB+r")(?:\s+мне)?[\s,:]+(?P<rest>.+)$",re.I)
AFTER = re.compile(r"^(?P<schedule>.+?)\s+(?:"+VERB+r")(?:\s+мне)?[\s,:]+(?P<text>.+)$",re.I)


def _clock(match):
    hour, minute = int(match["hour"]), int(match["minute"] or 0)
    part = match["meridiem"]
    if part:
        if not 1 <= hour <= 12:
            raise ValueError("Укажи корректное время повтора")
        if part.casefold() in ("вечера","дня") and hour < 12:
            hour += 12
        if part.casefold() in ("утра","ночи") and hour == 12:
            hour = 0
    if not 0 <= hour <= 23 or not 0 <= minute <= 59:
        raise ValueError("Укажи корректное время повтора")
    return f"{hour:02d}:{minute:02d}"


def _schedule(text):
    period = PERIOD.match(text)
    if not period:
        return None
    kind = period.lastgroup
    recurrence = {"kind": {"workdays":"weekdays","weekday":"weekly","plural":"weekly"}.get(kind, kind), "hhmm":None}
    rest = text[period.end():]
    if kind == "monthly":
        recurrence["day"] = None
    elif kind == "yearly":
        recurrence.update(day=None, month=None)
    elif kind in ("weekly","weekday","plural"):
        recurrence["weekday"] = (WEEKDAYS.index(period["weekday"].casefold().split()[-1]) if kind == "weekday"
                                 else PLURAL_WEEKDAYS.index(period["plural"].casefold().split()[-1]) if kind == "plural" else None)
    # The explicit day and clock may be entered in either order. Never pull
    # a date/time from the description of the event being reminded about.
    for _ in range(2):
        m = CLOCK.match(rest) if recurrence["hhmm"] is None else None
        if m:
            recurrence["hhmm"] = _clock(m)
        elif kind == "monthly" and recurrence["day"] is None and (m := DAY.match(rest)):
            recurrence["day"] = int(m["day"])
        elif kind == "yearly" and recurrence["day"] is None and (m := YEAR_DAY.match(rest)):
            recurrence.update(day=int(m["day"]), month=MONTHS.index(m["month"].casefold())+1)
        elif kind == "weekly" and recurrence["weekday"] is None and (m := WEEKDAY.match(rest)):
            word = {"среда":"среду","пятница":"пятницу","суббота":"субботу"}.get(m["weekday"].casefold(),m["weekday"].casefold())
            recurrence["weekday"] = WEEKDAYS.index(word)
        else:
            if recurrence["hhmm"] is None and re.match(r"^в\s+\d", rest, re.I):
                raise ValueError("Укажи корректное время повтора в формате ЧЧ:ММ")
            break
        rest = rest[m.end():]
    if re.match(r"^(?:и|или|либо)\s+(?:(?:в|по)\s+|\d|(?:" + "|".join(PLURAL_WEEKDAYS+WEEKDAYS) + r")\b)", rest, re.I):
        raise ValueError("Укажи сложное расписание в обычной форме повторений. Разовое не создано.")
    day=recurrence.get("day")
    if day is not None and not 1 <= day <= 31:
        raise ValueError("Укажи число месяца от 1 до 31")
    return recurrence,rest.strip(" ,:—-")


def parse(text):
    """Return one explicit repeating-reminder draft, or None for other commands."""
    if not isinstance(text,str) or len(text)>3000:
        return None
    clean=" ".join(text.split())
    command=DIRECT.match(clean)
    schedule=_schedule(command["rest"]) if command else None
    if command and schedule is None and re.match(r"^(?:кажд(?:ый|ую|ое|ые)\s+|раз в\s+|по\s+выходным\b)", command["rest"], re.I):
        raise ValueError("Для такого интервала используй обычную форму повторяющегося напоминания. Разовое не создано.")
    if not schedule and command and re.match(r"^[а-яё]+(?:ть(?:ся)?|ти|чь)\b", command["rest"], re.I):
        # Common spoken order: «напомни записаться каждый месяц».
        # Only take a suffix consisting entirely of an explicit schedule;
        # date/time words embedded inside the event remain its description.
        suffixes = []
        rest = command["rest"]
        for split in re.finditer(r"\s+", rest):
            tail = _schedule(rest[split.end():])
            if tail and not tail[1]:
                suffixes.append((tail[0], rest[:split.start()].strip(" ,:—-")))
        if len(suffixes) == 1:
            schedule = suffixes[0]
    if schedule:
        recurrence,description=schedule
    else:
        command=AFTER.match(clean)
        schedule=_schedule(command["schedule"]) if command else None
        if not schedule or schedule[1]:
            if command and re.match(r"^(?:кажд(?:ый|ую|ое|ые)\s+|раз в\s+|по\s+выходным\b)", command["schedule"], re.I):
                raise ValueError("Укажи расписание повторения в обычной форме. Разовое не создано.")
            return None
        recurrence,description=schedule[0],command["text"].strip()
    if "\n" in text.strip() or re.search(r"\b(?:"+VERB+r")\b", description,re.I) or (
            not re.match(r"^(?:что|о\s+том)\b", description, re.I)
            and re.search(r"\b(?:и|а|затем|потом)\s+(?:в\s+\d|через\s+\d)", description, re.I)):
        raise ValueError("Разбери повторяющиеся напоминания по одному")
    if not description:
        raise ValueError("О чём напомнить?")
    if len(description) > 2000:
        raise ValueError("Текст напоминания слишком длинный. Раздели его на части.")
    return {"type":"reminder","text":description[:1].upper()+description[1:],
            "when":None,"at_ts":None,"recurrence":recurrence}


def validate_body(body):
    """Strictly validate the quick-confirm form; never invent missing fields."""
    kind=body.get("kind")
    if kind not in {"monthly","weekly","yearly","multi_weekly","weekdays"}:
        raise ValueError("Выбери корректный повтор")
    hhmm=body.get("hhmm")
    if not isinstance(hhmm,str) or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d",hhmm):
        raise ValueError("Укажи время повтора (МСК)")
    def integer(key,lo,hi):
        val=body.get(key)
        if type(val) is not int or not lo<=val<=hi:
            raise ValueError("Проверь день повторения")
        return val
    params={"hhmm":hhmm}
    if kind in ("monthly","yearly"):
        params["day"]=integer("day",1,31)
    if kind=="yearly":
        params["month"]=integer("month",1,12)
        # 29 February is supported (clamped in non-leap years); impossible
        # calendar dates must be corrected rather than silently changed.
        import calendar
        if params["day"]>calendar.monthrange(2024,params["month"])[1]:
            raise ValueError("Такого числа в выбранном месяце нет")
    if kind=="weekly":
        params["weekday"]=integer("weekday",0,6)
    if kind=="multi_weekly":
        days=body.get("weekdays")
        if type(days) is not list or not days or any(type(d) is not int or d not in range(7) for d in days) or len(set(days))!=len(days):
            raise ValueError("Выбери дни недели")
        params["weekdays"]=sorted(days)
    # Validate that the exact existing engine can build it.
    rr.build_recurring(kind,params)
    return params

"""Strict local schedule changes using the existing bot-compatible recurrence math."""
import re
from datetime import datetime
import rrule_helpers as rr

_MIN = 300
_MAX = 30 * 86400
_MAX_PREVIEW_AGE = 300
_WEEK = ("понедельник", "вторник", "среду", "четверг", "пятницу", "субботу", "воскресенье")
_NAMES = ("понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье")
_SOURCE = {"once", "every", "weekdays", "weekly", "monthly", "yearly", "multi_weekly"}
_COLS = ("kind", "weekday_time_hhmm", "interval_seconds")
_TIME = r"(?P<hour>[0-9]{1,2}):(?P<minute>[0-9]{2})"

def parse_schedule(text):
    text = " ".join(text.casefold().replace("ё", "е").split())
    m = re.fullmatch(r"каждые? ([1-9][0-9]{0,4}) (минут(?:у|ы)?|час(?:а|ов)?|д(?:ень|ня|ней))", text)
    if m:
        count, unit = int(m[1]), m[2]
        seconds = count * (60 if unit.startswith("мин") else 3600 if unit.startswith("час") else 86400)
        result = {"kind": "every", "weekday_time_hhmm": None, "interval_seconds": seconds}
        validate_schedule(result)
        return result
    m = re.fullmatch(r"(?P<period>каждый день|ежедневно|будни|по будням|кажд(?:ый|ую|ое) (?:" + "|".join(_WEEK) + r")) в " + _TIME, text)
    if not m:
        raise ValueError("Укажи одно расписание: каждый день в ЧЧ:ММ, по будням в ЧЧ:ММ, каждый понедельник в ЧЧ:ММ или каждые N часов")
    hour, minute = int(m["hour"]), int(m["minute"])
    if not 0 <= hour <= 23 or not 0 <= minute <= 59:
        raise ValueError("Укажи корректное время ЧЧ:ММ")
    hhmm = f"{hour:02d}:{minute:02d}"
    period = m["period"]
    if period in ("каждый день", "ежедневно"):
        kind, spec = "multi_weekly", rr.encode_multi_weekly_spec(list(range(7)), hhmm)
    elif period in ("будни", "по будням"):
        kind, spec = "weekdays", hhmm
    else:
        kind, spec = "weekly", rr.encode_weekly_spec(_WEEK.index(period.split()[-1]), hhmm)
    return {"kind": kind, "weekday_time_hhmm": spec, "interval_seconds": None}

def validate_schedule(value):
    if type(value) is not dict or set(value) != set(_COLS):
        raise ValueError("Некорректное расписание")
    kind, spec, interval = (value[k] for k in _COLS)
    if kind == "every":
        if spec is not None or type(interval) is not int or not _MIN <= interval <= _MAX or interval % 60:
            raise ValueError("Интервал должен быть от 5 минут до 30 дней, целыми минутами")
        return
    if type(spec) is not str or interval is not None:
        raise ValueError("Некорректное календарное расписание")
    pattern = {"weekdays": "", "weekly": r"[0-6]\|", "multi_weekly": r"0,1,2,3,4,5,6\|"}.get(kind) if isinstance(kind, str) else None
    if pattern is None or not re.fullmatch(pattern + r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", spec):
        raise ValueError("Неподдерживаемое расписание")

def same_schedule(row, value):
    return all(row.get(k) == value.get(k) for k in _COLS)

def describe(row):
    kind, spec, interval = (row.get(k) for k in _COLS)
    if kind == "once":
        return "Разовое"
    if kind == "every" and type(interval) is int and interval > 0:
        if interval % 86400 == 0:
            return f"Интервал: {interval // 86400} дн."
        if interval % 3600 == 0:
            return f"Интервал: {interval // 3600} ч."
        if interval % 60 == 0:
            return f"Интервал: {interval // 60} мин."
        return f"Интервал: {interval} сек."
    try:
        params = rr.decode_spec(kind, spec)
        hhmm = params["hhmm"] + " МСК"
        if kind == "weekdays":
            return "По будням в " + hhmm
        if kind == "weekly":
            return "Еженедельно: " + _NAMES[params["weekday"]] + " в " + hhmm
        if kind == "multi_weekly":
            if params["weekdays"] == list(range(7)):
                return "Ежедневно в " + hhmm
            return ", ".join(_NAMES[x] for x in params["weekdays"]) + " в " + hhmm
        if kind == "monthly":
            return f"Ежемесячно: {params['day']} числа в " + hhmm
        if kind == "yearly":
            return f"Ежегодно: {params['day']}.{params['month']} в " + hhmm
    except (ValueError, TypeError, KeyError, IndexError, AttributeError):
        pass
    return "Расписание существующего типа: " + str(kind)

def _check_row(row, now, active, paused):
    if row.get("kind") not in _SOURCE or row.get("enabled") not in (active, paused):
        raise ValueError("Этот тип или состояние напоминания не поддерживается")
    if row.get("precompleted_due_ts") is not None and row["precompleted_due_ts"] > now:
        raise ValueError("Сначала отмени предварительную отметку выполнения")
    if row.get("enabled") == active and int(row["next_run_utc_ts"]) <= now:
        raise ValueError("Текущее срабатывание уже наступило. Обнови напоминание.")

def _next(schedule, row, anchor, paused):
    base = anchor
    if row.get("enabled") == paused and row.get("pause_until_utc_ts") is not None:
        base = max(base, int(row["pause_until_utc_ts"]))
    if schedule["kind"] == "every":
        return base + schedule["interval_seconds"]
    result = rr.next_occurrences(schedule["kind"], schedule["weekday_time_hhmm"], 1,
                                 now_local=datetime.fromtimestamp(base, rr.TZ))
    return int(result[0].timestamp())

def prepare(schedule, row, now, active, paused):
    validate_schedule(schedule)
    _check_row(row, now, active, paused)
    due = int(row["next_run_utc_ts"]) if same_schedule(row, schedule) else _next(schedule, row, now, paused)
    return dict(schedule, anchor=now, next_run_utc_ts=due)

def validate_change(value):
    if type(value) is not dict or set(value) != set(_COLS) | {"anchor", "next_run_utc_ts"}:
        raise ValueError("Некорректное изменение расписания")
    validate_schedule({k: value[k] for k in _COLS})
    if any(type(value[k]) is not int or not 0 < value[k] < 253402300799 for k in ("anchor", "next_run_utc_ts")):
        raise ValueError("Некорректная дата расписания")

def confirm(value, row, now, active, paused):
    validate_change(value)
    _check_row(row, now, active, paused)
    if same_schedule(row, value):
        raise ValueError("Расписание уже установлено")
    anchor, due = value["anchor"], value["next_run_utc_ts"]
    if not 0 <= now - anchor <= _MAX_PREVIEW_AGE or due <= now:
        raise ValueError("Предпросмотр устарел. Разбери команду заново.")
    if due != _next(value, row, anchor, paused):
        raise ValueError("Новое расписание не соответствует предпросмотру")
    if value["kind"] != "every" and due != _next(value, row, now, paused):
        raise ValueError("Ближайшее срабатывание изменилось. Обнови предпросмотр.")
    return dict({k: value[k] for k in _COLS}, next_run_utc_ts=due,
                precompleted_due_ts=None, escalate_count=0)

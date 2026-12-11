"""Conservative command planning and account-scoped bulk task previews.

A plan is text, never an executable model response. Each step is reviewed through
the existing QuickAdd pipeline; only the existing revision-checked bulk API writes.
"""
import re
from datetime import datetime, timedelta

import quick_task_changes
import record_history as history

_MAX_STEPS = 8
_MAX_TASKS = 100
_VERB = (r"(?:перенеси|заверши|закрой|выполни|отметь|пометь|сделай|"
         r"возобнови|переоткрой|напомни|создай|добавь|запиши|допиши|"
         r"покажи|найди|проверь|измени|переименуй|установи|сними|"
         r"удали|восстанови|купи|посчитай|поставь)\b")
_JOIN = re.compile(r"(?:[,\s]+(?:а\s+затем|а\s+потом|и\s+затем|и\s+потом|затем|потом|также|и)\s+)(?=" + _VERB + r")", re.I)
_QUOTE_END = {'«': '»', '„': '“', '"': '"'}
_BULK_HEAD = re.compile(
    r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*"
    r"(?:перенеси|заверши|выполни|закрой|отметь|сделай|пометь)\s+"
    r"все\s+(?:незаверш[её]нные|просроченные)\s+задачи\b", re.I)
_FILTER = r"все\s+(?P<scope>незаверш[её]нные|просроченные)\s+задачи"
_DEADLINE = re.compile(r"перенеси\s+" + _FILTER + r"\s+на\s+(?P<day>.+?)\s+в\s+(?P<hour>\d{1,2}):(?P<minute>\d{2})", re.I)
_DONE = re.compile(r"(?:заверши|выполни|закрой)\s+" + _FILTER + r"|отметь\s+" + _FILTER.replace("?P<scope>", "?P<scope_alt>") + r"\s+(?:как\s+)?выполненными", re.I)
_PRIORITY = re.compile(r"(?:сделай|отметь|пометь)\s+" + _FILTER + r"\s+(?:как\s+)?(?P<priority>важными|неважными|обычными)", re.I)
_WEEKDAYS = {name: index for index, name in enumerate(
    ("понедельник", "вторник", "среду", "четверг", "пятницу", "субботу", "воскресенье"))}


def split_commands(text):
    if not isinstance(text, str) or not text.strip() or len(text) > 3000:
        raise ValueError("Введи команду длиной до 3000 символов.")
    # Do not split quoted titles or replacement text, even if they contain
    # a semicolon, a newline or another imperative.
    parts, start, i, quote = [], 0, 0, None
    while i < len(text):
        c = text[i]
        if quote:
            if c == quote:
                quote = None
            i += 1
            continue
        if c in _QUOTE_END:
            quote = _QUOTE_END[c]
            i += 1
            continue
        end = None
        if c in ";\n\r":
            # A separator in unquoted prose only starts another step if an
            # explicit action follows. Otherwise preserve the text verbatim.
            sep = re.match(r"[;\s]+", text[i:])
            candidate = i + sep.end()
            if re.match(_VERB, text[candidate:], re.I):
                end = candidate
        elif c.isspace() or c == ",":
            match = _JOIN.match(text, i)
            if match:
                end = match.end()
        if end is None:
            i += 1
            continue
        part = text[start:i].strip()
        if part:
            parts.append(part)
        start = i = end
    if quote:
        # Unbalanced quotes are not safe to segment; leave the input intact.
        return [text.strip()]
    if text[start:].strip():
        parts.append(text[start:].strip())
    if not parts or len(parts) > _MAX_STEPS:
        raise ValueError("В одном плане допускается от 1 до 8 команд.")
    return parts


def _scope(match):
    return "overdue" if (match.groupdict().get("scope") or match.groupdict().get("scope_alt")).casefold() == "просроченные" else "unfinished"


def parse_bulk(text, now):
    if not isinstance(text, str) or not 0 < len(text) <= 3000:
        return None
    command = text.strip().rstrip(".!?").strip()
    if not _BULK_HEAD.match(command):
        return None
    command = re.sub(r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)+", "", command, flags=re.I)
    match = _DEADLINE.fullmatch(command)
    if match:
        args = match.groupdict()
        day = args["day"].strip().casefold()
        if day in _WEEKDAYS:
            if now.tzinfo is None:
                raise ValueError("Не определён часовой пояс.")
            distance = (_WEEKDAYS[day] - now.weekday()) % 7 or 7
            args["day"] = (now.date() + timedelta(days=distance)).isoformat()
        return {"scope": _scope(match), "action": "deadline_at",
                "value": quick_task_changes._explicit_deadline(args, now)}
    match = _DONE.fullmatch(command)
    if match:
        return {"scope": _scope(match), "action": "done", "value": True}
    match = _PRIORITY.fullmatch(command)
    if match:
        return {"scope": _scope(match), "action": "priority",
                "value": {"важными": "high", "неважными": "low", "обычными": "normal"}[match["priority"].casefold()]}
    raise ValueError("Для массового действия укажи все незавершённые или все просроченные задачи и одно действие. Для переноса нужна дата и время ЧЧ:ММ. Несколько действий разбери отдельными шагами.")


def preview_bulk(command, rows, now):
    action, value, scope = command["action"], command["value"], command["scope"]
    if scope not in ("unfinished", "overdue") or action not in ("done", "priority", "deadline_at"):
        raise ValueError("Недопустимое массовое действие.")
    rows = list(rows)
    now_ts = int(now.timestamp())
    selected = []
    for name, item in rows:
        state = history.state(item, "todo", name)
        if state["done"]:
            continue
        deadline = state["deadline_at"]
        if scope == "overdue" and (type(deadline) is not int or deadline >= now_ts):
            continue
        if state[action] != value:
            selected.append((name, item, state))
    if len(selected) > _MAX_TASKS:
        raise ValueError("Найдено больше 100 задач. Изменения не подготовлены; сузь выбор в разделе задач.")
    ids = [item.get("id") for _, item, _ in selected]
    all_ids = [item.get("id") for _, item in rows]
    if any(type(rid) is not int or rid <= 0 or all_ids.count(rid) != 1 for rid in ids):
        raise ValueError("Номера задач неоднозначны. Записи не изменены.")
    def label(v):
        if action == "done":
            return "Выполнена" if v else "Не выполнена"
        if action == "priority":
            return {"low": "Низкая", "normal": "Обычная", "high": "Высокая"}.get(v, str(v))
        if v is None:
            return "Без срока"
        return datetime.fromtimestamp(v, now.tzinfo).strftime("%d.%m.%Y %H:%M %Z")
    lines = ["Изменятся задач: " + str(len(selected)), "Новое значение: " + label(value)]
    for name, item, state in selected:
        lines.append("№" + str(item["id"]) + " · " + str(name) + " · "
                     + str(item.get("text") or "(без текста)") + " — "
                     + label(state[action]) + " → " + label(value))
    answer = {"title": "Предпросмотр массового изменения задач", "lines": lines,
              "count": len(lines), "section": "mutation", "bulk": True}
    if selected:
        answer["change"] = {"type": "todo", "action": action, "value": value,
                            "ids": ids, "expected": [
                                {"id": item["id"], "revision": history.revision(item, "todo", name)}
                                for name, item, _ in selected]}
    else:
        lines.append("Нет задач, которым требуется изменение.")
        answer["count"] = len(lines)
    return answer

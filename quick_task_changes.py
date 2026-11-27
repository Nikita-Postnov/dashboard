"""Explicit task change previews, without writes or model-generated identifiers."""
import re
from datetime import datetime, timedelta

import record_history as history

_TARGET = r'(?:№\s*(?P<id>[1-9]\d{0,14})|«(?P<title>[^«»\r\n]{1,2000})»|"(?P<quoted>[^"\r\n]{1,2000})")'
_PATTERNS = (
    ("done", True, r"(?:выполни|заверши|закрой)\s+задачу\s+" + _TARGET),
    ("done", True, r"отметь\s+задачу\s+" + _TARGET + r"\s+(?:как\s+)?выполненной"),
    ("done", False, r"(?:возобнови|переоткрой)\s+задачу\s+" + _TARGET),
    ("priority", "high", r"(?:сделай|отметь)\s+задачу\s+" + _TARGET + r"\s+(?:как\s+)?важной"),
    ("deadline_at", None, r"перенеси\s+задачу\s+" + _TARGET + r"\s+на\s+завтра\s+в\s+(?P<hour>\d{1,2}):(?P<minute>\d{2})"),
)
_HEAD = re.compile(r"^(?:выполни|заверши|закрой|отметь|возобнови|переоткрой|сделай|перенеси|удали|измени)\s+(?:все\s+|мои\s+|просроченные\s+)*задач[уи]\b", re.I)


def parse(text, now):
    if not isinstance(text, str) or not 0 < len(text) <= 3000:
        return None
    text = text.strip().rstrip(".!?").strip()
    for action, value, pattern in _PATTERNS:
        match = re.fullmatch(pattern, text, re.I)
        if match is None:
            continue
        args = match.groupdict()
        if action == "deadline_at":
            try:
                day = now.date() + timedelta(days=1)
                value = int(datetime.combine(day, datetime.min.time(), tzinfo=now.tzinfo)
                            .replace(hour=int(args["hour"]), minute=int(args["minute"])).timestamp())
            except ValueError:
                raise ValueError("Укажи корректное время, например 15:00") from None
        return {"action": action, "value": value,
                "id": int(args["id"]) if args.get("id") else None,
                "title": args.get("title") or args.get("quoted")}
    if _HEAD.match(text):
        raise ValueError("Укажи номер задачи (№7) или точное название в кавычках. Для переноса: на завтра в 15:00. Массовые операции пока недоступны.")
    return None


def _fold(value):
    return " ".join(str(value or "").casefold().split())


def preview(command, rows, now):
    """Rows must already be selected by the authenticated account reader."""
    if command["action"] not in ("done", "priority", "deadline_at"):
        raise ValueError("Недопустимое действие")
    if command["id"] is not None:
        found = [(name, item) for name, item in rows if item.get("id") == command["id"]]
    else:
        found = [(name, item) for name, item in rows if _fold(item.get("text")) == _fold(command["title"])]
    if len(found) != 1:
        raise ValueError("Задача не найдена или совпадений несколько. Укажи уникальный номер.")
    name, item = found[0]
    rid = item.get("id")
    if type(rid) is not int or rid <= 0 or sum(other.get("id") == rid for _, other in rows) != 1:
        raise ValueError("Номер задачи неоднозначен")
    action, value = command["action"], command["value"]
    before = history.state(item, "todo", name)[action]
    def label(v):
        if action == "done":
            return "Выполнена" if v else "Не выполнена"
        if action == "priority":
            return {"low": "Низкая", "normal": "Обычная", "high": "Высокая"}.get(v, str(v))
        if v is None:
            return "Без срока"
        if type(v) is not int:
            return str(v)
        return datetime.fromtimestamp(v, now.tzinfo).strftime("%d.%m.%Y %H:%M")
    lines = ["Задача №" + str(rid) + ": " + str(item.get("text") or "(без текста)"),
             "Список: " + str(name), "Было: " + label(before), "Станет: " + label(value)]
    answer = {"title": "Предпросмотр изменения задачи", "lines": lines, "count": len(lines), "section": "mutation"}
    if before == value:
        answer["lines"].append("Изменение не требуется: значение уже установлено.")
        answer["count"] = len(answer["lines"])
        return answer
    answer["change"] = {"type": "todo", "action": action, "value": value, "ids": [rid],
                        "expected": [{"id": rid, "revision": history.revision(item, "todo", name)}]}
    return answer

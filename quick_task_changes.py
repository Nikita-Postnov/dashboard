"""Explicit task change previews, without writes or model-generated identifiers."""
import json
import re
from datetime import datetime, timedelta, timezone

import task_fields

import record_history as history
import quick_operation_registry as registry

_TARGET = r'(?:№\s*(?P<id>[1-9]\d{0,14})|«(?P<title>[^«»\r\n]{1,2000})»|"(?P<quoted>[^"\r\n]{1,2000})")'
_PATTERNS = (
    ("done", True, r"(?:выполни|заверши|закрой)\s+задачу\s+" + _TARGET),
    ("done", True, r"отметь\s+задачу\s+" + _TARGET + r"\s+(?:как\s+)?выполненной"),
    ("done", False, r"(?:возобнови|переоткрой)\s+задачу\s+" + _TARGET),
    ("priority", "high", r"(?:сделай|отметь)\s+задачу\s+" + _TARGET + r"\s+(?:как\s+)?важной"),
    ("deadline_at", None, r"перенеси\s+задачу\s+" + _TARGET + r"\s+на\s+завтра\s+в\s+(?P<hour>\d{1,2}):(?P<minute>\d{2})"),
)
_HEAD = re.compile(r"^(?:выполни|заверши|закрой|отметь|возобнови|переоткрой|сделай|перенеси|удали|измени)\s+(?:все\s+|мои\s+|просроченные\s+)*задач[уи]\b", re.I)


# New values must be explicit; never obtain replacement text or a deadline from the model.
_NEW_TEXT = r'(?:«(?P<new_text>[^«»\r\n]{1,2000})»|"(?P<new_quoted>[^"\r\n]{1,2000})"|„(?P<new_lowquote>[^„“\r\n]{1,2000})“)'

_EXTENDED_HEAD = re.compile(
    r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*(?:переименуй\s+(?:(?:все|мои|несколько)\s+)*задач\w*|измени\s+(?:текст|название)\s+(?:(?:всех|моих|нескольких)\s+)*задач\w*|"
    r"(?:убери|сними)\s+срок(?:\s+выполнения)?(?:\s+у)?\s+(?:(?:всех|все|моих|нескольких)\s+)*задач\w*)\b", re.I
)
_EXTENDED = (
    ("rename", r"(?:переименуй\s+задачу|измени\s+(?:текст|название)\s+задачи)\s+" + _TARGET + r"\s+(?:в|на)\s+" + _NEW_TEXT),
    ("clear_deadline", r"(?:убери|сними)\s+срок(?:\s+выполнения)?(?:\s+у)?\s+задачи\s+" + _TARGET),
    ("set_deadline", r"перенеси\s+задачу\s+" + _TARGET + r"\s+на\s+(?P<day>.+?)\s+в\s+(?P<hour>\d{1,2}):(?P<minute>\d{2})"),
)
_MONTHS = {name: idx for idx, name in enumerate(
    "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split(), 1)}

def _explicit_deadline(args, now):
    day = args["day"].strip().casefold()
    if now.tzinfo is None:
        raise ValueError("Не определён часовой пояс")
    try:
        if day in ("сегодня", "завтра", "послезавтра"):
            date = now.date() + timedelta(days={"сегодня": 0, "завтра": 1, "послезавтра": 2}[day])
        else:
            iso = re.fullmatch(r"(20\d{2})-(\d{2})-(\d{2})", day)
            dotted = re.fullmatch(r"(\d{1,2})\.(\d{1,2})\.(20\d{2})", day)
            verbal = re.fullmatch(r"(\d{1,2})\s+([а-яё]+)(?:\s+(20\d{2})(?:\s+года)?)?", day)
            if iso:
                year, month, number = map(int, iso.groups())
            elif dotted:
                number, month, year = map(int, dotted.groups())
            elif verbal and verbal.group(2) in _MONTHS:
                number, month = int(verbal.group(1)), _MONTHS[verbal.group(2)]
                year = int(verbal.group(3)) if verbal.group(3) else now.year
            else:
                raise ValueError
            date = datetime(year, month, number).date()
        naive = datetime(date.year, date.month, date.day, int(args["hour"]), int(args["minute"]))
        value = naive.replace(tzinfo=now.tzinfo)
        # Reject nonexistent and ambiguous wall times around DST transitions.
        if (value.astimezone(timezone.utc).astimezone(now.tzinfo).replace(tzinfo=None) != naive
                or value.utcoffset() != value.replace(fold=1).utcoffset()
                or value.timestamp() <= now.timestamp()):
            raise ValueError
        return task_fields.normalize({"deadline_at": int(value.timestamp())}, partial=True)["deadline_at"]
    except (ValueError, OverflowError):
        raise ValueError("Укажи одну будущую дату и время ЧЧ:ММ; например 15 декабря 2026 в 14:30") from None

def _extended_command(text, now):
    for operation, pattern in _EXTENDED:
        match = re.fullmatch(pattern, text, re.I)
        if not match:
            continue
        args = match.groupdict()
        registry.require_operation("update", "todo", operation)
        action = registry.TASK_EXACT_ACTIONS[operation]
        value = None
        if operation == "rename":
            value = (args.get("new_text") or args.get("new_quoted") or args.get("new_lowquote")).strip()
            if not value or any(ord(char) < 32 for char in value):
                raise ValueError("Нужен новый текст задачи в кавычках")
        elif operation == "set_deadline":
            value = _explicit_deadline(args, now)
        return {"action": action, "value": value, "id": int(args["id"]) if args.get("id") else None,
                "title": args.get("title") or args.get("quoted")}
    if _EXTENDED_HEAD.match(text):
        raise ValueError("Укажи одну задачу по номеру или точному названию; новый текст — в кавычках.")
    return None


def parse(text, now):
    if not isinstance(text, str) or not 0 < len(text) <= 3000:
        return None
    text = text.strip().rstrip(".!?").strip()
    extended = _extended_command(text, now)
    if extended is not None:
        return extended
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


# Only singular, explicitly requested task changes. Read/creation commands stay on their existing paths.
_SEM_HEAD = re.compile(
    r"^(?:(?:пожалуйста|можешь|можете|прошу)\s*[, ]+)*"
    r"(?:выполни|заверши|закрой|отметь|пометь|возобнови|переоткрой|"
    r"сделай|перенеси|измени|поставь|верни|сними|установи|повышай|повысь|понизь)\b", re.I)
_TASK_WORD = re.compile(r"\bзадач(?:у|а|е|ей|и)\b", re.I)
_BLOCK = re.compile(
    r"\b(?:все|всех|всем|обе|обоих|несколько|каждую|каждой|удали\w*|"
    r"удалить|сотри\w*|создай\w*|добавь\w*|запиши\w*|напомни\w*|"
    r"купить|купи|затем|потом|также)\b", re.I)
_ACTIONS = registry.TASK_ACTIONS
_TIME = re.compile(r"\b(?:в\s+)?(\d{1,2}):(\d{2})\b")


def semantic_candidate(text):
    if not isinstance(text, str) or not 0 < len(text) <= 1000:
        return False
    # Explicit IDs, quoted names and multiple lines must use the exact parser.
    if any(c in text for c in ('№', '«', '»', '"', '\n', '\r', ';')):
        return False
    text = " ".join(text.split())
    if _EXTENDED_HEAD.match(text):
        return False
    return bool(_SEM_HEAD.match(text) and _TASK_WORD.search(text)
                and not re.search(r"\bнапоминан\w*\b", text))


def semantic_prompt(text):
    from quick_ai_provider import typed_prompt
    return typed_prompt("task", (
        "Разбери одну команду изменения ОДНОЙ существующей задачи. "
        "Не выполняй команду. Не придумывай номер, название, срок или действие. "
        "Действия: complete (выполнена), reopen (не выполнена), high (высокая важность), "
        "normal (обычная важность), low (низкая важность), tomorrow (перенос на завтра с указанным ЧЧ:ММ). "
        "target — непрерывный дословный фрагмент пользовательской команды, обозначающий название задачи, "
        "без слова задача, без указания нового срока или действия. Не склоняй и не перефразируй его. "
        "Если команда неоднозначна, требует несколько действий, затрагивает несколько задач, "
        "не содержит конкретного названия или не поддерживается — верни unsupported с пустым target. "
        'Строго JSON: {"action":"complete|reopen|high|normal|low|tomorrow|unsupported","target":"фрагмент"}. '
        "Входные данные: " + json.dumps(text, ensure_ascii=False)
    ))


def _fold(value):
    return " ".join(str(value or "").casefold().replace("ё", "е").split())


def _words(value):
    return re.findall(r"[^\W_]+", _fold(value), re.UNICODE)


def _contains_words(haystack, needle):
    return bool(needle) and any(haystack[i:i + len(needle)] == needle
                                for i in range(len(haystack) - len(needle) + 1))


def semantic_command(raw, text, now):
    """Validate model output against the original phrase, not against provider claims."""
    if not semantic_candidate(text) or _BLOCK.search(_fold(text)):
        raise ValueError("Нужна одна конкретная задача и одно поддерживаемое действие")
    data = registry.parse_classifier(raw, target=True)
    action, target = data["action"], data["target"]
    if action == "unsupported" and target == "":
        return None
    if action not in _ACTIONS or not 1 <= len(target.strip()) <= 300:
        raise ValueError("Недопустимое действие")
    registry.require_operation("update", "todo", action)
    target = target.strip()
    words = _words(target)
    if not _contains_words(_words(text), words) or _fold(target) not in _fold(text):
        raise ValueError("Название задачи отсутствует в исходной команде")
    if not words or all(len(word) < 3 for word in words) or _TASK_WORD.search(target):
        raise ValueError("Уточни название задачи")
    field, value = _ACTIONS[action]
    times = _TIME.findall(text)
    if action == "tomorrow":
        if (not re.search(r"\bзавтра\b", _fold(text)) or len(times) != 1
                or re.search(r"\b(?:сегодня|послезавтра|или)\b", _fold(text))):
            raise ValueError("Укажи срок на завтра и время ЧЧ:ММ")
        if _TIME.search(target):
            raise ValueError("Не включай новое время в название задачи")
        try:
            day = now.date() + timedelta(days=1)
            value = int(datetime.combine(day, datetime.min.time(), tzinfo=now.tzinfo)
                        .replace(hour=int(times[0][0]), minute=int(times[0][1])).timestamp())
        except ValueError:
            raise ValueError("Укажи корректное время") from None
    elif times or re.search(r"\b(?:завтра|послезавтра|сегодня)\b", _fold(text)):
        # Do not silently discard a requested time constraint.
        raise ValueError("Не удалось однозначно определить срок и действие")
    return {"action": field, "value": value, "id": None, "title": target, "partial": True}


def valid_semantic(raw, text, now):
    try:
        semantic_command(raw, text, now)
        return True
    except (ValueError, TypeError, OverflowError):
        return False


def preview(command, rows, now):
    """Rows must already be selected by the authenticated account reader."""
    if command["action"] not in ("done", "priority", "deadline_at", "text"):
        raise ValueError("Недопустимое действие")
    if command["id"] is not None:
        found = [(name, item) for name, item in rows if item.get("id") == command["id"]]
    else:
        found = [(name, item) for name, item in rows if _fold(item.get("text")) == _fold(command["title"])]
        if command.get("partial"):
            # Include partial matches even if an exact match exists: never hide an ambiguity.
            target = _words(command["title"])
            found = [(name, item) for name, item in rows
                     if _contains_words(_words(item.get("text")), target)]
    if len(found) != 1:
        if found:
            candidates = [("№" + str(item.get("id")) + ": " + str(item.get("text") or "")[:100])
                          for _, item in found[:5]]
            raise ValueError("Найдено несколько задач. Укажи номер: " + "; ".join(candidates))
        raise ValueError("Задача не найдена. Уточни название или номер.")
    name, item = found[0]
    rid = item.get("id")
    if type(rid) is not int or rid <= 0 or sum(other.get("id") == rid for _, other in rows) != 1:
        raise ValueError("Номер задачи неоднозначен")
    action, value = command["action"], command["value"]
    if action == "text" and (type(value) is not str or not value.strip()
                              or len(value) > 2000 or any(ord(c) < 32 for c in value)):
        raise ValueError("Некорректный новый текст задачи")
    before = history.state(item, "todo", name)[action]
    def label(v):
        if action == "text":
            return str(v) if v else "(без текста)"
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

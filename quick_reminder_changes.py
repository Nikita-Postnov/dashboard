"""Owner-scoped natural-language reminder changes with preview and revision checks."""
import hashlib
import json
import re
import sqlite3
import quick_operation_registry as registry
from datetime import datetime, timedelta, timezone
from quick_task_changes import _explicit_deadline
import quick_reminder_recurrence as recurrence

MSK = timezone(timedelta(hours=3), "MSK")
_ACTIVE_ACTIONS = registry.REMINDER_ACTIONS
_REPEAT_KINDS = {"every", "weekdays", "weekly", "monthly", "yearly", "multi_weekly"}
_FIELDS = (
    "id", "user_id", "text", "kind", "weekday_time_hhmm", "interval_seconds",
    "next_run_utc_ts", "enabled", "pause_until_utc_ts", "precompleted_due_ts", "escalate_count",
)
_TARGET = r'(?:№\s*(?P<id>[1-9]\d{0,14})|«(?P<title>[^«»\r\n]{1,300})»|"(?P<quoted>[^"\r\n]{1,300})")'
_PATTERNS = (
    ("done", r"(?:отметь|выполни|заверши)\s+напоминание\s+" + _TARGET + r"\s+(?:как\s+)?(?:выполненным|готово)"),
    ("pause_until", r"(?:приостанови|поставь\s+на\s+паузу)\s+напоминание\s+" + _TARGET + r"\s+до\s+(?P<when>.+)"),
    ("pause_until", r"поставь\s+напоминание\s+" + _TARGET + r"\s+на\s+паузу\s+до\s+(?P<when>.+)"),
    ("pause_forever", r"(?:приостанови|поставь\s+на\s+паузу)\s+напоминание\s+" + _TARGET),
    ("pause_forever", r"поставь\s+напоминание\s+" + _TARGET + r"\s+на\s+паузу"),
    ("resume", r"возобнови\s+напоминание\s+" + _TARGET),
    ("resume", r"сними\s+паузу\s+с\s+напоминания\s+" + _TARGET),
    ("resume", r"сними\s+с\s+паузы\s+напоминание\s+" + _TARGET),
    ("skip", r"пропусти\s+(?:следующее\s+)?(?:срабатывание\s+)?напоминани[ея]\s+" + _TARGET),
    ("reschedule", r"перенеси\s+напоминание\s+" + _TARGET + r"\s+на\s+(?P<when>.+)"),
)
_HEAD = re.compile(
    r"^(?:отметь|выполни|заверши|приостанови|поставь|возобнови|сними|"
    r"пропусти|перенеси|удали\w*|удалить)\b.*\bнапоминан",
    re.I,
)
_SEM_HEAD = re.compile(
    r"^(?:(?:пожалуйста|можешь|можете|прошу)\s*[, ]+)*"
    r"(?:отметь|выполни|заверши|приостанови|поставь|возобнови|сними|пропусти|перенеси)\b",
    re.I,
)
_BLOCK = re.compile(
    r"\b(?:все|всех|несколько|каждое|каждого|каждую|удали\w*|удалить|"
    r"создай\w*|создать|добавь\w*|добавить|затем|потом|а\s+также|"
    r"и\s+(?:отметь|выполни|заверши|приостанови|поставь|возобнови|сними|"
    r"пропусти|перенеси|напомни\w*|удали\w*|создай\w*|добавь\w*))\b",
    re.I,
)
_STOP = {
    "о", "об", "обо", "про", "по", "для", "с", "со", "на", "в", "во",
    "к", "ко", "у", "за", "из", "от", "до", "мне", "меня", "моем", "моём",
    "моей", "моему", "напоминание", "напоминания", "напоминанию",
    "напоминанием", "напоминании", "напоминаний", "следующее", "следующего",
    "срабатывание", "срабатывания", "срабатыванию", "срабатыванием", "срабатывании", "срабатываний",
}
_SUFFIXES = tuple(sorted({
    "иями", "ями", "ами", "ого", "его", "ому", "ему", "ыми", "ими",
    "ией", "иям", "иях", "ание", "ение", "ания", "ения", "ании", "ении",
    "ая", "яя", "ое", "ее", "ые", "ие", "ый", "ий", "ой", "ым", "им",
    "ом", "ем", "ах", "ях", "ам", "ям", "ов", "ев", "ей", "ью", "ию",
    "ую", "юю", "ии", "ия", "у", "ю", "а", "я", "о", "е", "ы", "и",
}, key=len, reverse=True))
_WEEKDAYS = {
    "понедельник": 0, "пн": 0, "вторник": 1, "вт": 1,
    "среда": 2, "ср": 2, "четверг": 3, "чт": 3,
    "пятница": 4, "пт": 4, "суббота": 5, "сб": 5,
    "воскресенье": 6, "вс": 6,
}
_TIME = re.compile(
    r"\bв\s*(?P<h1>\d{1,2})(?::(?P<m1>\d{2}))?\s*(?P<s1>утра|дня|вечера)?\b"
    r"|(?<!\d)(?P<h2>\d{1,2}):(?P<m2>\d{2})(?!\d)",
    re.I,
)


class ReminderNotFound(Exception):
    pass


class ReminderConflict(Exception):
    pass


def _fold(value):
    return " ".join(str(value or "").casefold().replace("ё", "е").split())


def _words(value):
    return re.findall(r"[^\W_]+", _fold(value), re.UNICODE)


def _stem(word):
    word = _fold(word)
    if len(word) > 3:
        for suffix in _SUFFIXES:
            if word.endswith(suffix) and len(word) - len(suffix) >= 3:
                return word[:-len(suffix)]
    return word


def _target_terms(value):
    return [_stem(word) for word in _words(value)
            if word not in _STOP and len(_stem(word)) >= 3]


def _contains_words(haystack, needle):
    return bool(needle) and any(
        haystack[index:index + len(needle)] == needle
        for index in range(len(haystack) - len(needle) + 1)
    )


def _parse_when(value, now):
    if not isinstance(value, str) or not value.strip() or len(value) > 160:
        raise ValueError("Укажи дату или день недели")
    text = _fold(value)
    if re.search(r"\b(?:или|либо|примерно|когда-нибудь)\b", text):
        raise ValueError("Срок неоднозначен. Укажи одну дату и время.")
    local_now = now.astimezone(MSK)
    relative = re.search(r"\bчерез\s+(\d{1,3})\s+(минут\w*|час\w*|дн\w*|день\w*|недел\w*)\b", text)
    if relative:
        if _TIME.search(text) or re.search(r"\b(?:завтра|послезавтра|сегодня)\b", text):
            raise ValueError("Указано несколько вариантов срока")
        amount = int(relative.group(1))
        unit = relative.group(2)
        if amount < 1 or amount > 30:
            raise ValueError("Относительный срок должен быть от 1 до 30 единиц")
        delta = (timedelta(minutes=amount) if unit.startswith("мин") else
                 timedelta(hours=amount) if unit.startswith("час") else
                 timedelta(days=amount) if unit.startswith("д") else
                 timedelta(days=amount * 7))
        result = (local_now + delta).replace(second=0, microsecond=0)
        return int(result.timestamp()), result.strftime("%Y-%m-%dT%H:%M")

    date_matches = []
    iso = re.search(r"\b(20\d{2})-(\d{2})-(\d{2})\b", text)
    if iso:
        try:
            date_matches.append(("date", datetime(int(iso.group(1)), int(iso.group(2)), int(iso.group(3))).date()))
        except ValueError:
            raise ValueError("Некорректная дата") from None
    for word, offset in (("послезавтра", 2), ("завтра", 1), ("сегодня", 0)):
        if re.search(r"\b" + word + r"\b", text):
            date_matches.append(("date", local_now.date() + timedelta(days=offset)))
    weekday_patterns = (
        (0, r"понедельник\w*|пн\.?"),
        (1, r"вторник\w*|вт\.?"),
        (2, r"сред(?:а|ы|е|у|ой|ою)|ср\.?"),
        (3, r"четверг\w*|чт\.?"),
        (4, r"пятниц(?:а|ы|е|у|ей|ею)|пт\.?"),
        (5, r"суббот(?:а|ы|е|у|ой|ою)|сб\.?"),
        (6, r"воскресень(?:е|я|ю|ем)|вс\.?"),
    )
    for weekday, pattern in weekday_patterns:
        if re.search(r"\b(?:" + pattern + r")\b", text):
            date_matches.append(("weekday", weekday))
    unique = []
    for item in date_matches:
        if item not in unique:
            unique.append(item)
    if len(unique) != 1:
        raise ValueError("Укажи одну конкретную дату или день недели")

    times = list(_TIME.finditer(text))
    if len(times) > 1:
        raise ValueError("Укажи только одно время")
    if times:
        match = times[0]
        if match.group("h1") is not None:
            hour, minute = int(match.group("h1")), int(match.group("m1") or 0)
            suffix = match.group("s1")
        else:
            hour, minute, suffix = int(match.group("h2")), int(match.group("m2")), None
        if minute > 59:
            raise ValueError("Некорректные минуты")
        if suffix:
            if hour < 1 or hour > 12:
                raise ValueError("Некорректное время")
            if suffix == "утра":
                hour = 0 if hour == 12 else hour
            else:
                hour = 12 if hour == 12 else hour + 12
        if hour > 23:
            raise ValueError("Некорректное время")
    else:
        hour, minute = 9, 0

    kind, date_value = unique[0]
    if kind == "weekday":
        days = (int(date_value) - local_now.weekday()) % 7
        if "следующ" in text and days == 0:
            days = 7
        day = local_now.date() + timedelta(days=days)
    else:
        day = date_value
    result = datetime(day.year, day.month, day.day, hour, minute, tzinfo=MSK)
    if result <= local_now:
        if kind == "weekday":
            result += timedelta(days=7)
        else:
            raise ValueError("Указанное время уже прошло")
    return int(result.timestamp()), result.strftime("%Y-%m-%dT%H:%M")


def _when_tail(text, relation):
    matches = list(re.finditer(r"\b" + relation + r"\s+(.+)$", text, re.I))
    if not matches:
        raise ValueError("Не удалось определить дату напоминания")
    return matches[-1].group(1).strip()



_EDIT_HEAD = re.compile(
    r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*"
    r"(?:переименуй\s+|измени\s+(?:текст|название|время|дату|периодичность|интервал|расписание)\s+)"
    r"(?:(?:все|всех|несколько|мои|моих)\s+)*напоминан\w*\b", re.I
)
_NEW_TEXT = r'(?:«(?P<new_text>[^«»\r\n]{1,2000})»|"(?P<new_quoted>[^"\r\n]{1,2000})"|„(?P<new_lowquote>[^„“\r\n]{1,2000})“)'
_EDIT_PATTERNS = (
    ("set_recurrence", r"измени\s+(?:периодичность|интервал|расписание)\s+напоминания\s+" + _TARGET + r"\s+на\s+(?P<schedule>.+)"),
    ("rename", r"(?:переименуй\s+напоминание|измени\s+(?:текст|название)\s+напоминания)\s+" + _TARGET + r"\s+(?:в|на)\s+" + _NEW_TEXT),
    ("set_time", r"измени\s+время\s+напоминания\s+" + _TARGET + r"\s+на\s+(?P<hour>\d{1,2}):(?P<minute>\d{2})"),
    ("set_date", r"измени\s+дату\s+напоминания\s+" + _TARGET + r"\s+на\s+(?P<day>.+)"),
)
_ABSOLUTE_DATE = r"(?:20\d{2}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.20\d{2}|\d{1,2}\s+[а-яё]+(?:\s+20\d{2}(?:\s+года)?)?)"

def _validate_text(value):
    if (type(value) is not str or not value.strip() or len(value) > 2000
            or any(ord(c) < 32 for c in value)):
        raise ValueError("Укажи новый текст напоминания в кавычках")
    return value.strip()

def _parse_edit(clean, now):
    for action, pattern in _EDIT_PATTERNS:
        match = re.fullmatch(pattern, clean, re.I)
        if not match:
            continue
        args = match.groupdict()
        registry.require_operation("update", "reminder", action)
        if action == "rename":
            value = _validate_text(args.get("new_text") or args.get("new_quoted") or args.get("new_lowquote"))
        elif action == "set_time":
            hour, minute = int(args["hour"]), int(args["minute"])
            if hour > 23 or minute > 59:
                raise ValueError("Укажи корректное время ЧЧ:ММ")
            value = (hour, minute)
        elif action == "set_recurrence":
            value = recurrence.parse_schedule(args["schedule"])
        else:
            value = _fold(args["day"])
            if not re.fullmatch(_ABSOLUTE_DATE + r"|сегодня|завтра|послезавтра", value):
                raise ValueError("Укажи одну конкретную дату")
        return {"action": action, "id": int(args["id"]) if args.get("id") else None,
                "target": args.get("title") or args.get("quoted"), "value": value, "exact": True}
    if _EDIT_HEAD.match(clean):
        raise ValueError("Укажи номер напоминания или точное название и один новый текст, дату, время или расписание.")
    return None


def parse(text, now):
    if not isinstance(text, str) or not 0 < len(text.strip()) <= 1500:
        return None
    clean = text.strip().rstrip(".!?").strip()
    edit = _parse_edit(clean, now)
    if edit is not None:
        return edit
    for action, pattern in _PATTERNS:
        match = re.fullmatch(pattern, clean, re.I)
        if not match:
            continue
        data = match.groupdict()
        target_id = int(data["id"]) if data.get("id") else None
        target = data.get("title") or data.get("quoted")
        value = None
        if action == "pause_until":
            value, _ = _parse_when(data["when"], now)
        elif action == "reschedule":
            exact_date = re.fullmatch(r"(?P<day>" + _ABSOLUTE_DATE + r")\s+в\s+(?P<hour>\d{1,2}):(?P<minute>\d{2})", data["when"], re.I)
            if exact_date:
                value = _explicit_deadline(exact_date.groupdict(), now.astimezone(MSK))
            else:
                # Absolute dates must not fall through to a permissive weekday parser.
                if re.search(r"\b\d{1,2}[.]\d{1,2}[.]20\d{2}\b|\b\d{1,2}\s+[а-яё]+\s+20\d{2}\b", data["when"], re.I):
                    raise ValueError("Укажи одну дату и время")
                value, _ = _parse_when(data["when"], now)
        return {"action": action, "id": target_id, "target": target, "value": value}
    if _HEAD.match(clean) and not semantic_candidate(clean):
        raise ValueError("Укажи номер напоминания (№7) или его название в кавычках и одну команду.")
    return None


def semantic_candidate(text):
    if not isinstance(text, str) or not 0 < len(text) <= 1000:
        return False
    if any(char in text for char in ('№', '«', '»', '"', "\n", "\r", ";")):
        return False
    folded = _fold(text)
    return bool(_SEM_HEAD.match(folded) and re.search(r"\bнапоминан\w*\b", folded)
                and not _BLOCK.search(folded))


def semantic_prompt(text):
    from quick_ai_provider import typed_prompt
    return typed_prompt("reminder", (
        "Разбери ровно одну команду изменения одного существующего напоминания. "
        "Не выполняй действие и не придумывай его. "
        "Допустимые action: done (отметить выполненным), pause_until (приостановить до даты), "
        "pause_forever (бессрочная пауза), resume (возобновить), skip (пропустить одно ближайшее повторение), "
        "reschedule (перенести разовое напоминание). "
        "target — дословный непрерывный фрагмент пользовательской команды, по которому можно найти напоминание; "
        "не включай слово напоминание, командный глагол, дату или время. Не склоняй и не перефразируй. "
        "Если не хватает названия, действие неоднозначно, затрагивается несколько напоминаний "
        "или действие не поддерживается — верни unsupported и пустой target. "
        'Строго JSON с двумя ключами: {"action":"done|pause_until|pause_forever|resume|skip|reschedule|unsupported","target":"..."} . '
        "Команда пользователя: " + json.dumps(text, ensure_ascii=False)
    ))


def semantic_command(raw, text, now):
    if not semantic_candidate(text) or _BLOCK.search(_fold(text)):
        raise ValueError("Нужна одна конкретная команда для одного напоминания")
    data = registry.parse_classifier(raw, target=True)
    action, target = data["action"], data["target"]
    if action == "unsupported" and target == "":
        return None
    if action not in _ACTIVE_ACTIONS or not 1 <= len(target.strip()) <= 300:
        raise ValueError("Недопустимое действие")
    registry.require_operation("update", "reminder", action)
    folded, target = _fold(text), target.strip()
    if _fold(target) not in folded or not _target_terms(target):
        raise ValueError("Название напоминания отсутствует в исходной команде")
    if re.search(r"\b(?:напоминан\w*|выполненн\w*|завершенн\w*|завтра|послезавтра|сегодня)\b", _fold(target)):
        raise ValueError("ИИ включил в название служебные слова или срок")
    pause_verb = bool(re.search(r"\b(?:приостанови|поставь)\b", folded))
    consistent = {
        "done": bool(re.search(r"\b(?:отметь|выполни|заверши)\b", folded)),
        "pause_until": pause_verb and bool(re.search(r"\bдо\b", folded)),
        "pause_forever": pause_verb and not bool(re.search(r"\bдо\b", folded)),
        "resume": bool(re.search(r"\b(?:возобнови|сними)\b", folded)),
        "skip": bool(re.search(r"\bпропусти\b", folded)),
        "reschedule": bool(re.search(r"\bперенеси\b", folded)),
    }[action]
    if not consistent:
        raise ValueError("Действие ИИ не соответствует исходной команде")
    value = None
    if action in ("pause_until", "reschedule"):
        value, _ = _parse_when(_when_tail(text, "до" if action == "pause_until" else "на"), now)
    elif re.search(r"\b(?:завтра|послезавтра|сегодня|понедельник\w*|вторник\w*|сред\w*|четверг\w*|пятниц\w*|суббот\w*|воскресень\w*)\b|\b\d{1,2}:\d{2}\b", folded):
        raise ValueError("Не удалось однозначно определить срок")
    return {"action": action, "id": None, "target": target, "value": value}


def valid_semantic(raw, text, now):
    try:
        semantic_command(raw, text, now)
        return True
    except (ValueError, TypeError, OverflowError):
        return False


def list_for_user(database, uid, enabled_active, enabled_paused):
    conn = sqlite3.connect(database, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            "SELECT " + ",".join(_FIELDS) + " FROM reminders "
            "WHERE user_id=? AND enabled IN (?,?) ORDER BY next_run_utc_ts,id",
            (int(uid), int(enabled_active), int(enabled_paused)),
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def revision(row):
    values = [row.get(field) if hasattr(row, "get") else row[field] for field in _FIELDS]
    raw = json.dumps(values, ensure_ascii=False, separators=(",", ":"), default=str)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _format_ts(value):
    if value is None:
        return "не задано"
    return datetime.fromtimestamp(int(value), MSK).strftime("%d.%m.%Y %H:%M") + " МСК"


def preview(command, rows, now_ts, enabled_active=1, enabled_paused=2):
    action = command.get("action")
    if action not in _ACTIVE_ACTIONS | registry.REMINDER_EXACT_ACTIONS:
        raise ValueError("Недопустимое действие")
    if command.get("id") is not None:
        found = [row for row in rows if row.get("id") == command["id"]]
    elif command.get("exact") is True:
        found = [row for row in rows if _fold(row.get("text")) == _fold(command.get("target"))]
    else:
        terms = _target_terms(command.get("target"))
        if not terms:
            raise ValueError("Уточни название напоминания")
        found = [row for row in rows if _contains_words(
            [_stem(word) for word in _words(row.get("text"))], terms)]
    if len(found) != 1:
        if found:
            choices = ["№" + str(row["id"]) + ": " + str(row.get("text") or "(без текста)")[:100]
                       for row in found[:5]]
            raise ValueError("Найдено несколько напоминаний. Укажи номер: " + "; ".join(choices))
        raise ValueError("Напоминание не найдено. Уточни название или номер.")
    row = found[0]
    rid, kind, enabled = row["id"], row["kind"], int(row["enabled"])
    if type(rid) is not int or rid < 1:
        raise ValueError("Неверный номер напоминания")
    if action in ("pause_until", "pause_forever") and enabled not in (enabled_active, enabled_paused):
        raise ValueError("Это напоминание нельзя приостановить")
    if action == "resume" and enabled != enabled_paused:
        raise ValueError("Напоминание уже активно или недоступно")
    if action in ("done", "skip") and enabled != enabled_active:
        raise ValueError("Сначала возобнови напоминание")
    if action == "skip" and (kind not in _REPEAT_KINDS or (kind == "every" and not row.get("interval_seconds"))):
        raise ValueError("Пропустить можно только поддерживаемое повторяющееся напоминание")
    if action == "done" and kind != "once" and (
        kind not in _REPEAT_KINDS or (kind == "every" and not row.get("interval_seconds"))
    ):
        raise ValueError("Этот тип напоминания нельзя отметить выполненным через ИИ")
    value = command.get("value")
    if action in registry.REMINDER_EXACT_ACTIONS:
        if enabled not in (enabled_active, enabled_paused):
            raise ValueError("Напоминание недоступно для редактирования")
        if action == "rename":
            value = _validate_text(value)
        elif action == "set_recurrence":
            value = recurrence.prepare(value, row, now_ts, enabled_active, enabled_paused)
        else:
            if kind != "once":
                raise ValueError("Изменение даты или времени пока доступно только для разового напоминания")
            local_now = datetime.fromtimestamp(now_ts, MSK)
            old_due = datetime.fromtimestamp(int(row["next_run_utc_ts"]), MSK)
            if action == "set_time":
                hour, minute = value
                args = {"day": old_due.date().isoformat(), "hour": hour, "minute": minute}
            else:
                args = {"day": value, "hour": old_due.hour, "minute": old_due.minute}
            value = _explicit_deadline(args, local_now)
            action = "reschedule"
    if action == "reschedule" and (kind != "once" or enabled not in (enabled_active, enabled_paused)):
        raise ValueError("Перенос времени через ИИ пока поддерживается только для разовых напоминаний")
    if action == "reschedule" and row.get("precompleted_due_ts") is not None and row["precompleted_due_ts"] > now_ts:
        raise ValueError("Сначала отмени предварительную отметку выполнения")
    if action in ("pause_until", "reschedule"):
        if type(value) is not int or value <= now_ts:
            raise ValueError("Новое время должно быть в будущем")
    current_due = int(row["next_run_utc_ts"])
    state = "Приостановлено" if enabled == enabled_paused else "Активно"
    kind_label = "Разовое" if kind == "once" else "Повторяющееся"
    labels = {
        "done": "Отметить выполненным",
        "pause_until": "Приостановить до " + (_format_ts(value) if action == "pause_until" else ""),
        "pause_forever": "Приостановить без срока",
        "resume": "Возобновить",
        "skip": "Пропустить ближайшее срабатывание",
        "reschedule": "Перенести на " + (_format_ts(value) if action == "reschedule" else ""),
        "rename": "Изменить текст",
        "set_recurrence": "Изменить периодичность",
    }
    lines = [
        "Напоминание №" + str(rid) + ": " + str(row.get("text") or "(без текста)"),
        kind_label + "; состояние: " + state,
        "Текущее срабатывание: " + _format_ts(current_due),
        "Действие: " + labels[action],
    ]
    if action == "rename":
        lines.extend(["Было: " + str(row.get("text") or "(без текста)"), "Станет: " + value])
    elif action == "set_recurrence":
        lines.extend(["Было: " + recurrence.describe(row), "Станет: " + recurrence.describe(value),
                      "Ближайшее запланированное срабатывание: " + _format_ts(value["next_run_utc_ts"])])
        if enabled == enabled_paused:
            lines.append("Пауза сохраняется; фактическая отправка зависит от возобновления.")
    elif action == "reschedule":
        lines.extend(["Было: " + _format_ts(current_due), "Станет: " + _format_ts(value)])
    no_change = (
        (action == "set_recurrence" and recurrence.same_schedule(row, value))
        or (action == "rename" and row.get("text") == value)
        or (action == "pause_forever" and enabled == enabled_paused and row.get("pause_until_utc_ts") is None)
        or (action == "pause_until" and enabled == enabled_paused and row.get("pause_until_utc_ts") == value)
        or (action == "reschedule" and current_due == value)
    )
    answer = {"title": "Предпросмотр изменения напоминания", "lines": lines,
              "count": len(lines), "section": "mutation"}
    if no_change:
        answer["lines"].append("Изменение не требуется: это состояние уже установлено.")
        answer["count"] = len(answer["lines"])
        return answer
    answer["change"] = {
        "type": "reminder", "id": rid, "action": action, "value": value,
        "expected_revision": revision(row),
    }
    return answer


def apply(database, uid, change, now_ts, compute_skip, audit,
          enabled_active=1, enabled_paused=2, enabled_disabled=0,
          skip_calendar_kinds=None):
    if not isinstance(change, dict) or set(change) != {
        "type", "id", "action", "value", "expected_revision"
    }:
        raise ValueError("Некорректная команда изменения")
    if change.get("type") != "reminder" or type(change.get("id")) is not int or change["id"] < 1:
        raise ValueError("Некорректный номер напоминания")
    action, value = change.get("action"), change.get("value")
    if type(action) is not str or action not in _ACTIVE_ACTIONS | {"rename", "set_recurrence"}:
        raise ValueError("Недопустимое действие")
    if action == "rename":
        value = _validate_text(value)
    if action in ("pause_until", "reschedule"):
        if type(value) is not int or value <= now_ts:
            raise ValueError("Новое время должно быть в будущем")
    elif action == "set_recurrence":
        recurrence.validate_change(value)
    elif action != "rename" and value is not None:
        raise ValueError("Для этой команды не требуется новое время")
    expected = change.get("expected_revision")
    if not isinstance(expected, str) or not re.fullmatch(r"[a-f0-9]{64}", expected):
        raise ValueError("Не удалось проверить исходную версию напоминания")

    conn = sqlite3.connect(database, timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT " + ",".join(_FIELDS) + " FROM reminders WHERE id=? AND user_id=?",
            (change["id"], int(uid)),
        ).fetchone()
        if row is None:
            raise ReminderNotFound("Напоминание не найдено или недоступно")
        current = dict(row)
        if revision(current) != expected:
            raise ReminderConflict("Напоминание изменилось. Получи новый предпросмотр.")
        kind, enabled = current["kind"], int(current["enabled"])
        due = int(current["next_run_utc_ts"])
        if action in ("done", "pause_until", "pause_forever", "skip", "reschedule", "rename", "set_recurrence"):
            attempt = conn.execute(
                "SELECT 1 FROM reminder_delivery_attempts "
                "WHERE reminder_id=? AND scheduled_ts=? LIMIT 1",
                (change["id"], due),
            ).fetchone()
            if attempt:
                raise ReminderConflict("Отправка уже началась или завершилась. Обнови напоминание.")
        updates, audit_action = {}, action
        if action == "rename":
            if enabled not in (enabled_active, enabled_paused):
                raise ReminderConflict("Напоминание больше недоступно")
            # A generated task reminder inherits its title from the task.
            if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='todo_auto_reminders'").fetchone():
                if conn.execute("SELECT 1 FROM todo_auto_reminders WHERE user_id=? AND reminder_id=?", (int(uid), change["id"])).fetchone():
                    raise ReminderConflict("Измени текст связанной задачи, а не автоматического напоминания")
            updates = {"text": value}
        elif action == "set_recurrence":
            if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='todo_auto_reminders'").fetchone():
                if conn.execute("SELECT 1 FROM todo_auto_reminders WHERE user_id=? AND reminder_id=?", (int(uid), change["id"])).fetchone():
                    raise ReminderConflict("Измени связанную задачу, а не периодичность автоматического напоминания")
            try:
                updates = recurrence.confirm(value, current, now_ts, enabled_active, enabled_paused)
            except ValueError as error:
                raise ReminderConflict(str(error)) from None
            if conn.execute("SELECT 1 FROM reminder_delivery_attempts WHERE reminder_id=? AND scheduled_ts=? LIMIT 1",
                            (change["id"], updates["next_run_utc_ts"])).fetchone():
                raise ReminderConflict("На новое время уже существует запись доставки")
            audit_action = "edit_recurrence"
        elif action in ("pause_until", "pause_forever"):
            if enabled not in (enabled_active, enabled_paused):
                raise ReminderConflict("Напоминание больше нельзя приостановить")
            updates = {"enabled": enabled_paused, "pause_until_utc_ts": value}
            audit_action = "pause"
        elif action == "resume":
            if enabled != enabled_paused:
                raise ReminderConflict("Напоминание уже активно или недоступно")
            updates = {
                "enabled": enabled_active,
                "next_run_utc_ts": max(due, int(now_ts) + 60),
                "pause_until_utc_ts": None,
            }
            audit_action = "resume"
        elif action == "skip":
            if enabled != enabled_active or kind not in _REPEAT_KINDS or (kind == "every" and not current.get("interval_seconds")):
                raise ReminderConflict("Это напоминание нельзя пропустить в текущем состоянии")
            ok, result = compute_skip(kind, current.get("weekday_time_hhmm"),
                                      current.get("interval_seconds"), due)
            if not ok or type(result) is not int or result <= due:
                raise ReminderConflict("Не удалось безопасно вычислить следующее срабатывание")
            updates = {"next_run_utc_ts": result, "enabled": enabled_active,
                       "precompleted_due_ts": None}
        elif action == "done":
            if enabled != enabled_active:
                raise ReminderConflict("Сначала возобнови напоминание")
            if kind != "once" and (
                kind not in _REPEAT_KINDS or (kind == "every" and not current.get("interval_seconds"))
            ):
                raise ReminderConflict("Этот тип напоминания нельзя отметить выполненным")
            if kind == "once":
                updates = {"enabled": enabled_disabled, "escalate_count": 0,
                           "precompleted_due_ts": None}
            else:
                interval = current.get("interval_seconds")
                if kind == "every" and interval:
                    next_due = int(now_ts) + int(interval)
                elif kind in (_REPEAT_KINDS - {"every"} if skip_calendar_kinds is None else skip_calendar_kinds) and due > now_ts:
                    next_due = due
                else:
                    ok, result = compute_skip(kind, current.get("weekday_time_hhmm"),
                                              interval, due)
                    if not ok or type(result) is not int or result <= due:
                        raise ReminderConflict("Не удалось вычислить следующее срабатывание")
                    next_due = result
                updates = {"next_run_utc_ts": next_due, "enabled": enabled_active,
                           "escalate_count": 0, "precompleted_due_ts": None}
        elif action == "reschedule":
            if kind != "once" or enabled not in (enabled_active, enabled_paused):
                raise ReminderConflict("Перенос через ИИ доступен только для разового напоминания")
            if current.get("precompleted_due_ts") is not None and current["precompleted_due_ts"] > now_ts:
                raise ReminderConflict("Сначала отмени предварительную отметку выполнения")
            if conn.execute("SELECT 1 FROM reminder_delivery_attempts WHERE reminder_id=? AND scheduled_ts=? LIMIT 1",
                            (change["id"], value)).fetchone():
                raise ReminderConflict("На новое время уже существует запись доставки")
            updates = {"next_run_utc_ts": value, "precompleted_due_ts": None}
            audit_action = "edit"
        tagged = audit.tag(conn, change["id"], audit_action, "dashboard", int(uid))
        assignments = ", ".join(column + "=?" for column in updates)
        params = list(updates.values()) + [change["id"], int(uid)]
        cur = conn.execute(
            "UPDATE reminders SET " + assignments + " WHERE id=? AND user_id=?",
            params,
        )
        audit.clear(conn, change["id"], tagged)
        if cur.rowcount != 1:
            raise ReminderConflict("Напоминание изменилось во время подтверждения")
        if action == "done":
            import reminder_tg_cleanup
            reminder_tg_cleanup.stage(conn, change["id"])
        conn.commit()
        return {"ok": True, "action": action, "id": change["id"],
                "next_run_utc_ts": updates.get("next_run_utc_ts", due),
                "enabled": updates.get("enabled", enabled),
                "cleanup": action == "done"}
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()

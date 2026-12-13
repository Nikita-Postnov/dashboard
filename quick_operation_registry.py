"""Static allowlist for QuickAdd AI; metadata only, never dispatches or writes."""
import json
from dataclasses import dataclass
from types import MappingProxyType

READ_DESCRIPTIONS = MappingProxyType({
    "tasks_today": "Все невыполненные задачи со сроком сегодня",
    "tasks_tomorrow": "Все невыполненные задачи со сроком завтра",
    "tasks_overdue": "Все невыполненные задачи с истёкшим сроком",
    "tasks_open": "Все невыполненные задачи, включая задачи без срока",
    "tasks_high": "Все невыполненные задачи высокой важности",
    "reminders_today": "Активные напоминания, ближайшее срабатывание сегодня",
    "reminders_upcoming": "Все активные напоминания с будущим или текущим временем ближайшего срабатывания, без ограничения календарным днем",
    "reminders_tomorrow": "Активные напоминания, ближайшее срабатывание завтра",
    "expenses_month": "Все расходы за текущий календарный месяц",
    "expenses_previous": "Все расходы за предыдущий календарный месяц",
})

TASK_ACTIONS = MappingProxyType({
    "complete": ("done", True), "reopen": ("done", False),
    "high": ("priority", "high"), "normal": ("priority", "normal"),
    "low": ("priority", "low"), "tomorrow": ("deadline_at", None),
})

# Exact-only commands are not advertised to the semantic classifier.
TASK_EXACT_ACTIONS = MappingProxyType({
    "rename": "text", "set_deadline": "deadline_at", "clear_deadline": "deadline_at",
})

REMINDER_EXACT_ACTIONS = frozenset({"rename", "set_time", "set_date", "set_recurrence"})

COLLEAGUE_EXACT_ACTIONS = frozenset({'name', 'position', 'contact', 'notes', 'pinned'})

EXPENSE_EXACT_ACTIONS = frozenset({'amount', 'category', 'day', 'note'})

NOTE_EXACT_ACTIONS = frozenset({'note_text', 'note_tags_add', 'note_tags_remove', 'note_pinned'})

REMINDER_ACTIONS = frozenset({"done", "pause_until", "pause_forever", "resume", "skip", "reschedule"})
CREATE_TYPES = frozenset({"reminder", "todo", "note", "shop", "expense", "colleague"})

@dataclass(frozen=True)
class Operation:
    mode: str
    domain: str
    action: str
    requires_confirmation: bool
    requires_revision: bool
    enabled: bool = True

def _operations():
    for action in READ_DESCRIPTIONS:
        yield Operation("read", action.split("_", 1)[0], action, False, False)
    for action in (*TASK_ACTIONS, *TASK_EXACT_ACTIONS):
        yield Operation("update", "todo", action, True, True)
    for action in REMINDER_ACTIONS | REMINDER_EXACT_ACTIONS:
        yield Operation("update", "reminder", action, True, True)
    for action in COLLEAGUE_EXACT_ACTIONS:
        yield Operation("update", "colleague", action, True, True)
    for action in EXPENSE_EXACT_ACTIONS:
        yield Operation("update", "expense", action, True, True)
    for action in NOTE_EXACT_ACTIONS:
        yield Operation("update", "note", action, True, True)
    for domain in CREATE_TYPES:
        yield Operation("create", domain, "create", True, False)
    for domain in CREATE_TYPES:
        yield Operation("delete", domain, "delete", True, True, domain in ("colleague", "expense", "note", "todo", "reminder"))
    yield Operation("restore", "colleague", "restore", True, True)
    yield Operation("restore", "expense", "restore", True, True)
    yield Operation("restore", "note", "restore", True, True)
    yield Operation("restore", "todo", "restore", True, True)
    yield Operation("restore", "reminder", "restore", True, True)
    yield Operation("delete", "shared_item", "delete", True, True)
    yield Operation("restore", "shared_item", "restore", True, True)

OPERATIONS = MappingProxyType({
    (op.mode, op.domain, op.action): op for op in _operations()
})

def require_operation(mode, domain, action):
    if any(type(value) is not str for value in (mode, domain, action)):
        raise ValueError("Некорректная операция")
    op = OPERATIONS.get((mode, domain, action))
    if op is None or not op.enabled:
        raise ValueError("Операция не поддерживается")
    return op

def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Повторяющийся ключ JSON")
        result[key] = value
    return result

def _reject_constant(value):
    raise ValueError("Недопустимая константа JSON")

def parse_classifier(raw, *, target=False):
    """Strict common response schema; domain validators still check original intent."""
    if not isinstance(raw, str) or not 0 < len(raw) <= 2000:
        raise ValueError("Некорректный ответ ИИ")
    try:
        data = json.loads(raw, object_pairs_hook=_unique_object,
                          parse_constant=_reject_constant)
    except (ValueError, TypeError, RecursionError):
        raise ValueError("Некорректный JSON ИИ") from None
    expected = {"action", "target"} if target else {"action"}
    if not isinstance(data, dict) or set(data) != expected:
        raise ValueError("Некорректная схема ИИ")
    if any(type(value) is not str for value in data.values()):
        raise ValueError("Некорректный тип параметра ИИ")
    if target and data["action"] == "unsupported" and data["target"] != "":
        raise ValueError("Неоднозначный отказ ИИ")
    return data


# Creation is a draft only; no API endpoint or record identifier is accepted.
_CREATE_FIELDS = frozenset({"type", "text", "when", "amount", "category",
                            "needs_review", "review_reason", "alternatives"})
MAX_CREATE_ITEMS = 10

def parse_creation(raw):
    """Validate an entire draft atomically, before legacy normalization."""
    import math
    if not isinstance(raw, str) or not 0 < len(raw) <= 65536:
        raise ValueError("Некорректный ответ ИИ")
    raw = raw.strip()
    # Preserve compatibility with a single fenced JSON response.
    if raw.startswith("```json\n") and raw.endswith("\n```"):
        raw = raw[8:-4].strip()
    elif raw.startswith("```\n") and raw.endswith("\n```"):
        raw = raw[4:-4].strip()
    try:
        data = json.loads(raw, object_pairs_hook=_unique_object,
                          parse_constant=_reject_constant)
    except (ValueError, TypeError, RecursionError) as exc:
        raise ValueError("Некорректный JSON черновика") from None
    if not isinstance(data, dict) or set(data) != {"items"}:
        raise ValueError("Некорректная схема черновика")
    items = data["items"]
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_CREATE_ITEMS:
        raise ValueError("Некорректное количество записей")
    for item in items:
        if not isinstance(item, dict) or not {"type", "text"} <= item.keys() or not item.keys() <= _CREATE_FIELDS:
            raise ValueError("Некорректные поля черновика")
        require_operation("create", item["type"], "create")
        text = item["text"]
        if type(text) is not str or not 1 <= len(text.strip()) <= 2000:
            raise ValueError("Некорректный текст записи")
        for field, limit in (("when", 64), ("category", 64), ("review_reason", 180)):
            value = item.get(field)
            if value is not None and (type(value) is not str or len(value) > limit):
                raise ValueError("Некорректное поле " + field)
        amount = item.get("amount")
        if amount is not None:
            if type(amount) is str:
                if len(amount) > 32:
                    raise ValueError("Некорректная сумма")
            elif type(amount) not in (int, float):
                raise ValueError("Некорректная сумма")
            elif not -1e12 < amount < 1e12 or not math.isfinite(amount):
                raise ValueError("Некорректная сумма")
        if "needs_review" in item and type(item["needs_review"]) is not bool:
            raise ValueError("Некорректный флаг проверки")
        if "alternatives" in item:
            alternatives = item["alternatives"]
            if not isinstance(alternatives, list) or len(alternatives) > 2:
                raise ValueError("Некорректные альтернативы")
            for alternative in alternatives:
                require_operation("create", alternative, "create")
    return data

def valid_creation(raw):
    try:
        parse_creation(raw)
        return True
    except (ValueError, TypeError, OverflowError):
        return False

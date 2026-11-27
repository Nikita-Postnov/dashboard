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
    "reminders_tomorrow": "Активные напоминания, ближайшее срабатывание завтра",
    "expenses_month": "Все расходы за текущий календарный месяц",
    "expenses_previous": "Все расходы за предыдущий календарный месяц",
})

TASK_ACTIONS = MappingProxyType({
    "complete": ("done", True), "reopen": ("done", False),
    "high": ("priority", "high"), "normal": ("priority", "normal"),
    "low": ("priority", "low"), "tomorrow": ("deadline_at", None),
})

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
    for action in TASK_ACTIONS:
        yield Operation("update", "todo", action, True, True)
    for action in REMINDER_ACTIONS:
        yield Operation("update", "reminder", action, True, True)
    for domain in CREATE_TYPES:
        yield Operation("create", domain, "create", True, False)
    for domain in CREATE_TYPES:
        yield Operation("delete", domain, "delete", True, True, False)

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

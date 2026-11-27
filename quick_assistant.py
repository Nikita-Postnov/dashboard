"""Read-only natural-language commands for the MiniApp capture window.

No external model, no writes, no arbitrary SQL or dynamic API dispatch.
All readers must be account-scoped by the caller.
"""
import re
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation

# Only actions with an implemented reader can be routed.
READ_ACTIONS = {
    "tasks_today": r"(?:какие (?:у меня )?задачи(?: у меня)? на сегодня|что (?:мне )?нужно сделать сегодня|покажи (?:мои )?задачи на сегодня)",
    "tasks_overdue": r"(?:покажи (?:все )?(?:мои )?просроченные задачи|какие (?:у меня )?задачи просрочены|какие (?:у меня )?просроченные задачи)",
    "tasks_open": r"(?:покажи (?:все )?(?:мои )?невыполненные задачи|сколько (?:у меня )?невыполненных задач|какие (?:у меня )?невыполненные задачи)",
    "reminders_today": r"(?:какие (?:у меня )?напоминания(?: у меня)? на сегодня|покажи (?:мои )?напоминания на сегодня|что (?:у меня )?запланировано на сегодня)",
    "expenses_month": r"(?:сколько (?:я )?потратил(?:а)?(?: денег)? (?:за|в) (?:этот|текущий) месяц|сколько (?:я )?потратил(?:а)? за месяц|покажи (?:мои )?расходы за (?:этот |текущий )?месяц)",
    "expenses_previous": r"(?:сколько (?:я )?потратил(?:а)?(?: денег)? (?:за|в) прошлый месяц|покажи (?:мои )?расходы за прошлый месяц)",
}
MAX_ROWS = 20


def classify(text):
    if not isinstance(text, str) or len(text) > 3000:
        return None
    query = " ".join(text.casefold().replace("ё", "е").split()).rstrip("?! .")
    for action, pattern in READ_ACTIONS.items():
        if re.fullmatch(pattern, query):
            return action
    return None


def owned_tasks(data, uid, admin_uid):
    """Extract one account's rows from one snapshot without migration or writes."""
    if type(uid) is not int or uid <= 0:
        raise ValueError("Нет пользователя")
    if isinstance(data, list):
        return [item for item in data if isinstance(item, dict)] if uid == admin_uid else []
    if not isinstance(data, dict):
        raise ValueError("Не удалось прочитать задачи")
    own = data.get(str(uid), {})
    if not isinstance(own, dict):
        raise ValueError("Некорректный список задач")
    rows = [item for values in own.values() if isinstance(values, list)
            for item in values if isinstance(item, dict)]
    if uid == admin_uid:
        seen = {(str(item.get("text")), str(item.get("created_at"))) for item in rows}
        for values in data.values():
            if isinstance(values, list):
                for item in values:
                    if not isinstance(item, dict):
                        continue
                    key = (str(item.get("text")), str(item.get("created_at")))
                    if key not in seen:
                        rows.append(item)
                        seen.add(key)
    return rows


def _timestamp(value, tz):
    if type(value) is not int or not 946684800 <= value <= 4102444800:
        return None
    return datetime.fromtimestamp(value, tz)


def _label(item):
    return " ".join(str(item.get("text") or "(без текста)").split())[:180]


def _result(title, rows, section):
    return {"title": title, "lines": rows[:MAX_ROWS], "count": len(rows), "section": section}


def answer(action, now, *, tasks=None, reminders=None, expenses=None):
    """Return display-only data; unknown actions and invalid readers fail closed."""
    if action not in READ_ACTIONS:
        raise ValueError("Неизвестная команда")
    if action.startswith("tasks_"):
        if not isinstance(tasks, list):
            raise ValueError("Не удалось прочитать задачи")
        selected = []
        for item in tasks:
            if not isinstance(item, dict) or item.get("done"):
                continue
            due = _timestamp(item.get("deadline_at"), now.tzinfo)
            if action == "tasks_today" and (due is None or due.date() != now.date()):
                continue
            if action == "tasks_overdue" and (due is None or due >= now):
                continue
            selected.append((due, item))
        selected.sort(key=lambda pair: (pair[0] is None, pair[0] or now, pair[1].get("priority") != "high"))
        rows = [(_label(item) + (" — " + due.strftime("%d.%m %H:%M") if due else "")) for due, item in selected]
        title = {"tasks_today": "Задачи со сроком сегодня", "tasks_overdue": "Просроченные задачи", "tasks_open": "Невыполненные задачи"}[action]
        return _result(title, rows, "todos")
    if action == "reminders_today":
        if not isinstance(reminders, list):
            raise ValueError("Не удалось прочитать напоминания")
        selected = []
        for item in reminders:
            if not isinstance(item, dict) or item.get("status") != "active":
                continue
            due = _timestamp(item.get("next_run_utc_ts"), now.tzinfo)
            if due is not None and due.date() == now.date():
                selected.append((due, item))
        selected.sort(key=lambda pair: pair[0])
        return _result("Активные напоминания на сегодня", [due.strftime("%H:%M") + " — " + _label(item) for due, item in selected], "reminders")
    if not isinstance(expenses, dict) or expenses.get("ok") is not True:
        raise ValueError("Не удалось прочитать расходы")
    expected = now.date().replace(day=1)
    if action == "expenses_previous":
        expected = (expected - timedelta(days=1)).replace(day=1)
    if expenses.get("month") != expected.strftime("%Y-%m"):
        raise ValueError("Получен другой месяц расходов")
    def money(value):
        try:
            result = Decimal(str(value))
            if not result.is_finite():
                raise ValueError
            return f"{result:,.2f}".replace(",", " ").replace(".", ",") + " ₽"
        except (InvalidOperation, ValueError):
            raise ValueError("Некорректная сумма расходов") from None
    lines = ["Всего: " + money(expenses["total"])]
    for category in expenses.get("categories", []):
        lines.append(str(category["title"])[:100] + ": " + money(category["total"]))
    return _result("Расходы — " + expected.strftime("%m.%Y"), lines, "expenses")

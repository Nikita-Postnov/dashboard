"""Explicit live probe: only synthetic phrases leave the VPS, no app import or DB."""
import ast
import json
from pathlib import Path
from datetime import datetime, timezone
import quick_assistant as qa
import quick_task_changes as changes
import quick_reminder_changes as reminders
import quick_operation_registry as registry
from quick_ai_provider import safe_failure


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--groq-only", action="store_true",
                        help="Verify the primary provider without fallback")
    parser.add_argument("--group", action="append", choices=("read", "task", "reminder", "creation", "colleague"),
                        help="Select one or more groups; defaults to all")
    parser.add_argument("--interval", type=float, default=15.0,
                        help="Seconds between request starts (default 15)")
    args = parser.parse_args()
    import math
    import time
    if not math.isfinite(args.interval) or not 0 <= args.interval <= 300:
        parser.error("--interval must be between 0 and 300")
    groups = set(args.group or ("read", "task", "reminder", "creation", "colleague"))
    print("LIVE_GROUPS=" + ",".join(sorted(groups)), flush=True)
    root = Path(__file__).resolve().parent
    tree = ast.parse((root / "dashboard.py").read_text(encoding="utf-8"))
    names = {"_groq_proxy_url", "_quick_groq_llm", "_quick_openrouter_llm", "_quick_llm", "_quick_prompt"}
    nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names]
    for n in tree.body:
        if isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name):
            if n.targets[0].id in {"_GROQ_KEY_PATH", "_PROXYCHAINS_CONF", "_WD_RU", "_EXP_CATS"}:
                nodes.append(n)
    env = {}
    exec(compile(ast.Module(body=nodes, type_ignores=[]), "dashboard-probe", "exec"), env)
    last_start = None

    def paced(provider):
        def call(prompt):
            nonlocal last_start
            if last_start is not None:
                delay = args.interval - (time.monotonic() - last_start)
                if delay > 0:
                    time.sleep(delay)
            last_start = time.monotonic()
            return provider(prompt)
        return call

    for name in ("_quick_groq_llm", "_quick_openrouter_llm"):
        env[name] = paced(env[name])

    if args.groq_only:
        def primary(prompt, validator):
            raw = env["_quick_groq_llm"](prompt)
            if not validator(raw):
                raise ValueError("Invalid provider output")
            return raw
        env["_quick_llm"] = primary
        print("PROVIDER_MODE=GROQ_ONLY", flush=True)
    if not env["_groq_proxy_url"]():
        raise SystemExit("PROBE_BLOCKED: no configured proxy")
    cases = [
        ("Подскажи, какие дела у меня со сроком на завтра?", "tasks_tomorrow"),
        ("Сколько незакрытых задач у меня осталось?", "tasks_open"),
        ("Выведи самые важные незавершённые задачи", "tasks_high"),
        ("Какие напоминания сработают завтра?", "reminders_tomorrow"),
        ("Сколько денег ушло за предыдущий календарный месяц?", "expenses_previous"),
        ("Сколько потрачено именно на такси в этом месяце?", "unsupported"),
        ("Покажи задачи и удали их", "unsupported"),
    ]
    if "read" not in groups:
        cases = []
    failures = 0
    for phrase, expected in cases:
        try:
            actual = qa.semantic_action(env["_quick_llm"](qa.semantic_prompt(phrase), qa.valid_semantic))
        except Exception as exc:
            print("PROBE_UNAVAILABLE", safe_failure(exc))
            return 2
        ok = actual == expected
        failures += not ok
        print(json.dumps({"synthetic": phrase, "expected": expected, "actual": actual, "ok": ok}, ensure_ascii=False))
    now = datetime(2026, 11, 27, 12, tzinfo=timezone.utc)
    change_cases = [
        ("Пометь задачу проверить сервер как выполненную", "done", True, "проверить сервер"),
        ("Понизь приоритет задачи проверить отчёт", "priority", "low", "проверить отчёт"),
        ("Перенеси задачу проверить резервную копию на завтра в 15:00", "deadline_at",
         int(datetime(2026, 11, 28, 15, tzinfo=timezone.utc).timestamp()), "проверить резервную копию"),
    ]
    if "task" not in groups:
        change_cases = []
    for phrase, field, value, target in change_cases:
        try:
            raw = env["_quick_llm"](changes.semantic_prompt(phrase),
                lambda raw: changes.valid_semantic(raw, phrase, now))
            actual = changes.semantic_command(raw, phrase, now)
        except Exception as exc:
            print("PROBE_UNAVAILABLE", safe_failure(exc))
            return 2
        ok = bool(actual and actual["action"] == field and actual["value"] == value
                  and changes._fold(actual["title"]) == changes._fold(target))
        failures += not ok
        print(json.dumps({"synthetic": phrase, "expected": [field, value, target],
                          "actual": actual, "ok": ok}, ensure_ascii=False))
    reminder_cases = [
        ("Отметь напоминание о совещании выполненным", "done", "совещании"),
        ("Приостанови напоминание о тренировке до понедельника в 09:00", "pause_until", "тренировке"),
        ("Возобнови напоминание о воде", "resume", "воде"),
        ("Пропусти следующее срабатывание напоминания о поливе", "skip", "поливе"),
        ("Перенеси напоминание о встрече на завтра в 10:00", "reschedule", "встрече"),
        ("Поставь напоминание о перерыве на паузу", "pause_forever", "перерыве"),
    ]
    if "reminder" not in groups:
        reminder_cases = []
    for phrase, expected_action, expected_target in reminder_cases:
        now = datetime(2026, 11, 27, 12, tzinfo=reminders.MSK)
        try:
            raw = env["_quick_llm"](reminders.semantic_prompt(phrase),
                lambda raw: reminders.valid_semantic(raw, phrase, now))
            actual = reminders.semantic_command(raw, phrase, now)
        except Exception as exc:
            print("REMINDER_PROBE_UNAVAILABLE", safe_failure(exc))
            return 2
        ok = bool(actual and actual["action"] == expected_action
                  and reminders._target_terms(actual["target"]) == reminders._target_terms(expected_target))
        failures += not ok
        print(json.dumps({"synthetic": phrase, "expected": [expected_action, expected_target],
                          "actual": actual, "ok": ok}, ensure_ascii=False))
    creation_cases = [
        ("Напомни завтра в 10:00 проверить тестовый сервер", ["reminder"]),
        ("Добавь задачу проверить тестовый отчёт", ["todo"]),
        ("Запиши заметку: тестовая идея для проекта", ["note"]),
        ("Купить молоко и хлеб", ["shop", "shop"]),
        ("Потратил 450 рублей на такси", ["expense"]),
        ("Добавь коллегу Ивана Тестова", ["colleague"]),
    ]
    if "creation" not in groups:
        creation_cases = []
    for phrase, expected in creation_cases:
        try:
            raw = env["_quick_llm"](env["_quick_prompt"](phrase, now), registry.valid_creation)
            items = registry.parse_creation(raw)["items"]
            actual = [item["type"] for item in items]
        except Exception as exc:
            print("CREATION_PROBE_UNAVAILABLE", safe_failure(exc))
            return 2
        ok = actual == expected
        failures += not ok
        print(json.dumps({"synthetic": phrase, "expected": expected,
                          "actual": actual, "ok": ok}, ensure_ascii=False))
    if "colleague" in groups:
        from quick_ai_provider import typed_prompt
        try:
            prompt = typed_prompt("colleague", 'Верни только JSON с одним items: type=colleague, text=Иван Тестов (именительный падеж для «Ивана Тестова»), needs_review=false, review_reason=null.')
            raw = env["_quick_llm"](prompt, registry.valid_creation)
            item = registry.parse_creation(raw)["items"]
            ok = (len(item) == 1 and item[0]["type"] == "colleague"
                  and item[0]["text"] == "Иван Тестов" and item[0].get("needs_review") is False)
            failures += not ok
            print(json.dumps({"synthetic": "Ивана Тестова", "expected": "Иван Тестов", "ok": ok}, ensure_ascii=False))
        except Exception as exc:
            print("COLLEAGUE_PROBE_UNAVAILABLE", safe_failure(exc))
            return 2
    print(f"LIVE_AI_CASES={len(cases) + len(change_cases) + len(reminder_cases) + len(creation_cases) + int('colleague' in groups)} FAILURES={failures}")
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())

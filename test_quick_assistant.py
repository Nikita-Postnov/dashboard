import unittest
from datetime import datetime, timezone

import quick_assistant as qa


class QuickAssistantTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 11, 27, 12, tzinfo=timezone.utc)

    def test_routes(self):
        for phrase, expected in [
            ("Какие задачи у меня на сегодня?", "tasks_today"),
            ("Какие задачи у меня на завтра?", "tasks_tomorrow"),
            ("Покажи задачи высокой важности", "tasks_high"),
            ("Какие напоминания на завтра?", "reminders_tomorrow"),
            ("покажи какие у меня ближайшие напоминания", "reminders_upcoming"),
            ("Какие у меня предстоящие напоминания?", "reminders_upcoming"),
            ("Покажи мои ближайшие напоминания", "reminders_upcoming"),
            ("Что мне нужно сделать сегодня?", "tasks_today"),
            ("Покажи просроченные задачи", "tasks_overdue"),
            ("Сколько у меня невыполненных задач?", "tasks_open"),
            ("Какие у меня напоминания на сегодня?", "reminders_today"),
            ("Сколько я потратил за месяц?", "expenses_month"),
            ("Сколько я потратил за прошлый месяц?", "expenses_previous"),
        ]:
            self.assertEqual(qa.classify(phrase), expected)

    def test_creates_and_mixed_commands_not_queries(self):
        for phrase in [
            "Запиши заметку: какие задачи у меня на сегодня",
            "Напомни завтра посмотреть просроченные задачи",
            "Покажи просроченные задачи и удали их",
            "Добавь коллегу Егора Степанова",
            "Сколько я потратил за месяц? Купи хлеб",
        ]:
            self.assertIsNone(qa.classify(phrase))

    def test_deadlines_and_completed(self):
        morning = int(self.now.replace(hour=9).timestamp())
        evening = int(self.now.replace(hour=18).timestamp())
        tasks = [
            {"text": "Первое", "deadline_at": morning},
            {"text": "Второе", "deadline_at": evening},
            {"text": "Без срока"},
            {"text": "Готово", "done": True, "deadline_at": morning},
        ]
        self.assertEqual(qa.answer("tasks_today", self.now, tasks=tasks)["count"], 2)
        self.assertEqual(qa.answer("tasks_overdue", self.now, tasks=tasks)["count"], 1)
        self.assertEqual(qa.answer("tasks_open", self.now, tasks=tasks)["count"], 3)
        self.assertIn("Первое", qa.answer("tasks_overdue", self.now, tasks=tasks)["lines"][0])

    def test_reminders_active_today_only(self):
        stamp = int(self.now.timestamp())
        rows = [{"text": "Да", "status": "active", "next_run_utc_ts": stamp},
                {"text": "Нет", "status": "paused", "next_run_utc_ts": stamp},
                {"text": "Завтра", "status": "active", "next_run_utc_ts": stamp + 86400}]
        self.assertEqual(qa.answer("reminders_today", self.now, reminders=rows)["lines"], ["12:00 — Да"])

    def test_upcoming_reminders_future_sorted_read_only(self):
        import copy
        stamp = int(self.now.timestamp())
        rows = [{"text":"Завтра","status":"active","next_run_utc_ts":stamp+86400},
                {"text":"Просрочено","status":"active","next_run_utc_ts":stamp-1},
                {"text":"Позже","status":"active","next_run_utc_ts":stamp+3600},
                {"text":"Пауза","status":"paused","next_run_utc_ts":stamp+1},
                {"text":"Без срока","status":"active","next_run_utc_ts":None},
                {"text":"Сейчас","status":"active","next_run_utc_ts":stamp}]
        before = copy.deepcopy(rows)
        result = qa.answer("reminders_upcoming",self.now,reminders=rows)
        self.assertEqual(result["lines"],["27.11.2026 12:00 — Сейчас","27.11.2026 13:00 — Позже","28.11.2026 12:00 — Завтра"])
        self.assertEqual(result["count"],3)
        self.assertEqual(result["section"],"reminders")
        self.assertEqual(rows,before)
        self.assertEqual(qa.semantic_action('{"action":"reminders_upcoming"}'),"reminders_upcoming")
        self.assertIsNone(qa.classify("Покажи ближайшие напоминания и удали их"))
        self.assertIsNone(qa.classify("Покажи ближайшие напоминания про воду"))
        self.assertEqual(qa.answer("reminders_upcoming",self.now,reminders=[])["count"],0)

    def test_expenses_use_stored_total_and_validate_month(self):
        data = {"ok": True, "month": "2026-11", "total": 1234.56,
                "categories": [{"title": "Транспорт", "total": 10}]}
        self.assertEqual(qa.answer("expenses_month", self.now, expenses=data)["lines"][0], "Всего: 1 234,56 ₽")
        with self.assertRaises(ValueError):
            qa.answer("expenses_previous", self.now, expenses=data)
        with self.assertRaises(ValueError):
            qa.answer("expenses_month", self.now, expenses=dict(data, total="NaN"))

    def test_owner_isolation_and_legacy_data(self):
        data = {"10": {"default": [{"text": "owner"}]},
                "20": {"default": [{"text": "guest"}]},
                "legacy": [{"text": "old"}]}
        self.assertEqual(qa.owned_tasks(data, 20, 10), [{"text": "guest"}])
        self.assertEqual(qa.owned_tasks(data, 30, 10), [])
        self.assertEqual(qa.owned_tasks(data, 10, 10), [{"text": "owner"}, {"text": "old"}])
        self.assertEqual(qa.owned_tasks([{"text": "legacy"}], 20, 10), [])
        with self.assertRaises(ValueError):
            qa.owned_tasks(data, None, 10)

    def test_semantic_gate_and_mixed_commands(self):
        self.assertTrue(qa.semantic_candidate("Подскажи, какие дела надо выполнить завтра"))
        self.assertTrue(qa.semantic_candidate("Сколько было расходов за прошлый месяц"))
        self.assertFalse(qa.semantic_candidate("Напомни завтра проверить задачи"))
        self.assertFalse(qa.semantic_candidate("Добавь коллегу"))
        self.assertFalse(qa.semantic_candidate("Запиши заметку: какие задачи на сегодня"))
        self.assertTrue(qa.mixed_query("Покажи просроченные задачи и удали их"))
        self.assertFalse(qa.mixed_query("Какие задачи нужно выполнить завтра"))

    def test_strict_model_response(self):
        self.assertEqual(qa.semantic_action('{"action":"tasks_tomorrow"}'), "tasks_tomorrow")
        self.assertEqual(qa.semantic_action('{"action":"unsupported"}'), "unsupported")
        for raw in ('{"action":"delete_all"}', '{"action":"tasks_open","id":7}',
                    '{"action":["tasks_open"]}', '[]', '{"action":null}', 'not json'):
            self.assertFalse(qa.valid_semantic(raw))
        self.assertIn("unsupported", qa.semantic_prompt("Сколько потратил на такси за месяц?"))

    def test_provider_fallback_uses_supplied_validator(self):
        import ast
        from pathlib import Path
        source = Path(__file__).with_name("dashboard.py").read_text(encoding="utf-8")
        node = next(n for n in ast.parse(source).body if isinstance(n, ast.FunctionDef) and n.name == "_quick_llm")
        calls = []
        def first(prompt):
            calls.append("first")
            return '{"action":"delete_all"}'
        def second(prompt):
            calls.append("second")
            return '{"action":"tasks_open"}'
        env = {"_quick_groq_llm": first, "_quick_openrouter_llm": second,
               "_quick_valid_json": lambda raw: False}
        exec(compile(ast.Module(body=[node], type_ignores=[]), "dashboard.py", "exec"), env)
        self.assertEqual(qa.semantic_action(env["_quick_llm"]("synthetic", qa.valid_semantic)), "tasks_open")
        self.assertEqual(calls, ["first", "second"])

    def test_tomorrow_and_priority(self):
        stamp = int(self.now.timestamp()) + 86400
        tasks = [{"text": "Завтра", "deadline_at": stamp, "priority": "high"},
                 {"text": "Сегодня", "deadline_at": int(self.now.timestamp())},
                 {"text": "Готово", "done": True, "priority": "high"}]
        self.assertEqual(qa.answer("tasks_tomorrow", self.now, tasks=tasks)["count"], 1)
        self.assertEqual(qa.answer("tasks_high", self.now, tasks=tasks)["count"], 1)
        rows = [{"text": "Завтра", "status": "active", "next_run_utc_ts": stamp}]
        self.assertEqual(qa.answer("reminders_tomorrow", self.now, reminders=rows)["lines"], ["12:00 — Завтра"])

    def test_limits_and_fail_closed(self):
        result = qa.answer("tasks_open", self.now, tasks=[{"text": "x"} for _ in range(25)])
        self.assertEqual(result["count"], 25)
        self.assertEqual(len(result["lines"]), 20)
        with self.assertRaises(ValueError):
            qa.answer("delete_all", self.now)
        with self.assertRaises(ValueError):
            qa.answer("tasks_open", self.now)


if __name__ == "__main__":
    unittest.main()

import unittest
from datetime import datetime, timezone

import quick_assistant as qa


class QuickAssistantTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 11, 27, 12, tzinfo=timezone.utc)

    def test_routes(self):
        for phrase, expected in [
            ("Какие задачи у меня на сегодня?", "tasks_today"),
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

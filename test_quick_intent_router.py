"""Pure selection and endpoint rejection tests, no live account or provider."""
import ast
import asyncio
import unittest
from datetime import datetime
from pathlib import Path
import quick_intent_router as r
from quick_reminder_changes import MSK

NOW = datetime(2026, 11, 27, 12, tzinfo=MSK)

class RouterTests(unittest.TestCase):
    def select(self, phrase):
        return r.select(phrase, NOW, NOW)

    def test_exact_routes(self):
        task = self.select("Выполни задачу №7")
        self.assertEqual((task.kind, task.command["id"]), ("task_exact", 7))
        rem = self.select("Возобнови напоминание №8")
        self.assertEqual((rem.kind, rem.command["id"]), ("reminder_exact", 8))
        read = self.select("Покажи мои задачи на завтра")
        self.assertEqual((read.kind, read.action), ("read_exact", "tasks_tomorrow"))
        upcoming = self.select("покажи какие у меня ближайшие напоминания")
        self.assertEqual((upcoming.kind, upcoming.action), ("read_exact", "reminders_upcoming"))

    def test_semantic_routes(self):
        for phrase, kind in (
            ("Пометь задачу проверить сервер как выполненную", "task_semantic"),
            ("Возобнови напоминание о воде", "reminder_semantic"),
            ("Сколько незакрытых задач у меня осталось?", "read_semantic"),
        ):
            self.assertEqual(self.select(phrase).kind, kind)

    def test_capture_and_addressed_commands(self):
        for phrase in ("Напомни завтра позвонить", "Добавь задачу проверить сервер",
                       "Запиши заметку: удали старый файл",
                       "Купить молоко и хлеб", "Добавь коллегу Ивана Тестова",
                       "Допиши в общий список Покупки с пользователем Соней: хлеб"):
            self.assertEqual(self.select(phrase).kind, "capture", phrase)

    def test_manual_capture_not_reinterpreted(self):
        self.assertEqual(r.select("Удали заметку", enabled=False).kind, "capture")
        self.assertEqual(r.select("Покажи задачи", enabled=False).kind, "capture")

    def test_deletion_never_becomes_creation(self):
        for phrase in ("Удали заметку", "Пожалуйста, удалить расходы",
                       "Очисти список покупок", "Сотри задачу №7"):
            with self.assertRaisesRegex(ValueError, "Удаление"):
                self.select(phrase)

    def test_mixed_read_mutation_rejected(self):
        with self.assertRaisesRegex(ValueError, "изменение"):
            self.select("Покажи задачи и удали их")

    def test_invalid_explicit_reminder_not_capture(self):
        with self.assertRaises(ValueError):
            self.select("Перенеси напоминание №1 на завтра в 25:00")

    def test_endpoint_blocks_delete_before_any_reader_or_model(self):
        source = Path(__file__).with_name("dashboard.py").read_text(encoding="utf-8")
        node = next(n for n in ast.parse(source).body if isinstance(n, ast.AsyncFunctionDef)
                    and n.name == "api_quick_parse")
        node.decorator_list = []
        env = {"Request": object, "_strict_uid": lambda request: 111,
               "datetime": datetime, "_quick_user_tz": lambda uid: MSK}
        exec(compile(ast.Module(body=[node], type_ignores=[]), "dashboard.py", "exec"), env)
        for text in ("Удали заметку", "Покажи задачи и удали их"):
            result = asyncio.run(env["api_quick_parse"](
                {"text": text, "assistant_queries": True}, object()))
            self.assertFalse(result["ok"])
            self.assertNotIn("items", result)

if __name__ == "__main__":
    unittest.main()

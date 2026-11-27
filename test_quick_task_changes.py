import unittest
from datetime import datetime, timezone

import quick_task_changes as q
import record_history


class TaskChangeTests(unittest.TestCase):
    now = datetime(2026, 11, 27, 12, tzinfo=timezone.utc)

    def test_commands(self):
        for text, action, value in [
            ("Отметь задачу №7 выполненной", "done", True),
            ("Выполни задачу «Проверить сервер»", "done", True),
            ("Возобнови задачу №7", "done", False),
            ("Сделай задачу №7 важной", "priority", "high"),
            ("Перенеси задачу №7 на завтра в 15:00", "deadline_at", int(datetime(2026, 11, 28, 15, tzinfo=timezone.utc).timestamp())),
        ]:
            got = q.parse(text, self.now)
            self.assertEqual((got["action"], got["value"]), (action, value))

    def test_reject_ambiguous_or_invalid_command(self):
        for text in ("Удали все задачи", "Перенеси задачу №7 на завтра", "Перенеси задачу №7 на завтра в 25:00", "Выполни задачу №7 и удали №8"):
            with self.assertRaises(ValueError):
                q.parse(text, self.now)
        self.assertIsNone(q.parse("Напомни выполнить задачу №7", self.now))

    def test_preview_revision_and_no_write(self):
        item = {"id": 7, "text": "Проверить сервер", "done": False}
        got = q.preview(q.parse("Выполни задачу «Проверить сервер»", self.now), [("default", item)], self.now)
        self.assertEqual(got["change"]["expected"], [{"id": 7, "revision": record_history.revision(item, "todo", "default")}])
        self.assertFalse(item["done"])
        self.assertIn("Станет: Выполнена", got["lines"])
        item["done"] = True
        self.assertNotIn("change", q.preview(q.parse("Выполни задачу №7", self.now), [("default", item)], self.now))

    def test_no_match_and_duplicate_id_or_title(self):
        cmd = q.parse("Выполни задачу «Тест»", self.now)
        item = {"id": 7, "text": "Тест"}
        for rows in ([], [("a", item), ("b", dict(item))], [("a", item), ("b", {"id": 8, "text": "Тест"})], [("a", item), ("b", {"id": 7, "text": "Другое"})]):
            with self.assertRaises(ValueError):
                q.preview(cmd, rows, self.now)

    def test_reminder_word_prevents_task_mutation_routing(self):
        self.assertFalse(q.semantic_candidate("Отметь напоминание о задаче с отчётом выполненным"))

    def test_semantic_actions_and_exact_target(self):
        phrase = "Пометь задачу проверить сервер как выполненную"
        result = q.semantic_command('{"action":"complete","target":"проверить сервер"}', phrase, self.now)
        self.assertEqual(result["action"], "done")
        self.assertTrue(result["value"])
        self.assertTrue(result["partial"])
        self.assertTrue(q.valid_semantic('{"action":"unsupported","target":""}', phrase, self.now))
        for raw in ('{"action":"delete","target":"проверить сервер"}',
                    '{"action":"complete","target":"чужая задача"}',
                    '{"action":"complete","target":"проверить сервер","id":7}',
                    '{"action":"complete","target":7}'):
            self.assertFalse(q.valid_semantic(raw, phrase, self.now))

    def test_semantic_safety_and_deadline(self):
        for phrase in ("Напомни выполнить задачу проверить сервер", "Добавь задачу проверить сервер",
                       "Выполни задачу №7", "Выполни задачу «Проверить сервер»"):
            self.assertFalse(q.semantic_candidate(phrase))
        self.assertFalse(q.valid_semantic('{"action":"complete","target":"сервер"}',
            "Заверши все задачи сервер", self.now))
        self.assertFalse(q.valid_semantic('{"action":"tomorrow","target":"сервер"}',
            "Перенеси задачу сервер на завтра", self.now))
        self.assertFalse(q.valid_semantic('{"action":"tomorrow","target":"сервер"}',
            "Перенеси задачу сервер на завтра в 25:00", self.now))
        self.assertFalse(q.valid_semantic('{"action":"complete","target":"сервер"}',
            "Перенеси задачу сервер на завтра в 15:00", self.now))
        cmd = q.semantic_command('{"action":"tomorrow","target":"сервер"}',
            "Перенеси задачу сервер на завтра в 15:00", self.now)
        self.assertEqual(cmd["value"], int(datetime(2026, 11, 28, 15, tzinfo=timezone.utc).timestamp()))

    def test_partial_lookup_is_local_and_never_picks_ambiguous_task(self):
        cmd = q.semantic_command('{"action":"complete","target":"сервер"}',
            "Закрой задачу сервер", self.now)
        row = ("Работа", {"id": 7, "text": "Проверить сервер"})
        self.assertEqual(q.preview(cmd, [row], self.now)["change"]["ids"], [7])
        with self.assertRaisesRegex(ValueError, "несколько задач"):
            q.preview(cmd, [row, ("Дом", {"id": 8, "text": "Сервер"})], self.now)
        with self.assertRaises(ValueError):
            q.preview(cmd, [("Работа", {"id": 9, "text": "Серверный шкаф"})], self.now)

    def test_api_preview_is_read_only_and_owner_scoped(self):
        # Execute the real preview function body in isolation; no app startup or live data.
        import ast
        import asyncio
        from pathlib import Path
        from types import SimpleNamespace
        source = Path(__file__).with_name("dashboard.py").read_text(encoding="utf-8")
        node = next(n for n in ast.parse(source).body if isinstance(n, ast.AsyncFunctionDef) and n.name == "api_quick_parse")
        node.decorator_list = []
        mine = {"id": 7, "text": "Мой сервер", "done": False}
        foreign = {"id": 8, "text": "Чужая задача", "done": False}
        def read(uid, kind):
            self.assertEqual((uid, kind), (111, "todo"))
            return None, None, None, None, [("default", mine)]
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
            record_management=SimpleNamespace(read=read))))
        env = {"Request": object, "_strict_uid": lambda req: 111,
               "datetime": datetime, "_quick_user_tz": lambda uid: timezone.utc}
        exec(compile(ast.Module(body=[node], type_ignores=[]), "dashboard.py", "exec"), env)
        # quick_notes is imported by the actual endpoint. It has no app startup.
        run = lambda text: asyncio.run(env["api_quick_parse"]({"text": text, "assistant_queries": True}, request))
        response = run("Выполни задачу №7")
        self.assertTrue(response["ok"])
        self.assertFalse(mine["done"])
        self.assertEqual(response["answer"]["change"]["ids"], [7])
        self.assertFalse(run("Выполни задачу №8")["ok"])
        self.assertFalse(foreign["done"])
        def fake_llm(prompt, validator):
            raw = '{"action":"complete","target":"мой сервер"}'
            self.assertTrue(validator(raw))
            return raw
        env.update(asyncio=asyncio, _quick_llm=fake_llm)
        semantic = run("Пометь задачу мой сервер выполненной")
        self.assertTrue(semantic["ok"])
        self.assertEqual(semantic["answer"]["change"]["ids"], [7])
        self.assertFalse(mine["done"])


if __name__ == "__main__":
    unittest.main()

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

    def test_api_preview_is_read_only_and_owner_scoped(self):
        # Execute the real preview function body in isolation; no app startup or live data.
        import ast
        import asyncio
        from pathlib import Path
        from types import SimpleNamespace
        source = Path(__file__).with_name("dashboard.py").read_text(encoding="utf-8")
        node = next(n for n in ast.parse(source).body if isinstance(n, ast.AsyncFunctionDef) and n.name == "api_quick_parse")
        node.decorator_list = []
        mine = {"id": 7, "text": "Моя задача", "done": False}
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


if __name__ == "__main__":
    unittest.main()

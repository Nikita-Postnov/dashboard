"""Exact edit commands and real revision-checked storage on synthetic files."""
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo
from fastapi import HTTPException
import quick_task_changes as q
import quick_intent_router as router
import record_history as H
from record_management import Management

NOW = datetime(2026, 11, 27, 12, tzinfo=timezone.utc)

class TaskEditTests(unittest.TestCase):
    def test_rename(self):
        for phrase in ('Переименуй задачу №7 в «Проверить сервер»',
                       'Измени текст задачи "Старый" на „Проверить сервер“'):
            cmd = q.parse(phrase, NOW)
            self.assertEqual((cmd["action"], cmd["value"]), ("text", "Проверить сервер"))

    def test_dates_and_clear(self):
        expected = int(datetime(2026, 12, 15, 14, 30, tzinfo=timezone.utc).timestamp())
        for day in ("15 декабря", "15 декабря 2026", "15.12.2026", "2026-12-15"):
            cmd = q.parse("Перенеси задачу №7 на " + day + " в 14:30", NOW)
            self.assertEqual((cmd["action"], cmd["value"]), ("deadline_at", expected))
        self.assertIsNone(q.parse("Убери срок выполнения задачи №7", NOW)["value"])

    def test_invalid_commands_fail_closed(self):
        for phrase in ("Переименуй задачу №7 в « »", "Переименуй задачу №7 в «Новое» и удали №8",
                       "Убери срок всех задач", "Убери срок задачи",
                       "Перенеси задачу №7 на 31.02.2027 в 14:30",
                       "Перенеси задачу №7 на 15 декабря в 25:00",
                       "Перенеси задачу №7 на 15 декабря или 16 декабря в 14:30",
                       "Перенеси задачу №7 на 15 декабря 2025 в 14:30"):
            with self.subTest(phrase=phrase), self.assertRaises(ValueError):
                router.select(phrase, NOW, NOW)

    def test_dst_ambiguity(self):
        now = datetime(2026, 3, 1, 12, tzinfo=ZoneInfo("Europe/Vienna"))
        for date in ("29.03.2026", "25.10.2026"):
            with self.assertRaises(ValueError):
                q.parse("Перенеси задачу №7 на " + date + " в 02:30", now)

    def test_preview_before_after_and_noop(self):
        item = {"id": 7, "text": "Старый", "deadline_at": 1796000000}
        rows = [("Работа", item)]
        answer = q.preview(q.parse('Переименуй задачу №7 в «Новый»', NOW), rows, NOW)
        self.assertIn("Было: Старый", answer["lines"])
        self.assertIn("Станет: Новый", answer["lines"])
        self.assertEqual(answer["change"]["expected"][0]["revision"], H.revision(item, "todo", "Работа"))
        self.assertEqual(item["text"], "Старый")
        self.assertNotIn("change", q.preview(q.parse('Переименуй задачу №7 в «Старый»', NOW), rows, NOW))
        clear = q.preview(q.parse("Убери срок задачи №7", NOW), rows, NOW)
        self.assertIn("Станет: Без срока", clear["lines"])

    def test_storage_history_and_conflict(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "todos.json"
            original = {"id": 7, "text": "Старый", "done": False, "deadline_at": 1796000000,
                        "attachments": [{"id": "synthetic", "name": "x"}]}
            foreign = {"id": 7, "text": "Чужой"}
            path.write_text(json.dumps({"111": {"Работа": [original]}, "333": {"Работа": [foreign]}}))
            sync = []
            service = Management({"_TODOS_PATH": str(path),
                                  "_todos_container": lambda data, uid: data.get(str(uid), {}),
                                  "_todo_sync_reminder": lambda uid, item, removed: sync.append((uid, item["text"], item.get("deadline_at")))})
            _, _, _, _, rows = service.read(111, "todo")
            change = q.preview(q.parse('Переименуй задачу №7 в «Новый»', NOW), rows, NOW)["change"]
            before = path.read_bytes()
            with self.assertRaises(HTTPException) as err:
                service.bulk(333, change)
            self.assertEqual(err.exception.status_code, 409)
            self.assertEqual(path.read_bytes(), before)
            for malformed in (dict(change, ids=[7,8], expected=change["expected"]*2),
                              dict(change, value=" "), dict(change, value=123)):
                with self.assertRaises(HTTPException):
                    service.bulk(111, malformed)
            with self.assertRaises(HTTPException):
                service.bulk(111, change, legacy=True)
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(service.bulk(111, change)["count"], 1)
            saved = json.loads(path.read_text())
            item = saved["111"]["Работа"][0]
            self.assertEqual(item["text"], "Новый")
            self.assertEqual(item["attachments"], original["attachments"])
            self.assertEqual(item["_history"][-1]["state"]["text"], "Старый")
            self.assertEqual(saved["333"]["Работа"][0], foreign)
            with self.assertRaises(HTTPException) as err:
                service.bulk(111, change)
            self.assertEqual(err.exception.status_code, 409)
            _, _, _, _, rows = service.read(111, "todo")
            clear = q.preview(q.parse("Убери срок задачи №7", NOW), rows, NOW)["change"]
            self.assertEqual(service.bulk(111, clear)["count"], 1)
            self.assertIsNone(json.loads(path.read_text())["111"]["Работа"][0]["deadline_at"])
            self.assertEqual(sync, [(111, "Новый", 1796000000), (111, "Новый", None)])

if __name__ == "__main__":
    unittest.main()

import copy
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo
from fastapi import HTTPException

import quick_assistant_plan as P
from record_management import Management
import record_history as H


NOW = datetime(2026, 12, 11, 12, tzinfo=timezone.utc)
PAST = int(NOW.timestamp()) - 3600
FUTURE = int(NOW.timestamp()) + 3600


class AssistantPlanTests(unittest.TestCase):
    def test_multiple_steps_are_literal_and_ordered(self):
        a = "Перенеси все незавершённые задачи на понедельник в 10:00"
        b = "напомни проверить задачи завтра в 09:00"
        c = "покажи расходы за месяц"
        for text in (a + "; " + b + "\n" + c, a + " и " + b + ", затем " + c):
            self.assertEqual(P.split_commands(text), [a, b, c])

    def test_no_split_inside_quotes_or_ordinary_lists(self):
        for text in ('Запиши заметку «купить хлеб; напомни про встречу»',
                     'Переименуй задачу №7 в "Сходи и купи молоко"',
                     'Купи молоко и хлеб', 'Запиши заметку «не закрытая и напомни про встречу'):
            self.assertEqual(P.split_commands(text), [text])

    def test_plan_limits(self):
        for text in ("", " " * 3, "a" * 3001, "; ".join(["напомни"] * 9), None):
            with self.assertRaises(ValueError):
                P.split_commands(text)

    def test_bulk_deadline_explicit_and_next_weekday(self):
        command = P.parse_bulk("Перенеси все незавершённые задачи на понедельник в 10:00", NOW)
        self.assertEqual(command, {"scope":"unfinished", "action":"deadline_at",
                                   "value":int(datetime(2026,12,14,10,tzinfo=timezone.utc).timestamp())})
        self.assertEqual(P.parse_bulk("Перенеси все просроченные задачи на завтра в 09:00", NOW)["scope"], "overdue")
        self.assertEqual(P.parse_bulk("Отметь все просроченные задачи выполненными", NOW)["action"], "done")
        self.assertEqual(P.parse_bulk("Сделай все незавершенные задачи важными", NOW)["value"], "high")

    def test_unsupported_and_ambiguous_never_make_a_bulk_command(self):
        for text in ("Перенеси все незавершённые задачи на понедельник",
                     "Перенеси все просроченные задачи на завтра в 25:00",
                     "Перенеси все просроченные задачи на завтра в 09:00 и удали их",
                     "Заверши все незавершённые задачи кроме одной"):
            with self.assertRaises(ValueError):
                P.parse_bulk(text, NOW)
        self.assertIsNone(P.parse_bulk("Удали все задачи", NOW))
        self.assertIsNone(P.parse_bulk("Выполни задачу №7", NOW))
        dst = datetime(2026,3,1,12,tzinfo=ZoneInfo("Europe/Vienna"))
        with self.assertRaises(ValueError):
            P.parse_bulk("Перенеси все просроченные задачи на 29.03.2026 в 02:30", dst)

    def test_selection_revisions_and_complete_preview(self):
        rows = [("a", {"id": 1, "text": "Первая", "deadline_at":PAST}),
                ("b", {"id": 2, "text": "Вторая", "deadline_at":PAST}),
                ("a", {"id": 3, "text": "Будущая", "deadline_at":FUTURE}),
                ("a", {"id": 4, "text": "Готовая", "deadline_at":PAST, "done":True}),
                ("a", {"id": 5, "text": "Без срока"})]
        before = copy.deepcopy(rows)
        answer = P.preview_bulk(P.parse_bulk("Перенеси все просроченные задачи на завтра в 09:00", NOW), rows, NOW)
        self.assertEqual(rows, before)
        self.assertEqual(answer["change"]["ids"], [1,2])
        self.assertEqual(len(answer["change"]["expected"]), 2)
        self.assertEqual(answer["change"]["expected"][1]["revision"], H.revision(rows[1][1],"todo","b"))
        self.assertEqual(len(answer["lines"]), 4)
        self.assertIn("Первая", answer["lines"][2])
        self.assertIn("Вторая", answer["lines"][3])
        self.assertNotIn("Будущая", "\n".join(answer["lines"]))
        all_open = P.preview_bulk(P.parse_bulk("Заверши все незавершённые задачи", NOW), rows, NOW)
        self.assertEqual(all_open["change"]["ids"], [1,2,3,5])

    def test_noops_duplicates_and_limits(self):
        cmd = P.parse_bulk("Сделай все незавершённые задачи важными", NOW)
        self.assertNotIn("change", P.preview_bulk(cmd, [("a", {"id":1,"priority":"high"})], NOW))
        with self.assertRaises(ValueError):
            P.preview_bulk(cmd, [("a", {"id":1}), ("b", {"id":1,"done":True})], NOW)
        with self.assertRaises(ValueError):
            P.preview_bulk(cmd, [("a", {"id":i+1}) for i in range(101)], NOW)
        self.assertEqual(len(P.preview_bulk(cmd, [("a", {"id":i+1}) for i in range(100)], NOW)["change"]["ids"]), 100)

    def test_actual_bulk_storage_conflict_owner_and_history(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "todos.json"
            own = [{"id":1,"text":"Первая","deadline_at":PAST,"attachments":[{"id":"a","name":"x"}]},
                   {"id":2,"text":"Вторая","deadline_at":PAST}]
            foreign = [{"id":1,"text":"Чужая"}, {"id":2,"text":"Чужая вторая"}]
            data = {"111":{"Работа":own},"333":{"Работа":foreign}}
            path.write_text(json.dumps(data))
            sync = []
            service = Management({"_TODOS_PATH":str(path),
                                  "_todos_container":lambda data,uid:data.get(str(uid),{}),
                                  "_todo_sync_reminder":lambda uid,item,removed:sync.append((uid,item["id"]))})
            _,_,_,_,rows = service.read(111,"todo")
            cmd = P.parse_bulk("Перенеси все просроченные задачи на завтра в 09:00",NOW)
            change = P.preview_bulk(cmd,rows,NOW)["change"]
            before = path.read_bytes()
            with self.assertRaises(HTTPException):
                service.bulk(333,change)
            self.assertEqual(path.read_bytes(),before)
            data["111"]["Работа"][1]["text"] = "Изменено на другом устройстве"
            path.write_text(json.dumps(data))
            changed = path.read_bytes()
            with self.assertRaises(HTTPException):
                service.bulk(111,change)
            self.assertEqual(path.read_bytes(),changed)
            _,_,_,_,rows = service.read(111,"todo")
            change = P.preview_bulk(cmd,rows,NOW)["change"]
            self.assertEqual(service.bulk(111,change)["count"],2)
            result = json.loads(path.read_text())
            self.assertEqual(result["333"]["Работа"],foreign)
            self.assertEqual(result["111"]["Работа"][0]["attachments"],own[0]["attachments"])
            self.assertEqual(result["111"]["Работа"][0]["_history"][-1]["state"]["deadline_at"],PAST)
            self.assertEqual(sync,[(111,1),(111,2)])
            saved = path.read_bytes()
            with self.assertRaises(HTTPException):
                service.bulk(111,change)
            self.assertEqual(path.read_bytes(),saved)


if __name__ == "__main__":
    unittest.main()

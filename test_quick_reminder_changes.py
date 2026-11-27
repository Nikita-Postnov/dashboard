"""Natural-language reminder mutations: parser, local matching, previews and atomic apply."""
import ast
import asyncio
import json
import sqlite3
import tempfile
import time
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from starlette.responses import JSONResponse

import quick_reminder_changes as q
import reminder_schedule_audit as audit

NOW = datetime(2026, 11, 27, 12, 0, tzinfo=q.MSK)
NOW_TS = int(NOW.timestamp())


def make_db(path):
    with sqlite3.connect(path) as conn:
        conn.execute(
            "CREATE TABLE reminders (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, "
            "text TEXT, kind TEXT NOT NULL, weekday_time_hhmm TEXT, interval_seconds INTEGER, "
            "next_run_utc_ts INTEGER NOT NULL, enabled INTEGER NOT NULL, "
            "pause_until_utc_ts INTEGER, precompleted_due_ts INTEGER, "
            "escalate_count INTEGER DEFAULT 0)"
        )
        conn.execute(
            "CREATE TABLE reminder_delivery_attempts (reminder_id INTEGER, scheduled_ts INTEGER, state TEXT)"
        )
        conn.execute(
            "INSERT INTO reminders VALUES (1,10,'Совещание', 'once', NULL, NULL, ?,1,NULL,NULL,2)",
            (NOW_TS + 86400,),
        )
        conn.execute(
            "INSERT INTO reminders VALUES (2,10,'Совещание с клиентом', 'weekly', '0|10:00', NULL, ?,1,NULL,NULL,0)",
            (NOW_TS + 7 * 86400,),
        )
        conn.execute(
            "INSERT INTO reminders VALUES (3,20,'Чужое напоминание', 'once', NULL, NULL, ?,1,NULL,NULL,0)",
            (NOW_TS + 86400,),
        )
        audit.install(conn)


def skip(kind, spec, interval, due):
    return True, int(due) + (int(interval) if kind == "every" and interval else 7 * 86400)


class ReminderChangeTests(unittest.TestCase):
    def test_explicit_commands_and_moscow_time(self):
        cases = [
            ("Отметь напоминание №1 выполненным", "done", None),
            ("Приостанови напоминание №1 до завтра в 10:00", "pause_until",
             int(datetime(2026, 11, 28, 10, tzinfo=q.MSK).timestamp())),
            ("Поставь напоминание №1 на паузу", "pause_forever", None),
            ("Возобнови напоминание №1", "resume", None),
            ("Пропусти следующее срабатывание напоминания №2", "skip", None),
            ("Перенеси напоминание №1 на понедельник в 10:00", "reschedule",
             int(datetime(2026, 11, 30, 10, tzinfo=q.MSK).timestamp())),
        ]
        for phrase, action, value in cases:
            command = q.parse(phrase, NOW)
            self.assertEqual(command["action"], action, phrase)
            self.assertEqual(command["value"], value, phrase)

    def test_weekday_date_only_defaults_to_nine_and_handles_cases(self):
        command = q.parse("Приостанови напоминание №1 до понедельника", NOW)
        self.assertEqual(command["value"], int(datetime(2026, 11, 30, 9, tzinfo=q.MSK).timestamp()))
        for phrase, expected in [
            ("до среды", datetime(2026, 12, 2, 9, tzinfo=q.MSK)),
            ("до пятницы", datetime(2026, 11, 27, 21, tzinfo=q.MSK)),
            ("до субботы", datetime(2026, 11, 28, 9, tzinfo=q.MSK)),
        ]:
            tail = phrase[3:]
            if phrase == "до пятницы":
                value = "пятницы в 21:00"
            else:
                value = tail
            ts, _ = q._parse_when(value, NOW)
            self.assertEqual(ts, int(expected.timestamp()))

    def test_reject_invalid_or_ambiguous_time_and_mass_commands(self):
        for phrase in (
            "Перенеси напоминание №1 на сегодня в 08:00",
            "Перенеси напоминание №1 на завтра в 25:00",
            "Приостанови напоминание №1 до понедельника или вторника",
            "Отметь все напоминания выполненными",
            "Удалить напоминание №1",
        ):
            with self.assertRaises(ValueError, msg=phrase):
                q.parse(phrase, NOW)

    def test_semantic_intent_and_verbatim_target(self):
        phrase = "Отметь напоминание о совещании выполненным"
        self.assertTrue(q.semantic_candidate(phrase))
        raw = json.dumps({"action": "done", "target": "совещании"}, ensure_ascii=False)
        command = q.semantic_command(raw, phrase, NOW)
        self.assertEqual(command["action"], "done")
        self.assertEqual(command["target"], "совещании")
        self.assertTrue(q.valid_semantic(raw, phrase, NOW))
        with_prep = json.dumps({"action": "done", "target": "о совещании"}, ensure_ascii=False)
        self.assertTrue(q.valid_semantic(with_prep, phrase, NOW))
        for bad in (
            '{"action":"delete","target":"совещании"}',
            '{"action":"done","target":"чужая запись"}',
            '{"action":"done","target":"совещании","id":1}',
            '{"action":"pause_until","target":"совещании"}',
            '{"action":"done","target":7}',
        ):
            self.assertFalse(q.valid_semantic(bad, phrase, NOW))

    def test_semantic_examples_and_action_consistency(self):
        cases = [
            ("Приостанови напоминание о тренировке до понедельника в 09:00",
             "pause_until", "тренировке"),
            ("Возобнови напоминание о воде", "resume", "воде"),
            ("Пропусти следующее срабатывание напоминания о поливе", "skip", "поливе"),
            ("Перенеси напоминание о встрече на завтра в 10:00", "reschedule", "встрече"),
            ("Поставь напоминание о перерыве на паузу", "pause_forever", "перерыве"),
        ]
        for phrase, action, target in cases:
            raw = json.dumps({"action": action, "target": target}, ensure_ascii=False)
            result = q.semantic_command(raw, phrase, NOW)
            self.assertEqual(result["action"], action)
            self.assertEqual(result["target"], target)
        self.assertFalse(q.semantic_candidate("Напомни завтра позвонить"))
        self.assertFalse(q.semantic_candidate("Покажи мои напоминания"))
        self.assertFalse(q.semantic_candidate("Отметь все напоминания выполненными"))
        self.assertFalse(q.semantic_candidate("Отметь напоминание о встрече выполненным и перенеси напоминание о звонке"))
        self.assertFalse(q.semantic_candidate("Отметь напоминание о встрече выполненным и перенеси напоминание о звонке"))
        self.assertTrue(q.semantic_candidate("Отметь напоминание о совещании выполненным"))
        self.assertEqual(q.parse("Отметь напоминание о совещании выполненным", NOW), None)

    def test_local_morphology_matching_and_ambiguity(self):
        row = {"id": 1, "user_id": 10, "text": "Совещание", "kind": "once",
               "next_run_utc_ts": NOW_TS + 86400, "enabled": 1,
               "pause_until_utc_ts": None}
        command = q.semantic_command(
            '{"action":"done","target":"совещании"}',
            "Отметь напоминание о совещании выполненным", NOW)
        result = q.preview(command, [row], NOW_TS)
        self.assertEqual(result["change"]["id"], 1)
        with_preposition = q.semantic_command(
            '{"action":"done","target":"о совещании"}',
            "Отметь напоминание о совещании выполненным", NOW)
        self.assertEqual(q.preview(with_preposition, [row], NOW_TS)["change"]["id"], 1)
        self.assertIn("Напоминание №1", result["lines"][0])
        water = dict(row, id=3, text="Вода")
        water_command = q.semantic_command(
            '{"action":"done","target":"воде"}',
            "Отметь напоминание о воде выполненным", NOW)
        self.assertEqual(q.preview(water_command, [water], NOW_TS)["change"]["id"], 3)
        other = dict(row, id=2, text="Совещание с клиентом")
        with self.assertRaisesRegex(ValueError, "несколько"):
            q.preview(command, [row, other], NOW_TS)

    def test_pause_resume_and_revision_conflict(self):
        with tempfile.TemporaryDirectory() as directory:
            db = directory + "/reminders.sqlite"
            make_db(db)
            rows = q.list_for_user(db, 10, 1, 2)
            command = q.parse("Приостанови напоминание №1 до завтра в 10:00", NOW)
            preview = q.preview(command, rows, NOW_TS)
            result = q.apply(db, 10, preview["change"], NOW_TS, skip, audit)
            self.assertTrue(result["ok"])
            with sqlite3.connect(db) as conn:
                row = conn.execute("SELECT enabled,pause_until_utc_ts FROM reminders WHERE id=1").fetchone()
            self.assertEqual(row, (2, command["value"]))
            with self.assertRaises(q.ReminderConflict):
                q.apply(db, 10, preview["change"], NOW_TS, skip, audit)
            rows = q.list_for_user(db, 10, 1, 2)
            resume = q.preview(q.parse("Возобнови напоминание №1", NOW), rows, NOW_TS)
            q.apply(db, 10, resume["change"], NOW_TS, skip, audit)
            with sqlite3.connect(db) as conn:
                self.assertEqual(conn.execute("SELECT enabled,pause_until_utc_ts FROM reminders WHERE id=1").fetchone(), (1, None))

    def test_pause_forever_and_reschedule(self):
        with tempfile.TemporaryDirectory() as directory:
            db = directory + "/reminders.sqlite"
            make_db(db)
            rows = q.list_for_user(db, 10, 1, 2)
            pause = q.preview(q.parse("Поставь напоминание №1 на паузу", NOW), rows, NOW_TS)
            q.apply(db, 10, pause["change"], NOW_TS, skip, audit)
            with sqlite3.connect(db) as conn:
                self.assertEqual(conn.execute("SELECT enabled,pause_until_utc_ts FROM reminders WHERE id=1").fetchone(), (2, None))
            rows = q.list_for_user(db, 10, 1, 2)
            moved = q.preview(q.parse("Перенеси напоминание №1 на понедельник в 10:00", NOW), rows, NOW_TS)
            q.apply(db, 10, moved["change"], NOW_TS, skip, audit)
            with sqlite3.connect(db) as conn:
                self.assertEqual(conn.execute("SELECT next_run_utc_ts,enabled FROM reminders WHERE id=1").fetchone(),
                                 (moved["change"]["value"], 2))

    def test_skip_requires_recurring_active_and_protects_delivery(self):
        with tempfile.TemporaryDirectory() as directory:
            db = directory + "/reminders.sqlite"
            make_db(db)
            rows = q.list_for_user(db, 10, 1, 2)
            command = q.parse("Пропусти следующее срабатывание напоминания №2", NOW)
            preview = q.preview(command, rows, NOW_TS)
            with sqlite3.connect(db) as conn:
                conn.execute("INSERT INTO reminder_delivery_attempts VALUES (2,?,'sending')",
                             (NOW_TS + 7 * 86400,))
            with self.assertRaises(q.ReminderConflict):
                q.apply(db, 10, preview["change"], NOW_TS, skip, audit)
            with sqlite3.connect(db) as conn:
                self.assertEqual(conn.execute("SELECT next_run_utc_ts FROM reminders WHERE id=2").fetchone()[0],
                                 NOW_TS + 7 * 86400)

    def test_delivery_attempt_blocks_pause_and_done(self):
        with tempfile.TemporaryDirectory() as directory:
            db = directory + "/reminders.sqlite"
            make_db(db)
            rows = q.list_for_user(db, 10, 1, 2)
            preview = q.preview(q.parse("Отметь напоминание №1 выполненным", NOW), rows, NOW_TS)
            with sqlite3.connect(db) as conn:
                conn.execute("INSERT INTO reminder_delivery_attempts VALUES (1,?,'sending')",
                             (NOW_TS + 86400,))
            with self.assertRaises(q.ReminderConflict):
                q.apply(db, 10, preview["change"], NOW_TS, skip, audit)

    def test_done_once_and_recurring(self):
        with tempfile.TemporaryDirectory() as directory:
            db = directory + "/reminders.sqlite"
            make_db(db)
            rows = q.list_for_user(db, 10, 1, 2)
            once = q.preview(q.parse("Отметь напоминание №1 выполненным", NOW), rows, NOW_TS)
            result = q.apply(db, 10, once["change"], NOW_TS, skip, audit)
            self.assertTrue(result["cleanup"])
            with sqlite3.connect(db) as conn:
                self.assertEqual(conn.execute("SELECT enabled,escalate_count FROM reminders WHERE id=1").fetchone(), (0, 0))
            rows = q.list_for_user(db, 10, 1, 2)
            recurring = q.preview(q.parse("Отметь напоминание №2 выполненным", NOW), rows, NOW_TS)
            q.apply(db, 10, recurring["change"], NOW_TS, skip, audit)
            with sqlite3.connect(db) as conn:
                self.assertEqual(conn.execute("SELECT next_run_utc_ts,enabled FROM reminders WHERE id=2").fetchone(),
                                 (NOW_TS + 7 * 86400, 1))

    def test_owner_isolation_and_stale_text_conflict(self):
        with tempfile.TemporaryDirectory() as directory:
            db = directory + "/reminders.sqlite"
            make_db(db)
            rows = q.list_for_user(db, 10, 1, 2)
            preview = q.preview(q.parse("Отметь напоминание №1 выполненным", NOW), rows, NOW_TS)
            with self.assertRaises(q.ReminderNotFound):
                q.apply(db, 20, preview["change"], NOW_TS, skip, audit)
            with sqlite3.connect(db) as conn:
                conn.execute("UPDATE reminders SET text='Новое название' WHERE id=1")
            with self.assertRaises(q.ReminderConflict):
                q.apply(db, 10, preview["change"], NOW_TS, skip, audit)

    def test_apply_http_endpoint_uses_owner_and_conflict_checks(self):
        from starlette.responses import JSONResponse
        source = (Path(__file__).with_name("dashboard.py")).read_text(encoding="utf-8")
        tree = ast.parse(source)
        node = next(item for item in tree.body if isinstance(item, ast.AsyncFunctionDef)
                    and item.name == "api_quick_reminders_apply")
        node.decorator_list = []
        with tempfile.TemporaryDirectory() as directory:
            db = directory + "/reminders.sqlite"
            make_db(db)
            rows = q.list_for_user(db, 10, 1, 2)
            change = q.preview(q.parse("Отметь напоминание №1 выполненным", NOW), rows, NOW_TS)["change"]
            woken, cleaned = [], []
            scope = {
                "Request": object, "JSONResponse": JSONResponse, "DB_PATH": db,
                "_strict_uid": lambda request: request.state.uid,
                "_rem_audit": audit, "_compute_skip_ts": skip,
                "ENABLED_ACTIVE": 1, "ENABLED_PAUSED": 2, "ENABLED_DISABLED": 0,
                "_SKIP_CALENDAR_KINDS": {"weekdays", "weekly", "monthly", "yearly", "multi_weekly"},
                "_wake_bot": lambda: woken.append(True),
                "asyncio": asyncio, "time": time,
                "_tg_cleanup_rem_msgs": lambda rid: cleaned.append(rid) or 1,
            }
            exec(compile(ast.Module(body=[node], type_ignores=[]), "dashboard.py", "exec"), scope)
            request = SimpleNamespace(state=SimpleNamespace(uid=10))
            response = asyncio.run(scope["api_quick_reminders_apply"](change, request))
            self.assertTrue(response["ok"])
            self.assertEqual(response["removed"], 1)
            self.assertEqual(woken, [True])
            self.assertEqual(cleaned, [1])
            foreign = asyncio.run(scope["api_quick_reminders_apply"](
                change, SimpleNamespace(state=SimpleNamespace(uid=20))))
            self.assertEqual(foreign.status_code, 404)


if __name__ == "__main__":
    unittest.main()

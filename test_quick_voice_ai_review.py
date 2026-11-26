import ast
import json
import unittest
from datetime import date, datetime, timezone
from pathlib import Path


def load_quick_functions():
    source = Path(__file__).with_name("dashboard.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    names = {"_quick_prompt", "_quick_clean", "_quick_colleague_command", "_quick_normalize_colleague"}
    methods = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in names]
    assert len(methods) == 4
    namespace = {
        "_WD_RU": ["понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье"],
        "_QUICK_TYPES": ("reminder", "todo", "note", "shop", "expense", "colleague"),
        "_EXP_CATS": [("other", "📦", "Другое")],
        "_EXP_CAT": {"other": ("other", "📦", "Другое")},
        "_exp_date": date,
        "_exp_guess_cat": lambda _: "other",
        "_exp_parse_one": lambda txt, day: None,
        "datetime": datetime,
        "_mjson": json,
        "_quick_json": json.loads,
    }
    exec(compile(ast.Module(body=methods, type_ignores=[]), "dashboard.py", "exec"), namespace)
    return namespace["_quick_prompt"], namespace["_quick_clean"], namespace["_quick_colleague_command"], namespace["_quick_normalize_colleague"]


class VoiceAiReviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        prompt, clean, colleague, normalize = load_quick_functions()
        cls.normalize = staticmethod(normalize)
        cls.colleague = staticmethod(colleague)
        cls.prompt = staticmethod(prompt)
        cls.clean = staticmethod(clean)
        cls.now = datetime(2026, 10, 30, 14, 30, tzinfo=timezone.utc)

    def test_voice_prompt_mentions_transcription_uncertainty(self):
        text = self.prompt("Купить продукты завтра", self.now, voice=True)
        self.assertIn("ГОЛОСОВОЙ", text)
        self.assertIn("не меняй", text)
        self.assertIn("needs_review", text)
        self.assertIn("Купить молоко завтра", text)

    def test_text_prompt_does_not_claim_voice_origin(self):
        text = self.prompt("Напомни завтра", self.now)
        self.assertNotIn("Это текст ГОЛОСОВОЙ", text)

    def test_review_metadata_and_alternatives_are_sanitized(self):
        data = {"items": [{
            "type": "todo",
            "text": "Позвонить врачу",
            "needs_review": True,
            "review_reason": "  Неясно,   напоминание или задача  ",
            "alternatives": ["reminder", "reminder", "bogus", "note", "expense", 7],
        }]}
        got = self.clean(data, timezone.utc, self.now)[0]
        self.assertEqual(got["type"], "todo")
        self.assertEqual(got["review_reason"], "Неясно, напоминание или задача")
        self.assertEqual(got["alternatives"], ["reminder", "note"])

    def test_malformed_alternatives_are_ignored_without_a_server_error(self):
        data = {"items": [{
            "type": "todo", "text": "Позвонить",
            "needs_review": True,
            "alternatives": [{"type": "reminder"}, ["note"], "reminder"],
        }]}
        got = self.clean(data, timezone.utc, self.now)[0]
        self.assertEqual(got["alternatives"], ["reminder"])

    def test_hallucinated_types_are_not_accepted(self):
        data = {"items": [{"type": "delete_all", "text": "Удали всё", "needs_review": True}]}
        self.assertEqual(self.clean(data, timezone.utc, self.now), [])

    def test_regular_command_unchanged(self):
        data = {"items": [{"type": "shop", "text": "Молоко"}]}
        self.assertEqual(self.clean(data, timezone.utc, self.now), [
            {"type": "shop", "text": "Молоко", "when": None, "at_ts": None}
        ])

    def test_colleague_prompt_and_clean(self):
        self.assertIn("colleague", self.prompt("Добавь коллегу", self.now))
        self.assertEqual(self.clean({"items": [{"type": "colleague", "text": "Егор Степанов"}]}, timezone.utc, self.now)[0]["type"], "colleague")

    def test_explicit_colleague_destination(self):
        self.assertEqual(self.colleague("Добавь в список коллег Егор Степанов.")["text"], "Егор Степанов")
        self.assertEqual(self.colleague("Внеси в раздел коллег: Иван Иванов")["type"], "colleague")
        self.assertEqual(self.colleague("Добавь в список коллег")["text"], "")

    def test_colleague_mentions_do_not_override_other_commands(self):
        for command in ("Напомни завтра позвонить коллеге", "Создай задачу встретиться с коллегой", "Запиши заметку о коллеге"):
            self.assertIsNone(self.colleague(command))

    def test_explicit_names_are_normalized_by_ai(self):
        from unittest.mock import patch
        for source, expected in (
            ("Егора Степанова", "Егор Степанов"),
            ("Ивана Иванова", "Иван Иванов"),
            ("Анну Петрову", "Анна Петрова"),
            ("Сергея Александровича Иванова", "Сергей Александрович Иванов"),
            ("Егор Степанов", "Егор Степанов"),
            ("Анну Ким", "Анна Ким"),
        ):
            item = self.colleague("Добавь в список коллег " + source)
            response = json.dumps({"items": [{"type": "colleague", "text": expected}]})
            with patch.dict(self.normalize.__globals__, {"_quick_llm": lambda prompt: response}):
                got = self.normalize(item)
                self.assertEqual(got["text"], expected)
                self.assertEqual(got["type"], "colleague")
                self.assertFalse(got.get("needs_review", False))

    def test_normalization_failure_keeps_destination_and_warns(self):
        from unittest.mock import patch
        item = self.colleague("Добавь в список коллег Егора Степанова")
        def unavailable(prompt):
            raise ValueError("offline")
        with patch.dict(self.normalize.__globals__, {"_quick_llm": unavailable}):
            got = self.normalize(item)
        self.assertEqual(got["text"], "Егора Степанова")
        self.assertEqual(got["type"], "colleague")
        self.assertTrue(got["needs_review"])

    def test_normalization_rejects_extra_name_parts_and_other_types(self):
        from unittest.mock import patch
        item = self.colleague("Добавь в список коллег Егора Степанова")
        for response in (
            {"items": [{"type": "todo", "text": "Егор Степанов"}]},
            {"items": [{"type": "colleague", "text": "Егор Иванович Степанов"}]},
            {"items": [{"type": "colleague", "text": "Егор Степанов", "needs_review": True}]},
        ):
            with patch.dict(self.normalize.__globals__, {"_quick_llm": lambda prompt: json.dumps(response)}):
                self.assertTrue(self.normalize(item)["needs_review"])
                self.assertEqual(self.normalize(item)["text"], item["text"])

    def test_false_review_flag_does_not_create_warning(self):
        data = {"items": [{
            "type": "note", "text": "Идея", "needs_review": "true",
            "alternatives": ["reminder"],
        }]}
        got = self.clean(data, timezone.utc, self.now)[0]
        self.assertNotIn("needs_review", got)
        self.assertNotIn("alternatives", got)


if __name__ == "__main__":
    unittest.main()

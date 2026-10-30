import ast
import json
import unittest
from datetime import date, datetime, timezone
from pathlib import Path


def load_quick_functions():
    source = Path(__file__).with_name("dashboard.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    names = {"_quick_prompt", "_quick_clean"}
    methods = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in names]
    assert len(methods) == 2
    namespace = {
        "_WD_RU": ["понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье"],
        "_QUICK_TYPES": ("reminder", "todo", "note", "shop", "expense"),
        "_EXP_CATS": [("other", "📦", "Другое")],
        "_EXP_CAT": {"other": ("other", "📦", "Другое")},
        "_exp_date": date,
        "_exp_guess_cat": lambda _: "other",
        "_exp_parse_one": lambda txt, day: None,
        "datetime": datetime,
    }
    exec(compile(ast.Module(body=methods, type_ignores=[]), "dashboard.py", "exec"), namespace)
    return namespace["_quick_prompt"], namespace["_quick_clean"]


class VoiceAiReviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        prompt, clean = load_quick_functions()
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

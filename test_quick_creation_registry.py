"""Creation registry checks: full draft validation, no partial acceptance."""
import ast
import json
import unittest
from pathlib import Path
import quick_operation_registry as r

class CreationRegistryTests(unittest.TestCase):
    def test_all_create_types(self):
        for domain in r.CREATE_TYPES:
            data = {"items": [{"type": domain, "text": "Тест"}]}
            self.assertEqual(r.parse_creation(json.dumps(data)), data)

    def test_full_batch_or_nothing(self):
        valid = {"type": "shop", "text": "Молоко"}
        for bad in ({"type": "delete", "text": "Всё"}, {"type": "todo", "text": 7},
                    {"type": "note", "text": " "}, {"type": [], "text": "Тест"}, None):
            self.assertFalse(r.valid_creation(json.dumps({"items": [valid, bad]})))
        self.assertTrue(r.valid_creation(json.dumps({"items": [valid, valid]})))

    def test_unknown_fields_and_ids(self):
        for field in ("id", "action", "url", "user_id", "confirmed", "at_ts"):
            raw = json.dumps({"items": [{"type": "note", "text": "Тест", field: 1}]})
            self.assertFalse(r.valid_creation(raw))

    def test_duplicate_keys_and_nonfinite(self):
        for raw in ('{"items":[],"items":[{"type":"note","text":"x"}]}',
                    '{"items":[{"type":"note","type":"todo","text":"x"}]}',
                    '{"items":[{"type":"expense","text":"x","amount":NaN}]}',
                    '{"items":[{"type":"expense","text":"x","amount":1e999}]}'):
            self.assertFalse(r.valid_creation(raw))

    def test_bounds(self):
        item = {"type": "note", "text": "Тест"}
        for count in (0, 11):
            self.assertFalse(r.valid_creation(json.dumps({"items": [item] * count})))
        self.assertTrue(r.valid_creation(json.dumps({"items": [item] * 10})))

    def test_review_fields(self):
        item = {"type": "todo", "text": "Тест", "needs_review": True,
                "review_reason": "Уточни", "alternatives": ["note", "reminder"]}
        self.assertTrue(r.valid_creation(json.dumps({"items": [item]})))
        for update in ({"needs_review": "true"}, {"alternatives": ["delete"]},
                       {"review_reason": {}}, {"alternatives": ["note"] * 3}):
            self.assertFalse(r.valid_creation(json.dumps({"items": [dict(item, **update)]})))

    def test_fenced_json(self):
        raw = '{"items":[{"type":"note","text":"x"}]}'
        self.assertTrue(r.valid_creation('```json\n' + raw + '\n```'))
        self.assertFalse(r.valid_creation("prefix " + raw))

    def test_optional_missing_parameters_remain_editable(self):
        for domain in ("reminder", "expense"):
            self.assertTrue(r.valid_creation(json.dumps({"items": [
                {"type": domain, "text": "Уточнить", "when": None, "amount": None}]})))

    def test_production_creation_uses_registry(self):
        tree = ast.parse(Path(__file__).with_name("dashboard.py").read_text(encoding="utf-8"))
        node = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef)
                    and n.name == "api_quick_parse")
        attrs = {n.attr for n in ast.walk(node) if isinstance(n, ast.Attribute)
                 and isinstance(n.value, ast.Name) and n.value.id == "operation_registry"}
        self.assertEqual(attrs, {"valid_creation", "parse_creation"})

if __name__ == "__main__":
    unittest.main()

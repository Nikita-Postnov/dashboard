"""Regression tests for common AI allowlist and strict JSON."""
import unittest
from datetime import datetime
import quick_operation_registry as r
import quick_assistant as qa
import quick_task_changes as t
import quick_reminder_changes as m

class RegistryTests(unittest.TestCase):
    def test_read_policy(self):
        self.assertEqual(set(qa.READ_ACTIONS), set(r.READ_DESCRIPTIONS))
        for action in qa.READ_ACTIONS:
            op = r.require_operation("read", action.split("_", 1)[0], action)
            self.assertFalse(op.requires_confirmation)
            self.assertFalse(op.requires_revision)

    def test_mutation_policy(self):
        for domain, actions in (("todo", r.TASK_ACTIONS), ("reminder", r.REMINDER_ACTIONS)):
            for action in actions:
                op = r.require_operation("update", domain, action)
                self.assertTrue(op.requires_confirmation)
                self.assertTrue(op.requires_revision)

    def test_creation_policy_and_delete_disabled(self):
        for domain in r.CREATE_TYPES:
            self.assertTrue(r.require_operation("create", domain, "create").requires_confirmation)
            if domain in ("colleague", "expense", "note", "todo", "reminder"):
                op = r.require_operation("delete", domain, "delete")
                self.assertTrue(op.requires_confirmation and op.requires_revision)
            else:
                with self.assertRaises(ValueError):
                    r.require_operation("delete", domain, "delete")

    def test_unknown_or_wrong_domain(self):
        for args in (("read", "todo", "tasks_today"), ("update", "todo", "skip"),
                     ("update", "reminder", "complete"), ("read", [], "tasks_today")):
            with self.assertRaises(ValueError):
                r.require_operation(*args)

    def test_registry_immutable(self):
        with self.assertRaises(TypeError):
            r.OPERATIONS[("delete", "todo", "delete")] = None

    def test_classifier_invalid_json(self):
        for raw in ('{"action":"tasks_today","action":"tasks_open"}',
                    '{"action":true}', '{"action":"tasks_today","id":7}',
                    '{"action":NaN}', '[]', 'null', 'x' * 2001):
            self.assertFalse(qa.valid_semantic(raw), raw)

    def test_mutation_duplicate_keys_and_extra_fields(self):
        now = datetime(2026, 11, 27, 12, tzinfo=m.MSK)
        for module, phrase, action, target in (
            (t, "Пометь задачу проверить сервер как выполненную", "complete", "проверить сервер"),
            (m, "Отметь напоминание о совещании выполненным", "done", "совещании"),
        ):
            import json
            valid = json.dumps({"action": action, "target": target}, ensure_ascii=False)
            self.assertTrue(module.valid_semantic(valid, phrase, now))
            for bad in (valid[:-1] + ', "target":"другое"}',
                        valid[:-1] + ', "id":1}', '{"action":"unsupported","target":"x"}'):
                self.assertFalse(module.valid_semantic(bad, phrase, now))

if __name__ == "__main__":
    unittest.main()

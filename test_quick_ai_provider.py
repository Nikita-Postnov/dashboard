"""Provider request/response contract tests, no real API keys or network."""
import ast
import json
import tempfile
import unittest
from pathlib import Path
from datetime import datetime, timezone
from unittest.mock import patch
from contextlib import redirect_stdout
from io import StringIO
import quick_ai_provider as p
import quick_operation_registry as r
import quick_assistant as qa
import quick_task_changes as task
import quick_reminder_changes as reminder
from test_quick_voice_ai_review import load_quick_functions

def load_provider():
    source = Path(__file__).with_name("dashboard.py").read_text(encoding="utf-8")
    names = {"_quick_groq_llm", "_quick_openrouter_llm", "_quick_llm"}
    nodes = [n for n in ast.parse(source).body if isinstance(n, ast.FunctionDef) and n.name in names]
    env = {"_groq_proxy_url": lambda: "http://127.0.0.1:8080"}
    exec(compile(ast.Module(body=nodes, type_ignores=[]), "dashboard-probe", "exec"), env)
    return env

class ProviderTests(unittest.TestCase):
    def test_all_schemas_are_closed_and_required(self):
        def check(node):
            if node.get("type") == "object":
                self.assertFalse(node["additionalProperties"])
                self.assertEqual(set(node["required"]), set(node["properties"]))
                for prop in node["properties"].values():
                    check(prop)
            elif node.get("type") == "array":
                check(node["items"])
        for kind in ("read", "task", "reminder", "creation", "colleague"):
            fmt = p.response_format(p.typed_prompt(kind, "synthetic"))
            self.assertEqual(fmt["type"], "json_schema")
            self.assertTrue(fmt["json_schema"]["strict"])
            check(fmt["json_schema"]["schema"])

    def test_registry_allowlists_and_no_new_mutations(self):
        for kind, actions in (("read", r.READ_DESCRIPTIONS), ("task", r.TASK_ACTIONS),
                              ("reminder", r.REMINDER_ACTIONS)):
            props = p.response_format(p.typed_prompt(kind, "synthetic"))["json_schema"]["schema"]["properties"]
            self.assertEqual(set(props["action"]["enum"]), set(actions) | {"unsupported"})
            self.assertNotIn("rename", props["action"]["enum"])
        self.assertNotIn("target", p.response_format(qa.semantic_prompt("test"))["json_schema"]["schema"]["properties"])

    def test_production_prompt_tags_and_user_text_cannot_choose_schema(self):
        creation, _, _, normalize = load_quick_functions()
        prompts = [(qa.semantic_prompt("creation"), "read"), (task.semantic_prompt("read"), "task"),
                   (reminder.semantic_prompt("task"), "reminder"),
                   (creation("read", datetime(2026,11,27,tzinfo=timezone.utc)), "creation")]
        for prompt, kind in prompts:
            self.assertIsInstance(prompt, str)
            self.assertEqual(p.response_format(prompt)["json_schema"]["name"], "npcore_" + kind)
        self.assertEqual(p.response_format("npcore_read")["json_schema"]["name"], "npcore_creation")
        seen = []
        def fake(prompt):
            seen.append(p.response_format(prompt)["json_schema"]["name"])
            return '{"items":[{"type":"colleague","text":"Иван Тестов","needs_review":false,"review_reason":null}]}'
        with patch.dict(normalize.__globals__, {"_quick_llm": fake}):
            self.assertEqual(normalize({"type":"colleague","text":"Ивана Тестова"})["text"], "Иван Тестов")
        self.assertEqual(seen, ["npcore_colleague"])

    def test_creation_nullable_fields_accepted_locally(self):
        fmt = p.response_format(p.typed_prompt("creation", "test"))
        props = fmt["json_schema"]["schema"]["properties"]["items"]["items"]["properties"]
        self.assertIn("null", props["amount"]["type"])
        self.assertIn("null", props["when"]["type"])
        raw = json.dumps({"items":[{"type":"note","text":"x","when":None,"amount":None,
            "category":None,"needs_review":False,"review_reason":None,"alternatives":[]}]})
        self.assertTrue(r.valid_creation(raw))

    def test_real_groq_request_uses_strict_schema_and_existing_model(self):
        env = load_provider()
        captured = []
        class Response:
            status_code = 200
            def json(self):
                return {"choices":[{"message":{"content":'{"action":"tasks_open"}'}}]}
        class Client:
            def __init__(self, **kwargs):
                self.kwargs = kwargs
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
            def post(self, url, **kwargs):
                captured.append((self.kwargs, url, kwargs["json"]))
                return Response()
        with tempfile.TemporaryDirectory() as directory:
            key = Path(directory) / "key"
            key.write_text("synthetic-key")
            env["_GROQ_KEY_PATH"] = str(key)
            with patch("httpx.Client", Client):
                self.assertEqual(qa.semantic_action(env["_quick_llm"](qa.semantic_prompt("test"), qa.valid_semantic)), "tasks_open")
        options, url, body = captured[0]
        self.assertEqual(body["model"], "openai/gpt-oss-120b")
        self.assertTrue(body["response_format"]["json_schema"]["strict"])
        self.assertEqual(body["response_format"]["json_schema"]["name"], "npcore_read")
        self.assertFalse(options["trust_env"])
        self.assertEqual(len(captured), 1)

    def test_safe_http_failure_fallback_and_no_secret_log(self):
        env = load_provider()
        calls = []
        def fail(prompt):
            calls.append("groq")
            raise p.ProviderHTTPError(400, "secret-header")
        def fallback(prompt):
            calls.append("openrouter")
            return '{"action":"tasks_open"}'
        env.update(_quick_groq_llm=fail, _quick_openrouter_llm=fallback)
        output = StringIO()
        with redirect_stdout(output):
            self.assertEqual(qa.semantic_action(env["_quick_llm"](qa.semantic_prompt("test"), qa.valid_semantic)), "tasks_open")
        self.assertEqual(calls, ["groq","openrouter"])
        self.assertIn("HTTP 400", output.getvalue())
        self.assertNotIn("secret", output.getvalue())
        self.assertEqual(p.safe_failure(p.ProviderHTTPError(429,"60")), "HTTP 429 retry_after_seconds=60")
        self.assertEqual(p.safe_failure(ValueError("secret")), "ValueError")

if __name__ == "__main__":
    unittest.main()

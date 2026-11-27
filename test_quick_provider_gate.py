"""Deterministic cooldown, concurrency and fallback tests; no real network."""
import unittest
from datetime import datetime, timezone
from email.utils import format_datetime
from concurrent.futures import ThreadPoolExecutor
from threading import Event
import httpx
import quick_ai_provider as p
import quick_assistant as qa
from test_quick_ai_provider import load_provider

class GateTests(unittest.TestCase):
    def setUp(self):
        self.now = 1000
        self.gate = p.ProviderGate(lambda: self.now)
        self.env = load_provider()
        self.env["_quick_provider_gate"] = self.gate

    def run_llm(self):
        return self.env["_quick_llm"](qa.semantic_prompt("test"), qa.valid_semantic)

    def test_retry_after_numeric_and_http_date(self):
        self.assertEqual(p.retry_delay("7"), 7)
        date = format_datetime(datetime.fromtimestamp(1060, timezone.utc), usegmt=True)
        self.assertEqual(p.retry_delay(date, lambda: 1000), 60)
        self.assertEqual(p.retry_delay(date, lambda: 1100), 0)
        for value in ("secret", "-1", "1.5", None):
            self.assertIsNone(p.retry_delay(value))

    def test_rate_limit_fallback_and_recovery(self):
        calls = []
        def groq(prompt):
            calls.append("groq")
            if calls.count("groq") == 1:
                raise p.ProviderHTTPError(429, "7")
            return '{"action":"tasks_open"}'
        def fallback(prompt):
            calls.append("openrouter")
            return '{"action":"tasks_open"}'
        self.env.update(_quick_groq_llm=groq, _quick_openrouter_llm=fallback)
        self.run_llm()
        self.now += 6
        self.run_llm()
        self.assertEqual(calls, ["groq","openrouter","openrouter"])
        self.now += 1
        self.run_llm()
        self.assertEqual(calls[-1], "groq")

    def test_both_blocked_no_new_calls(self):
        calls = []
        def fail(prompt):
            calls.append("call")
            raise p.ProviderHTTPError(429)
        self.env.update(_quick_groq_llm=fail, _quick_openrouter_llm=fail)
        for _ in range(3):
            with self.assertRaisesRegex(ValueError, "Оба провайдера"):
                self.run_llm()
        self.assertEqual(len(calls), 2)
        self.now += 60
        with self.assertRaises(ValueError):
            self.run_llm()
        self.assertEqual(len(calls), 4)

    def test_failure_classes_and_prompt_errors(self):
        for error, expected in (
            (p.ProviderHTTPError(400),0), (ValueError("bad schema"),0),
            (p.ProviderHTTPError(429,"0"),1), (p.ProviderHTTPError(403),300),
            (p.ProviderHTTPError(503,"90"),90), (httpx.ConnectTimeout("private"),30),
            (TimeoutError(),30),
        ):
            gate = p.ProviderGate(lambda: self.now)
            self.assertIsNone(gate.acquire("Groq"))
            self.assertEqual(gate.release("Groq", error), expected)
            self.assertEqual(gate.acquire("Groq"), "cooldown_seconds="+str(expected) if expected else None)
            self.assertIsNone(gate.acquire("OpenRouter"))

    def test_concurrent_call_falls_back_without_waiting(self):
        started, finish = Event(), Event()
        calls = []
        def groq(prompt):
            calls.append("groq")
            started.set()
            if not finish.wait(5):
                raise RuntimeError("test timeout")
            return '{"action":"tasks_open"}'
        def fallback(prompt):
            calls.append("openrouter")
            return '{"action":"tasks_open"}'
        self.env.update(_quick_groq_llm=groq, _quick_openrouter_llm=fallback)
        with ThreadPoolExecutor(max_workers=2) as pool:
            pending = pool.submit(self.run_llm)
            try:
                self.assertTrue(started.wait(3))
                self.assertEqual(pool.submit(self.run_llm).result(timeout=3), '{"action":"tasks_open"}')
            finally:
                finish.set()
            self.assertEqual(pending.result(timeout=3), '{"action":"tasks_open"}')
        self.assertEqual(calls, ["groq","openrouter"])
        self.assertIsNone(self.gate.acquire("Groq"))

    def test_invalid_response_does_not_open_global_circuit(self):
        calls = []
        def first(prompt):
            calls.append("groq")
            return "invalid" if len(calls) == 1 else '{"action":"tasks_open"}'
        self.env.update(_quick_groq_llm=first,
                        _quick_openrouter_llm=lambda prompt: calls.append("backup") or '{"action":"tasks_open"}')
        self.run_llm()
        self.run_llm()
        self.assertEqual(calls, ["groq","backup","groq"])

if __name__ == "__main__":
    unittest.main()

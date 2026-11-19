"""NPCore GPT live session tests: no external API keys or network."""
import asyncio
import json
import time
import unittest
from unittest.mock import patch

import httpx
import miniapp_gpt_stream as L


ID = "a" * 32
MESSAGES = [{"role": "user", "content": "Тест"}]


def collect(session, after=0):
    async def read():
        data = []
        async for chunk in L._sse(session, after):
            if chunk.startswith("data:"):
                data.append(json.loads(chunk[5:].strip()))
        return data
    return asyncio.run(read())


class FakeStream:
    def __init__(self, status, chunks=None):
        self.response = httpx.Response(
            status,
            text="".join("data: " + json.dumps({
                "model": "fake-model", "choices": [{"delta": {"content": text}}]
            }) + "\n\n" for text in (chunks or [])) + "data: [DONE]\n\n",
            request=httpx.Request("POST", "https://fake.test/chat/completions"))
    def __enter__(self):
        return self.response
    def __exit__(self, *args):
        return False


class FakeClient:
    replies = []
    calls = []
    def __init__(self, **kwargs):
        pass
    def __enter__(self):
        return self
    def __exit__(self, *args):
        return False
    def stream(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        status, chunks = self.replies.pop(0)
        return FakeStream(status, chunks)


class LiveGPTTest(unittest.TestCase):
    def setUp(self):
        with L._LOCK:
            L._SESSIONS.clear()
        FakeClient.replies = []
        FakeClient.calls = []

    def tearDown(self):
        with L._LOCK:
            L._SESSIONS.clear()

    def test_sse_replays_only_unacknowledged_events(self):
        session = L.Session(1, ID, "fingerprint", MESSAGES, "")
        session.emit({"status": "processing"})
        session.emit({"delta": "При"})
        session.emit({"delta": "вет"})
        session.emit({"done": True, "model": "test"})
        full = collect(session)
        self.assertEqual([i["seq"] for i in full], [1, 2, 3, 4])
        after = collect(session, 2)
        self.assertEqual([i["seq"] for i in after], [3, 4])
        self.assertEqual("".join(i.get("delta", "") for i in full), "Привет")

    def test_one_provider_execution_for_same_request_id(self):
        calls = []
        def fake_run(session, *args):
            calls.append(session.request_id)
            session.emit({"delta": "Ответ"})
            session.emit({"done": True})
        with patch.object(L, "_run", side_effect=fake_run):
            a = L._create(1, ID, MESSAGES, "", "fake.key", lambda: None)
            b = L._create(1, ID, MESSAGES, "", "fake.key", lambda: None, resume_only=True)
            self.assertIs(a, b)
            for _ in range(100):
                if a.done:
                    break
                time.sleep(0.005)
            self.assertTrue(a.done)
        self.assertEqual(calls, [ID])

    def test_resuming_unknown_request_never_triggers_model(self):
        with self.assertRaises(LookupError):
            L._create(1, ID, MESSAGES, "", "fake.key", lambda: None, resume_only=True)
        self.assertFalse(L._SESSIONS)

    def test_account_isolation_and_payload_reuse_rejected(self):
        def noop(session, *args):
            session.emit({"done": True})
        with patch.object(L, "_run", side_effect=noop):
            a = L._create(1, ID, MESSAGES, "", "fake.key", lambda: None)
            b = L._create(2, ID, MESSAGES, "", "fake.key", lambda: None)
            self.assertIsNot(a, b)
            with self.assertRaisesRegex(ValueError, "другим вопросом"):
                L._create(1, ID, [{"role": "user", "content": "Иной"}], "",
                          "fake.key", lambda: None)

    def test_cancel_preserves_partial_and_stops_late_events(self):
        session = L.Session(1, ID, "fingerprint", MESSAGES, "")
        session.emit({"delta": "Начало"})
        session.stop()
        session.emit({"delta": "НЕ ДОЛЖНО ПОЯВИТЬСЯ"})
        values = collect(session)
        self.assertEqual(values[0]["delta"], "Начало")
        self.assertTrue(values[-1]["cancelled"])
        self.assertEqual(len(values), 2)

    def test_provider_streaming_emits_fragments_and_done(self):
        session = L.Session(1, ID, "fingerprint", MESSAGES, "")
        FakeClient.replies = [(200, ["При", "вет"])]
        with patch.object(L, "_providers", return_value=iter([
            ("https://fake.test/chat/completions", "groq", "FAKE", "fake-model", True)
        ])), patch.object(L.httpx, "Client", FakeClient), \
             patch.object(L.ai, "_success"), patch.object(L.ai, "_block"):
            L._run(session, "fake.key", lambda: None)
        values = collect(session)
        self.assertEqual([v.get("delta") for v in values if "delta" in v], ["При", "вет"])
        self.assertTrue(values[-1]["done"])
        self.assertEqual(values[-1]["model"], "fake-model")
        self.assertEqual(FakeClient.calls[0][2]["json"]["stream"], True)

    def test_provider_fallback_before_first_fragment(self):
        session = L.Session(1, ID, "fingerprint", MESSAGES, "")
        FakeClient.replies = [(503, []), (200, ["Второй"])]
        with patch.object(L, "_providers", return_value=iter([
            ("https://fake.test/first", "first", "FAKE", "first", False),
            ("https://fake.test/second", "second", "FAKE", "second", False),
        ])), patch.object(L.httpx, "Client", FakeClient), \
             patch.object(L.ai, "_success"), patch.object(L.ai, "_block"):
            L._run(session, "fake.key", lambda: None)
        self.assertEqual(len(FakeClient.calls), 2)
        self.assertEqual("".join(e.get("delta", "") for e in collect(session)), "Второй")

    def test_last_message_must_be_user(self):
        with self.assertRaises(ValueError):
            L._clean([{"role":"assistant", "content":"Нет вопроса"}])
        self.assertEqual(L._clean(MESSAGES), MESSAGES)


if __name__ == "__main__":
    unittest.main()

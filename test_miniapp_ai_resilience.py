"""Регрессия независимого AI-роутера NPCore MiniApp без внешних API."""
import asyncio
import json
import threading
import time
import unittest
from unittest.mock import patch

import httpx
import miniapp_ai_resilience as R


def response(url, code, text=None, model="testing", retry_after=None):
    request = httpx.Request("POST", url)
    headers = {"retry-after": retry_after} if retry_after else {}
    data = {"model": model, "choices": [{"message": {"content": text},
                                         "finish_reason": "stop"}]}
    return httpx.Response(code, json=data, headers=headers, request=request)


class MockClient:
    calls = []
    replies = []

    def __init__(self, proxy=None, timeout=None):
        self.proxy = proxy
        self.timeout = timeout

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def post(self, url, headers=None, json=None):
        self.calls.append((url, headers, json, self.timeout))
        if not self.replies:
            raise AssertionError("Лишний запрос к ИИ")
        code, content = self.replies.pop(0)
        return response(url, code, content, json["model"], "120" if code == 429 else None)


class MiniappAIResilienceTest(unittest.TestCase):
    def setUp(self):
        R._COOLDOWNS.clear()
        MockClient.calls = []
        MockClient.replies = []
        # Постнов Никита
        # Сохраняем настоящую функцию чтения ключа до подмены для изолированного теста.
        self.actual_key = R._key
        self.patcher = patch.object(R, "_key", side_effect=lambda paths: "FAKE-KEY")
        self.patcher.start()

    def tearDown(self):
        self.patcher.stop()
        R._COOLDOWNS.clear()

    def ask(self, model=""):
        return R.ask([{"role": "user", "content": "Привет"}], model,
                     proxy="socks5://test:1081", client_factory=MockClient)

    def test_groq_success_returns_answer(self):
        MockClient.replies = [(200, "Привет от Groq")]
        answer = self.ask()
        self.assertEqual(answer["content"], "Привет от Groq")
        self.assertEqual(answer["provider"], "groq")
        self.assertEqual(len(MockClient.calls), 1)

    def test_groq_403_switches_to_openrouter_and_skips_next_attempt(self):
        MockClient.replies = [(403, None), (200, "Ответ OpenRouter"),
                              (200, "Повторный ответ")]
        first = self.ask()
        second = self.ask()
        self.assertEqual(first["provider"], R.FREE_MODELS[0])
        self.assertEqual(second["content"], "Повторный ответ")
        self.assertEqual([call[0] for call in MockClient.calls],
                         [R.GROQ_URL, R.OPENROUTER_URL, R.OPENROUTER_URL])
        self.assertGreater(R.route_status()["groq"], 1200)

    def test_openrouter_only_skips_groq(self):
        MockClient.replies = [(200, "Без Groq")]
        result = self.ask("openrouter")
        self.assertEqual(result["content"], "Без Groq")
        self.assertEqual(MockClient.calls[0][0], R.OPENROUTER_URL)

    def test_429_skips_rate_limited_model_on_next_request(self):
        MockClient.replies = [(429, None), (200, "Резерв 2"),
                              (200, "Резерв 2 снова")]
        one = self.ask("openrouter")
        two = self.ask("openrouter")
        self.assertEqual(one["content"], "Резерв 2")
        self.assertEqual(two["content"], "Резерв 2 снова")
        self.assertEqual([c[2]["model"] for c in MockClient.calls],
                         [R.FREE_MODELS[0], R.FREE_MODELS[1], R.FREE_MODELS[1]])

    def test_empty_response_switches_to_next_model(self):
        MockClient.replies = [(200, ""), (200, "Полный ответ")]
        self.assertEqual(self.ask("openrouter")["content"], "Полный ответ")
        self.assertEqual(len(MockClient.calls), 2)

    def test_all_free_models_fail_with_readable_error(self):
        MockClient.replies = [(403, None)] + [(429, None)] * len(R.FREE_MODELS)
        with self.assertRaisesRegex(R.AIUnavailable, "временно недоступен"):
            self.ask()
        count = len(MockClient.calls)
        with self.assertRaisesRegex(R.AIUnavailable, "временно недоступен"):
            self.ask()
        self.assertEqual(count, len(MockClient.calls))

    def test_free_route_has_no_incompatible_reasoning_fields(self):
        MockClient.replies = [(200, "Ответ")]
        self.ask("openrouter")
        headers = MockClient.calls[0][1]
        body = MockClient.calls[0][2]
        self.assertNotIn("reasoning", body)
        self.assertNotIn("temperature", body)
        self.assertEqual(body["model"], R.FREE_MODELS[0])
        self.assertEqual(headers["Authorization"], "Bearer FAKE-KEY")

    def test_key_fallback_paths(self):
        with patch.object(R.Path, "read_text", autospec=True) as reader:
            reader.side_effect = [OSError(), "OPENROUTER-KEY\n"]
            value = self.actual_key(["/first", "/second"])
        self.assertEqual(value, "OPENROUTER-KEY")

    def test_limited_parallel_requests_report_busy(self):
        self.assertTrue(R._LIMIT.acquire(blocking=False))
        acquired = []
        try:
            for i in range(3):
                self.assertTrue(R._LIMIT.acquire(blocking=False))
                acquired.append(i)
            with self.assertRaisesRegex(R.AIUnavailable, "обрабатывает"):
                self.ask()
            self.assertEqual(MockClient.calls, [])
        finally:
            for _ in acquired:
                R._LIMIT.release()
            R._LIMIT.release()

    def test_old_global_fallback_bypasses_new_chat_only(self):
        import dashboard as D
        request = httpx.Request(
            "POST", R.GROQ_URL,
            headers={"X-NPCore-Direct-AI": "1"},
            json={"model": R.GROQ_DEFAULT_MODEL, "messages": []})
        self.assertIsNone(D._groq_fb_body(request))
        other = httpx.Request(
            "POST", R.GROQ_URL,
            json={"model": R.GROQ_DEFAULT_MODEL, "messages": []})
        self.assertIsInstance(D._groq_fb_body(other), dict)


class MiniappAPITest(unittest.TestCase):
    def test_api_gpt_uses_new_route(self):
        import dashboard as D
        reply = {"content": "Тестовый ответ", "model": "free-test", "provider": "openrouter"}
        with patch.object(R, "ask", return_value=reply) as fn:
            result = asyncio.run(D.api_gpt({"messages": [
                {"role": "user", "content": "Привет"}]}))
        self.assertEqual(result["content"], "Тестовый ответ")
        self.assertEqual(result["model"], "free-test")
        fn.assert_called_once()

    def test_stream_uses_same_route_and_sse_format(self):
        import dashboard as D
        reply = {"content": "Проверенный текст", "model": "free-test", "provider": "openrouter"}
        async def read():
            out = []
            async for part in D._gpt_stream_gen([{"role": "user", "content": "Привет"}]):
                if part.startswith("data: "):
                    out.append(json.loads(part.removeprefix("data: ").strip()))
            return out
        stream = [{"delta": reply["content"]},
                  {"done": True, "model": reply["model"]}]
        with patch.object(R, "stream_answer", return_value=iter(stream)) as fn:
            events = asyncio.run(read())
        self.assertEqual(events[0]["status"], "processing")
        self.assertEqual(events[1]["delta"], "Проверенный текст")
        self.assertTrue(events[-1]["done"])
        self.assertEqual(events[-1]["model"], "free-test")
        fn.assert_called_once()

    def test_stream_returns_error_without_hanging(self):
        import dashboard as D
        async def read():
            out = []
            async for part in D._gpt_stream_gen([{"role": "user", "content": "Привет"}]):
                if part.startswith("data: "):
                    out.append(json.loads(part.removeprefix("data: ").strip()))
            return out
        with patch.object(R, "stream_answer", side_effect=R.AIUnavailable("Резерв недоступен")):
            events = asyncio.run(read())
        self.assertEqual(events[0]["status"], "processing")
        self.assertEqual(events[1]["error"], "Резерв недоступен")
        self.assertTrue(events[-1]["done"])


    def test_stream_starts_immediately_and_sends_keepalives(self):
        import dashboard as D

        def slow_answer(*args, **kwargs):
            time.sleep(0.09)
            yield {"delta": "Ответ после ожидания"}
            yield {"done": True, "model": "free-test"}

        async def read():
            generator = D._gpt_stream_gen([{"role": "user", "content": "Привет"}])
            started = time.monotonic()
            first = await generator.__anext__()
            initial_delay = time.monotonic() - started
            parts = [first]
            async for part in generator:
                parts.append(part)
            return initial_delay, parts

        with patch.object(D, "_GPT_STREAM_HEARTBEAT_SECONDS", 0.02), \
             patch.object(R, "stream_answer", side_effect=slow_answer):
            initial_delay, parts = asyncio.run(read())
        self.assertLess(initial_delay, 0.5)
        self.assertIn('"status": "processing"', parts[0])
        self.assertTrue(any(item.startswith(": keepalive") for item in parts))
        self.assertTrue(any('"delta": "Ответ после ожидания"' in item for item in parts))
        self.assertIn('"done": true', parts[-1])

    def test_stream_unexpected_ai_failure_returns_sse_error(self):
        import dashboard as D
        async def read():
            out = []
            async for part in D._gpt_stream_gen([{"role": "user", "content": "Привет"}]):
                if part.startswith("data: "):
                    out.append(json.loads(part.removeprefix("data: ").strip()))
            return out
        with patch.object(R, "stream_answer", side_effect=RuntimeError("internal private details")):
            events = asyncio.run(read())
        self.assertEqual(events[0]["status"], "processing")
        self.assertIn("временно недоступен", events[1]["error"])
        self.assertNotIn("private details", events[1]["error"])
        self.assertTrue(events[-1]["done"])

    def test_api_gpt_unexpected_error_returns_json_not_500(self):
        import dashboard as D
        with patch.object(R, "ask", side_effect=RuntimeError("private details")):
            result = asyncio.run(D.api_gpt({"messages": [
                {"role": "user", "content": "Привет"}]}))
        self.assertIn("временно недоступен", result["error"])
        self.assertNotIn("private details", result["error"])
        self.assertEqual(result["content"], "")


if __name__ == "__main__":
    unittest.main()

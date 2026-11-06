import base64
import builtins
import io
import logging
import sys
import types
import unittest
from unittest.mock import patch

from test_quick_voice_diagnostics import load_function


class FakeTransportError(Exception):
    pass


class FakeTimeout(FakeTransportError):
    pass


class FakeResponse:
    def __init__(self, status=200, body=None):
        self.status_code = status
        self.body = body if body is not None else {"text": "Поставь напоминание завтра"}

    def json(self):
        return self.body


class FakeClient:
    def __init__(self, response=None, failure=None):
        self.response = response
        self.failure = failure
        self.requests = []

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def post(self, url, **kw):
        self.requests.append((url, kw))
        if self.failure:
            raise self.failure
        return self.response


class OpenRouterVoiceFallbackTests(unittest.TestCase):
    def run_openrouter(self, response=None, failure=None, key="OR-SECRET", proxy="socks5://127.0.0.1:1081", filename="voice.wav"):
        client = FakeClient(response=response or FakeResponse(), failure=failure)
        httpx = types.ModuleType("httpx")
        httpx.TransportError = FakeTransportError
        httpx.TimeoutException = FakeTimeout
        httpx.Client = lambda **kwargs: self._record_client_options(client, kwargs)
        env = {
            "_OR_KEY_PATH": "/fake/openrouter.key",
            "_groq_proxy_url": lambda: proxy,
            "log": logging.getLogger("test_openrouter_voice"),
        }
        fn = load_function("_openrouter_voice_transcribe", env)
        real_open = builtins.open

        def fake_open(path, *args, **kwargs):
            if path == "/fake/openrouter.key":
                if key is None:
                    raise FileNotFoundError(path)
                return io.StringIO(key)
            return real_open(path, *args, **kwargs)

        with patch.dict(sys.modules, {"httpx": httpx}), patch("builtins.open", fake_open):
            value = fn(b"test-wave-bytes", filename)
        return value, client

    @staticmethod
    def _record_client_options(client, options):
        client.options = options
        return client

    def test_success_sends_base64_json_over_existing_socks5(self):
        result, client = self.run_openrouter()
        self.assertEqual(result["text"], "Поставь напоминание завтра")
        self.assertEqual(result["provider"], "openrouter")
        self.assertEqual(client.options["proxy"], "socks5://127.0.0.1:1081")
        self.assertFalse(client.options["trust_env"])
        self.assertEqual(len(client.requests), 1)
        url, request = client.requests[0]
        self.assertEqual(url, "https://openrouter.ai/api/v1/audio/transcriptions")
        self.assertEqual(request["json"]["model"], "openai/whisper-large-v3")
        self.assertEqual(request["json"]["language"], "ru")
        self.assertEqual(request["json"]["input_audio"]["format"], "wav")
        self.assertEqual(
            base64.b64decode(request["json"]["input_audio"]["data"]),
            b"test-wave-bytes",
        )
        self.assertEqual(request["headers"]["Authorization"], "Bearer OR-SECRET")

    def test_key_is_never_logged_or_returned(self):
        result, client = self.run_openrouter(response=FakeResponse(403, {"error": "OR-SECRET"}))
        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "or_auth")
        self.assertNotIn("OR-SECRET", str(result))

    def test_credit_failure_is_distinct(self):
        result, _ = self.run_openrouter(response=FakeResponse(402, {}))
        self.assertEqual(result["code"], "or_credits")

    def test_missing_key_does_not_make_request(self):
        result, client = self.run_openrouter(key=None)
        self.assertEqual(result["code"], "or_key")
        self.assertEqual(client.requests, [])

    def test_missing_proxy_does_not_fall_back_to_direct_route(self):
        result, client = self.run_openrouter(proxy=None)
        self.assertEqual(result["code"], "or_proxy")
        self.assertEqual(client.requests, [])

    def test_timeout_and_transport_failures_are_explicit(self):
        for error, expected in [
            (FakeTimeout("secret ip"), "or_timeout"),
            (FakeTransportError("secret proxy"), "or_proxy"),
        ]:
            with self.subTest(code=expected):
                result, _ = self.run_openrouter(failure=error)
                self.assertEqual(result["code"], expected)
                self.assertNotIn("secret", str(result))

    def test_invalid_audio_format_is_not_submitted(self):
        result, client = self.run_openrouter(filename="voice.exe")
        self.assertEqual(result["code"], "or_audio")
        self.assertEqual(client.requests, [])

    def test_groq_success_skips_paid_fallback(self):
        wrapper = load_function("_whisper_transcribe_diagnostic", {
            "_groq_whisper_transcribe_diagnostic":
                lambda *_args: {"ok": True, "text": "Сработал Groq"},
            "_openrouter_voice_transcribe":
                lambda *_args: self.fail("OpenRouter must not be called"),
            "log": logging.getLogger("test_openrouter_voice"),
        })
        self.assertEqual(wrapper(b"audio", "voice.wav")["text"], "Сработал Groq")

    def test_paid_openrouter_audio_is_disabled_by_default(self):
        wrapper = load_function("_whisper_transcribe_diagnostic", {
            "_groq_whisper_transcribe_diagnostic":
                lambda *_args: {"ok": False, "code": "auth", "error": "Groq denied"},
            "_openrouter_voice_transcribe":
                lambda *_args: self.fail("OpenRouter audio must be explicitly enabled"),
            "log": logging.getLogger("test_openrouter_voice"),
        })
        with patch.dict("os.environ", {"NPCORE_OPENROUTER_STT_ENABLED": "0"}):
            result = wrapper(b"audio", "voice.wav")
        self.assertEqual(result["code"], "auth")
        self.assertEqual(result["error"], "Groq denied")

    def test_blocked_groq_falls_back_to_openrouter(self):
        requests = []
        def alternate(*args):
            requests.append(args)
            return {"ok": True, "text": "Результат OpenRouter"}
        wrapper = load_function("_whisper_transcribe_diagnostic", {
            "_groq_whisper_transcribe_diagnostic":
                lambda *_args: {"ok": False, "code": "auth"},
            "_openrouter_voice_transcribe": alternate,
            "log": logging.getLogger("test_openrouter_voice"),
        })
        with patch.dict("os.environ", {"NPCORE_OPENROUTER_STT_ENABLED": "1"}):
            answer = wrapper(b"audio", "nicholas.wav")
        self.assertEqual(answer["text"], "Результат OpenRouter")
        self.assertEqual(requests, [(b"audio", "nicholas.wav")])

    def test_invalid_audio_from_groq_is_not_retried(self):
        wrapper = load_function("_whisper_transcribe_diagnostic", {
            "_groq_whisper_transcribe_diagnostic":
                lambda *_args: {"ok": False, "code": "audio"},
            "_openrouter_voice_transcribe":
                lambda *_args: self.fail("Invalid audio must not be re-submitted"),
            "log": logging.getLogger("test_openrouter_voice"),
        })
        self.assertEqual(wrapper(b"bad", "bad.wav")["code"], "audio")

    def test_failed_fallback_returns_specific_error(self):
        wrapper = load_function("_whisper_transcribe_diagnostic", {
            "_groq_whisper_transcribe_diagnostic":
                lambda *_args: {"ok": False, "code": "auth"},
            "_openrouter_voice_transcribe":
                lambda *_args: {"ok": False, "code": "or_credits",
                                "error": "Недостаточно средств"},
            "log": logging.getLogger("test_openrouter_voice"),
        })
        with patch.dict("os.environ", {"NPCORE_OPENROUTER_STT_ENABLED": "1"}):
            self.assertEqual(wrapper(b"audio", "voice.wav")["code"], "or_credits")


if __name__ == "__main__":
    unittest.main()

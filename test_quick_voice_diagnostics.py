import ast
import asyncio
import builtins
import io
import logging
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch


SOURCE = Path(__file__).with_name("dashboard.py").read_text(encoding="utf-8")
TREE = ast.parse(SOURCE)


def load_function(name, scope):
    node = next(
        item for item in TREE.body
        if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef))
        and item.name == name
    )
    env = dict(scope)
    exec(compile(ast.Module(body=[node], type_ignores=[]),
                 "dashboard.py", "exec"), env)
    return env[name]


class ProxyError(Exception):
    pass


class ConnectError(Exception):
    pass


class TimeoutException(Exception):
    pass


class HTTPError(Exception):
    pass


class Response:
    def __init__(self, status=200, text="Позвонить домой"):
        self.status_code = status
        self.text = text


class Client:
    def __init__(self, response=None, failure=None):
        self.response = response
        self.failure = failure
        self.posts = []

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def post(self, url, **kwargs):
        self.posts.append((url, kwargs))
        if self.failure:
            raise self.failure
        return self.response


class VoiceDiagnosticTests(unittest.TestCase):
    def transcribe(self, response=None, failure=None, key="secret"):
        client = Client(response=response, failure=failure)
        httpx = types.ModuleType("httpx")
        httpx.ProxyError = ProxyError
        httpx.ConnectError = ConnectError
        httpx.TimeoutException = TimeoutException
        httpx.HTTPError = HTTPError
        httpx.Client = lambda **kwargs: client
        env = {
            "_GROQ_KEY_PATH": "/fake/groq.key",
            "_groq_proxy_url": lambda: "socks5://127.0.0.1:1081",
            "log": logging.getLogger("test_quick_voice"),
        }
        fn = load_function("_groq_whisper_transcribe_diagnostic", env)
        real_open = builtins.open

        def fake_open(path, *args, **kwargs):
            if path == "/fake/groq.key":
                if key is None:
                    raise FileNotFoundError(path)
                return io.StringIO(key)
            return real_open(path, *args, **kwargs)

        with patch.dict(sys.modules, {"httpx": httpx}), patch("builtins.open", fake_open):
            result = fn(b"fake audio", "voice.ogg")
        return result, client

    def test_success_preserves_transcription_and_uses_russian_model(self):
        result, client = self.transcribe(response=Response())
        self.assertEqual(result, {"ok": True, "text": "Позвонить домой"})
        self.assertEqual(len(client.posts), 1)
        url, request = client.posts[0]
        self.assertEqual(url, "https://api.groq.com/openai/v1/audio/transcriptions")
        self.assertEqual(request["data"]["model"], "whisper-large-v3")
        self.assertEqual(request["data"]["language"], "ru")
        self.assertEqual(request["files"]["file"][0], "voice.ogg")

    def test_unavailable_key_is_reported_without_secret(self):
        result, client = self.transcribe(key=None)
        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "key")
        self.assertFalse(client.posts)

    def test_bad_key_and_rate_limit_are_distinct(self):
        for status, code in [(401, "auth"), (403, "auth"), (429, "rate_limit")]:
            with self.subTest(status=status):
                result, _ = self.transcribe(response=Response(status, "private error"))
                self.assertFalse(result["ok"])
                self.assertEqual(result["code"], code)
                self.assertNotIn("private error", str(result))
                self.assertNotIn("secret", str(result))

    def test_proxy_connection_timeout_and_http_failures(self):
        for failure, code in [
            (ProxyError("private socks target"), "proxy"),
            (ConnectError("private host"), "connection"),
            (TimeoutException("expired"), "timeout"),
            (HTTPError("transport"), "network"),
        ]:
            with self.subTest(code=code):
                result, _ = self.transcribe(failure=failure)
                self.assertEqual(result["code"], code)
                self.assertNotIn("private", str(result))

    def test_empty_audio_result_and_provider_failure(self):
        empty, _ = self.transcribe(response=Response(200, " "))
        self.assertEqual(empty["code"], "empty")
        unavailable, _ = self.transcribe(response=Response(503))
        self.assertEqual(unavailable["code"], "provider")

    def test_legacy_voice_note_api_keeps_returning_text(self):
        fn = load_function("_whisper_transcribe", {
            "_whisper_transcribe_diagnostic":
                lambda *args: {"ok": False, "error": "не доступен"},
        })
        self.assertEqual(fn(b"voice", "voice.webm"), "")
        fn_ok = load_function("_whisper_transcribe", {
            "_whisper_transcribe_diagnostic":
                lambda *args: {"ok": True, "text": "Привет"},
        })
        self.assertEqual(fn_ok(b"voice", "voice.webm"), "Привет")

    def test_quick_voice_propagates_server_cause_without_data_loss(self):
        class DummyApp:
            def post(self, _route):
                return lambda fn: fn

        class FakeFile:
            filename = "voice.webm"

            async def read(self):
                return b"recorded-audio"

        env = {
            "app": DummyApp(),
            "UploadFile": FakeFile,
            "File": lambda *_args: None,
            "_ATTACH_MAX_BYTES": 1024 * 1024,
            "_safe_filename": lambda name: name,
            "_fix_audio_duration": lambda raw, ext: (raw, ext, "audio/webm"),
            "_whisper_transcribe_diagnostic":
                lambda *_args: {"ok": False, "code": "proxy",
                                "error": "Не работает VPN-прокси сервера NPCore"},
            "_quick_voice_valid_text": lambda text: bool(text.strip()),
            "asyncio": asyncio,
        }
        endpoint = load_function("api_quick_voice", env)
        result = asyncio.run(endpoint(FakeFile()))
        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "proxy")
        self.assertIn("VPN", result["error"])


if __name__ == "__main__":
    unittest.main()

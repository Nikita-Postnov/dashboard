# НП: Проверяем запрос GPT к резервной модели без сети.
import httpx
import dashboard as D


def test_gpt_openrouter_uses_working_model_and_key(monkeypatch):
    captured = {}

    class FakeClient:
        def __init__(self, **kwargs):
            captured["client"] = kwargs

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, headers, json):
            captured["url"] = url
            captured["headers"] = headers
            captured["body"] = json
            return httpx.Response(
                200,
                json={
                    "choices": [{
                        "message": {"content": "Привет!"}
                    }]
                },
                request=httpx.Request("POST", url),
            )

    def fake_open(path, *args, **kwargs):
        assert path == "/root/.config/npcore/openrouter.key"
        from io import StringIO
        return StringIO("TEST-KEY")

    monkeypatch.setattr("builtins.open", fake_open)
    monkeypatch.setattr(httpx, "Client", FakeClient)
    monkeypatch.setattr(D, "_groq_proxy_url", lambda: "http://proxy.invalid:8080")

    result = D._gpt_call(
        [{"role": "user", "content": "Привет"}],
        "openrouter",
    )

    assert result["content"] == "Привет!"
    assert result["model"] == "nemotron-3-ultra-550b"
    assert captured["headers"]["Authorization"] == "Bearer TEST-KEY"
    assert captured["body"]["model"] == (
        "nvidia/nemotron-3-ultra-550b-a55b:free"
    )
    assert captured["body"]["messages"][-1]["content"] == "Привет"
    assert captured["url"] == "https://openrouter.ai/api/v1/chat/completions"


def test_general_fallback_uses_working_model():
    assert D._OR_MODEL == "nvidia/nemotron-3-ultra-550b-a55b:free"
    assert D._OR_KEY_PATH == "/root/.config/npcore/openrouter.key"

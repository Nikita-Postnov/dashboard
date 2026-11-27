"""НП: Проверка резервного ИИ быстрого добавления."""

import json
import pytest
import dashboard as D


VALID = json.dumps(
    {"items": [{"type": "reminder",
                "text": "Пройти тест",
                "when": "2026-11-02 20:00"}]},
    ensure_ascii=False,
)


@pytest.fixture(autouse=True)
def fresh_gate(monkeypatch):
    from quick_ai_provider import ProviderGate
    monkeypatch.setattr(D, "_quick_provider_gate", ProviderGate(), raising=False)


def test_groq_success_skips_openrouter(monkeypatch):
    calls = []
    monkeypatch.setattr(
        D, "_quick_groq_llm",
        lambda prompt: calls.append("groq") or VALID,
    )
    monkeypatch.setattr(
        D, "_quick_openrouter_llm",
        lambda prompt: calls.append("openrouter") or VALID,
    )

    assert D._quick_llm("test") == VALID
    assert calls == ["groq"]


@pytest.mark.parametrize("failure", [
    "exception", "invalid_json", "empty_items", "invalid_item",
])
def test_openrouter_used_after_groq_failure(monkeypatch, failure):
    calls = []

    def groq(prompt):
        calls.append("groq")
        if failure == "exception":
            raise TimeoutError("timeout")
        if failure == "invalid_json":
            return "broken json"
        if failure == "empty_items":
            return '{"items":[]}'
        return '{"items":[{"type":"unknown","text":"test"}]}'

    def openrouter(prompt):
        calls.append("openrouter")
        return VALID

    monkeypatch.setattr(D, "_quick_groq_llm", groq)
    monkeypatch.setattr(D, "_quick_openrouter_llm", openrouter)

    assert D._quick_llm("test") == VALID
    assert calls == ["groq", "openrouter"]


def test_both_providers_fail(monkeypatch):
    calls = []

    def fail_groq(prompt):
        calls.append("groq")
        raise TimeoutError()

    def fail_openrouter(prompt):
        calls.append("openrouter")
        raise ValueError("HTTP 429")

    monkeypatch.setattr(D, "_quick_groq_llm", fail_groq)
    monkeypatch.setattr(D, "_quick_openrouter_llm", fail_openrouter)

    with pytest.raises(ValueError, match="Оба провайдера"):
        D._quick_llm("test")

    assert calls == ["groq", "openrouter"]


def test_openrouter_uses_free_model_and_proxy(monkeypatch, tmp_path):
    from pathlib import Path

    original_read = Path.read_text

    def read_key(self, *args, **kwargs):
        if str(self).endswith("/openrouter.key"):
            return "test-secret"
        return original_read(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read_key)
    monkeypatch.setattr(D, "_groq_proxy_url",
                        lambda: "http://127.0.0.1:8080")

    import httpx

    captured = {}

    class FakeResponse:
        status_code = 200

        def json(self):
            return {"choices": [{"message": {"content": VALID}}]}

    class FakeClient:
        def __init__(self, **kwargs):
            captured["client"] = kwargs

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, headers=None, json=None):
            captured["url"] = url
            captured["headers"] = headers
            captured["body"] = json
            return FakeResponse()

    monkeypatch.setattr(httpx, "Client", FakeClient)

    assert D._quick_openrouter_llm("test") == VALID
    assert captured["client"]["proxy"] == "http://127.0.0.1:8080"
    assert captured["body"]["model"].endswith(":free")
    assert "response_format" not in captured["body"]
    assert captured["headers"]["Authorization"] == "Bearer test-secret"

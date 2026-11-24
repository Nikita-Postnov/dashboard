"""GROQFALLBACK v1: Groq не пускает IP VPN (403), 429, 5xx, обрыв — тот же текстовый запрос уходит в OpenRouter,
вызывающий код получает обычный ответ. Сеть подменена на уровне транспорта httpx — через настоящие функции MiniApp."""
import json
import os
import sys

import httpx
import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D

GROQ = "https://api.groq.com/openai/v1/chat/completions"


def _ok(text):
    return {"choices": [{"message": {"role": "assistant", "content": text}}]}


@pytest.fixture
def net(monkeypatch, tmp_path):
    """Подменённая сеть: ответы по хосту; журнал всех запросов."""
    (tmp_path / "or.txt").write_text("OR-KEY")
    (tmp_path / "groq.txt").write_text("GROQ-KEY")
    monkeypatch.setattr(D, "_OR_KEY_PATH", str(tmp_path / "or.txt"))
    monkeypatch.setattr(D, "_GROQ_KEY_PATH", str(tmp_path / "groq.txt"))
    monkeypatch.setattr(D, "_groq_proxy_url", lambda: "http://127.0.0.1:1086")
    st = {"groq": (403, {"error": {"message": "Access denied. Please check your network settings."}}),
          "or": [(200, _ok("ответ OpenRouter"))], "log": []}

    def answer(request):
        body = json.loads(request.content or b"{}") if request.method == "POST" and request.headers.get(
            "content-type", "").startswith("application/json") else {}
        st["log"].append((request.url.host, request.url.path, body, request.headers.get("authorization")))
        if request.url.host == "api.groq.com":
            g = st["groq"]
            if isinstance(g, Exception):
                raise g
            if request.url.path.endswith("/chat/completions") and body.get("stream") and g[0] == 200:
                return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"groq"}}]}\n\ndata: [DONE]\n\n')
            return httpx.Response(g[0], json=g[1])
        if request.url.host == "openrouter.ai":
            code, js = st["or"].pop(0) if len(st["or"]) > 1 else st["or"][0]
            if body.get("stream") and code == 200:
                return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"из OpenRouter"}}]}\n\ndata: [DONE]\n\n')
            return httpx.Response(code, json=js)
        raise AssertionError(request.url)

    def h(self, request):
        r = answer(request)
        r.request = request
        return r

    async def ah(self, request):
        r = answer(request)
        r.request = request
        return r
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", h)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", ah)
    return st


def test_403_goes_to_openrouter_transparently(net):
    with httpx.Client() as c:
        r = c.post(GROQ, headers={"Authorization": "Bearer GROQ-KEY"},
                   json={"model": "openai/gpt-oss-120b", "messages": [{"role": "user", "content": "hi"}],
                         "reasoning_effort": "high", "temperature": 0.1})
    assert r.status_code == 200 and r.json()["choices"][0]["message"]["content"] == "ответ OpenRouter"
    host, path, body, auth = net["log"][-1]
    assert host == "openrouter.ai" and auth == "Bearer OR-KEY" and body["model"] == D._OR_MODEL
    assert "reasoning_effort" not in body and body["messages"] == [{"role": "user", "content": "hi"}]


@pytest.mark.parametrize("code", [429, 500, 503])
def test_other_failures_also_fall_back(net, code):
    net["groq"] = (code, {"error": {"message": "x"}})
    with httpx.Client() as c:
        r = c.post(GROQ, json={"model": "m", "messages": []})
    assert r.status_code == 200 and net["log"][-1][0] == "openrouter.ai"


def test_connect_error_falls_back(net):
    net["groq"] = httpx.ConnectError("tunnel down")
    with httpx.Client() as c:
        r = c.post(GROQ, json={"model": "m", "messages": []})
    assert r.json()["choices"][0]["message"]["content"] == "ответ OpenRouter"


def test_groq_ok_no_openrouter(net):
    net["groq"] = (200, _ok("groq"))
    with httpx.Client() as c:
        r = c.post(GROQ, json={"model": "m", "messages": []})
    assert r.json()["choices"][0]["message"]["content"] == "groq" and [x[0] for x in net["log"]] == ["api.groq.com"]


def test_json_mode_retried_without_response_format(net):
    net["or"] = [(400, {"error": "response_format unsupported"}), (200, _ok('{"a": 1}'))]
    with httpx.Client() as c:
        r = c.post(GROQ, json={"model": "m", "messages": [], "response_format": {"type": "json_object"}})
    assert r.status_code == 200
    ors = [x for x in net["log"] if x[0] == "openrouter.ai"]
    assert "response_format" in ors[0][2] and "response_format" not in ors[1][2]


def test_both_down_returns_original_error(net):
    net["or"] = [(503, {"error": "busy"})]
    with httpx.Client() as c:
        r = c.post(GROQ, json={"model": "m", "messages": []})
    assert r.status_code == 403 and "Access denied" in r.text            # вызывающий код обработает как раньше


def test_speech_and_other_hosts_untouched(net):
    with httpx.Client() as c:
        r = c.post("https://api.groq.com/openai/v1/audio/transcriptions", files={"file": ("a.ogg", b"x")},
                   data={"model": "whisper-large-v3"})
    assert r.status_code == 403 and all(x[0] == "api.groq.com" for x in net["log"])


def test_async_stream_gpt_chat(net):
    import asyncio

    async def go():
        out = []
        async with httpx.AsyncClient() as c:
            async with c.stream("POST", GROQ, json={"model": "m", "messages": [], "stream": True}) as r:
                async for line in r.aiter_lines():
                    out.append(line)
        return r.status_code, out
    code, lines = asyncio.run(go())
    assert code == 200 and any("из OpenRouter" in x for x in lines)


def test_real_miniapp_functions_survive_groq_403(net):
    """Настоящие функции MiniApp — ✨ быстрая запись и значение слова от ИИ — работают при 403 от Groq."""
    net["or"] = [(200, _ok('{"items": [{"type": "todo", "text": "купить хлеб", "when": null}]}'))]
    raw = D._quick_llm("купить хлеб")
    assert "купить хлеб" in raw
    net["or"] = [(200, _ok('{"exists": true, "definition": "кратковременный", "example": "", "synonyms": []}'))]
    assert D._word_explain_ai("эфемерный")["definition"] == "кратковременный"
    assert D._GROQ_FB_STATS["ok"] >= 2 and "HTTP 403" in D._GROQ_FB_STATS["last"]

def test_async_json_mode_retried_without_response_format(net):
    """Async fallback retries the payload without a direct network connection."""
    import asyncio

    net["or"] = [(400, {"error": "response_format unsupported"}),
                 (200, _ok('{"a": 1}'))]

    async def send():
        async with httpx.AsyncClient() as client:
            return await client.post(GROQ, json={
                "model": "m", "messages": [],
                "response_format": {"type": "json_object"},
            })

    response = asyncio.run(send())
    assert response.status_code == 200
    openrouter = [entry for entry in net["log"] if entry[0] == "openrouter.ai"]
    assert len(openrouter) == 2
    assert "response_format" in openrouter[0][2]
    assert "response_format" not in openrouter[1][2]


def test_browsec_missing_proxy_never_attempts_direct_connection(monkeypatch):
    """OpenRouter fallback must fail closed when the VPN proxy is unconfigured."""
    import asyncio
    monkeypatch.setattr(D, "_groq_proxy_url", lambda: None)
    monkeypatch.setattr(D, "_groq_fb_requests",
                        lambda _body: [(b'{"messages":[]}', {})])

    def forbid_client(*args, **kwargs):
        raise AssertionError("HTTPX client must not be constructed without proxy")

    monkeypatch.setattr(httpx, "Client", forbid_client)
    monkeypatch.setattr(httpx, "AsyncClient", forbid_client)
    assert D._groq_fb_sync({}, "vpn unavailable") is None
    assert asyncio.run(D._groq_fb_async({}, "vpn unavailable")) is None


def test_browsec_failed_proxy_is_not_retried_directly(monkeypatch):
    """A failed SOCKS5 hop must never be replaced with a direct HTTPX client."""
    import asyncio
    proxy_url = "socks5://127.0.0.1:1086"
    monkeypatch.setattr(D, "_groq_proxy_url", lambda: proxy_url)
    monkeypatch.setattr(D, "_groq_fb_requests",
                        lambda _body: [(b'{"messages":[]}', {})])
    created = []

    class SyncClient:
        def __init__(self, **kwargs):
            created.append(("sync", kwargs))
        def __enter__(self):
            return self
        def __exit__(self, *args):
            pass
        def post(self, *args, **kwargs):
            raise httpx.ConnectError("Browsec unavailable")

    class AsyncClient:
        def __init__(self, **kwargs):
            created.append(("async", kwargs))
        async def __aenter__(self):
            return self
        async def __aexit__(self, *args):
            pass
        async def post(self, *args, **kwargs):
            raise httpx.ConnectError("Browsec unavailable")

    monkeypatch.setattr(httpx, "Client", SyncClient)
    monkeypatch.setattr(httpx, "AsyncClient", AsyncClient)
    assert D._groq_fb_sync({}, "vpn unavailable") is None
    assert asyncio.run(D._groq_fb_async({}, "vpn unavailable")) is None
    assert [name for name, _ in created] == ["sync", "async"]
    assert all(kwargs["proxy"] == proxy_url and
               kwargs["trust_env"] is False
               for _, kwargs in created)

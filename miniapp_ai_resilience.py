"""Отказоустойчивый текстовый ИИ для NPCore MiniApp.

Модуль применяется только в API /api/gpt и /api/gpt/stream.
Платные модели не выбираются автоматически, ключи и тексты не пишутся в журнал.
"""
from __future__ import annotations

import threading
import time
from pathlib import Path

import httpx
from miniapp_answer_format import apply_reply_format, prepare_messages


GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"
GROQ_DEFAULT_MODEL = "openai/gpt-oss-120b"
FREE_MODELS = (
    "inclusionai/ling-3.2-flash:free",
    "openrouter/free",
    "nvidia/nemotron-3-ultra-550b-a55b:free",
)
OPENROUTER_KEYS = (
    "/root/.config/npcore/openrouter.key",
    "/root/telegram_bot/Data/openrouter_key.txt",
)
_SYSTEM = ("Ты — полезный AI-ассистент. Отвечай ясно и по делу на русском. "
           "Можешь использовать Markdown.")
_COOLDOWNS: dict[str, float] = {}
_LOCK = threading.Lock()
_LIMIT = threading.BoundedSemaphore(4)


class AIUnavailable(RuntimeError):
    """Временный отказ всех доступных ИИ-маршрутов."""


def _key(paths):
    for path in paths:
        try:
            value = Path(path).read_text(encoding="utf-8").strip()
            if value:
                return value
        except (OSError, UnicodeError):
            continue
    return ""


def _wait_seconds(provider):
    with _LOCK:
        return max(0, int(_COOLDOWNS.get(provider, 0.0) - time.monotonic()))


def _block(provider, status=None, retry_after=""):
    if status in (401, 403):
        seconds = 1800
    elif status in (400, 404, 410):
        seconds = 1800
    elif status == 429:
        try:
            seconds = max(90, min(3600, int(float(retry_after))))
        except (TypeError, ValueError, OverflowError):
            seconds = 180
    elif status in (500, 502, 503, 504):
        seconds = 60
    else:
        seconds = 35
    with _LOCK:
        _COOLDOWNS[provider] = time.monotonic() + seconds


def _success(provider):
    with _LOCK:
        _COOLDOWNS.pop(provider, None)


def _content(response):
    data = response.json()
    choices = data.get("choices") or []
    message = (choices[0].get("message") or {}) if choices else {}
    value = message.get("content")
    if isinstance(value, list):
        value = "".join(part.get("text", "") for part in value
                        if isinstance(part, dict) and isinstance(part.get("text"), str))
    if not isinstance(value, str) or not value.strip():
        raise ValueError("пустой ответ модели")
    return value.strip(), str(data.get("model") or "")


def _try_one(url, provider, key, model, messages, proxy, timeout, direct=False,
             client_factory=httpx.Client):
    # Постнов Никита
    # Маркер обходит старый глобальный Groq-перехватчик, чтобы не дублировать fallback.
    headers = {"Authorization": "Bearer " + key,
               "Content-Type": "application/json"}
    if direct:
        headers["X-NPCore-Direct-AI"] = "1"
    body = {"model": model, "messages": messages, "max_tokens": 2048}
    if direct:
        body["temperature"] = 0.6
    with client_factory(proxy=proxy, timeout=timeout) as client:
        response = client.post(url, headers=headers, json=body)
    if response.status_code != 200:
        _block(provider, response.status_code, response.headers.get("retry-after", ""))
        raise AIUnavailable("HTTP " + str(response.status_code))
    try:
        text, actual_model = _content(response)
    except (ValueError, KeyError, TypeError):
        _block(provider)
        raise AIUnavailable("пустой ответ") from None
    _success(provider)
    return {"content": text, "model": actual_model or model, "provider": provider}


def route_status():
    """Диагностика без API-ключей и персонального содержимого."""
    with _LOCK:
        now = time.monotonic()
        return {name: int(until - now) for name, until in _COOLDOWNS.items()
                if until > now}


def ask(messages, model="", *, groq_key_path="/root/telegram_bot/Data/groq_key.txt",
        proxy=None, key_paths=OPENROUTER_KEYS, client_factory=httpx.Client):
    """Общий маршрут для обычного и потокового чата MiniApp.

    Ответ всегда содержит непустой текст либо возбуждает AIUnavailable.
    """
    if not _LIMIT.acquire(blocking=False):
        raise AIUnavailable("ИИ обрабатывает другие запросы. Повтори через несколько секунд.")
    try:
        # Постнов Никита
        # Формат последнего запроса одинаково применяется ко всем провайдерам.
        full = prepare_messages(messages)
        requested = str(model or "").strip()
        deadline = time.monotonic() + 38.0
        failures = []
        groq_key = _key((groq_key_path,))
        or_key = _key(key_paths)
        if requested != "openrouter" and groq_key and not _wait_seconds("groq"):
            try:
                return apply_reply_format(
                    _try_one(GROQ_URL, "groq", groq_key,
                             requested or GROQ_DEFAULT_MODEL, full, proxy,
                             10.0, direct=True, client_factory=client_factory),
                    messages)
            except (httpx.HTTPError, OSError, AIUnavailable) as exc:
                if isinstance(exc, (httpx.HTTPError, OSError)):
                    _block("groq")
                failures.append("Groq " + type(exc).__name__)
        if or_key:
            for selected in FREE_MODELS:
                if _wait_seconds(selected):
                    continue
                remaining = deadline - time.monotonic()
                if remaining < 3.0:
                    break
                try:
                    return apply_reply_format(
                        _try_one(OPENROUTER_URL, selected, or_key,
                                 selected, full, proxy, min(10.0, remaining),
                                 client_factory=client_factory), messages)
                except (httpx.HTTPError, OSError, AIUnavailable) as exc:
                    if isinstance(exc, (httpx.HTTPError, OSError)):
                        _block(selected)
                    failures.append(selected + " " + type(exc).__name__)
        # Постнов Никита
        # Понятное сообщение показывается даже при полном отказе бесплатных провайдеров.
        if not (groq_key or or_key):
            raise AIUnavailable("ИИ не настроен: отсутствуют ключи провайдеров.")
        raise AIUnavailable("ИИ временно недоступен. Бесплатные модели ограничены или не отвечают. "
                            "Попробуй немного позже.")
    finally:
        _LIMIT.release()


def stream_answer(messages, model="", *, groq_key_path="/root/telegram_bot/Data/groq_key.txt",
                  proxy=None, key_paths=OPENROUTER_KEYS, client_factory=httpx.Client,
                  cancel=None):
    """Yield real provider deltas; fallback is allowed only before any text is emitted.

    Formatting-sensitive prompts are buffered until apply_reply_format completes,
    so no provisional text contradicts a final one-sentence/brief response.
    """
    import json
    from miniapp_answer_format import _mode

    if not _LIMIT.acquire(blocking=False):
        raise AIUnavailable("ИИ обрабатывает другие запросы. Повтори через несколько секунд.")
    try:
        full = prepare_messages(messages)
        sensitive = any(_mode(messages)[:3])
        requested = str(model or "").strip()
        deadline = time.monotonic() + 38.0
        groq_key = _key((groq_key_path,))
        or_key = _key(key_paths)
        choices = []
        if requested != "openrouter" and groq_key and not _wait_seconds("groq"):
            choices.append((GROQ_URL,"groq",groq_key,requested or GROQ_DEFAULT_MODEL,True))
        if or_key:
            choices.extend((OPENROUTER_URL,m,or_key,m,False)
                           for m in FREE_MODELS if not _wait_seconds(m))
        if not choices:
            raise AIUnavailable("ИИ временно недоступен или не настроен.")
        for url, provider, key, selected, direct in choices:
            if cancel is not None and cancel.is_set():
                return
            remaining = deadline - time.monotonic()
            if remaining < 3:
                break
            headers = {"Authorization":"Bearer " + key,
                       "Content-Type":"application/json"}
            body = {"model":selected,"messages":full,"max_tokens":2048,"stream":True}
            if direct:
                headers["X-NPCore-Direct-AI"] = "1"
                body["temperature"] = 0.6
            parts = []
            emitted = False
            actual_model = selected
            try:
                with client_factory(proxy=proxy, timeout=min(10.0,remaining)) as client:
                    with client.stream("POST",url,headers=headers,json=body) as response:
                        if response.status_code != 200:
                            _block(provider,response.status_code,response.headers.get("retry-after",""))
                            raise AIUnavailable("HTTP " + str(response.status_code))
                        ended = False
                        for line in response.iter_lines():
                            if cancel is not None and cancel.is_set():
                                return
                            if not line.startswith('data:'):
                                continue
                            raw = line[5:].strip()
                            if raw == '[DONE]':
                                ended = True
                                break
                            try:
                                packet = json.loads(raw)
                            except (ValueError, TypeError):
                                continue
                            if packet.get('error'):
                                raise AIUnavailable('Ошибка потокового ответа модели')
                            if packet.get('model'):
                                actual_model = str(packet['model'])
                            for choice in packet.get('choices') or []:
                                delta = (choice.get('delta') or {}).get('content')
                                if isinstance(delta, str) and delta:
                                    parts.append(delta)
                                    if not sensitive:
                                        emitted = True
                                        yield {"delta": delta}
                        if not ended:
                            raise AIUnavailable("Незавершённый поток модели")
                content = ''.join(parts).strip()
                if not content:
                    raise AIUnavailable("Пустой ответ модели")
                _success(provider)
                formatted = apply_reply_format(
                    {"content":content,"model":actual_model,"provider":provider},messages)
                if sensitive:
                    yield {"delta":formatted["content"]}
                yield {"done":True,"model":actual_model}
                return
            except (httpx.HTTPError,OSError,AIUnavailable,ValueError,KeyError,TypeError) as exc:
                if emitted:
                    raise AIUnavailable("Поток модели прервался. Частичный ответ сохранён.") from None
                if isinstance(exc,(httpx.HTTPError,OSError)):
                    _block(provider)
                continue
        raise AIUnavailable("ИИ временно недоступен. Бесплатные модели ограничены или не отвечают.")
    finally:
        _LIMIT.release()

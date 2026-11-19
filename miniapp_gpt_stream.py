"""Resumable, account-scoped GPT SSE for NPCore MiniApp.

Existing /api/gpt and /api/gpt/stream remain unchanged. Reusing a request ID
replays events instead of repeating a provider request. No prompts are logged.
In-flight sessions are in memory and do not survive dashboard restarts.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import threading
import time
from dataclasses import dataclass, field
from typing import Callable

import httpx
from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse

import miniapp_ai_resilience as ai
from miniapp_answer_format import apply_reply_format, prepare_messages

_ID = re.compile(r"^[a-f0-9]{32}$")
_SESSIONS = {}
_LOCK = threading.Lock()
_TTL = 900
_MAX_SESSIONS = 100
_ACTIVE_PER_USER = 2


@dataclass
class Session:
    user: int
    request_id: str
    fingerprint: str
    messages: list
    model: str
    created: float = field(default_factory=time.monotonic)
    touched: float = field(default_factory=time.monotonic)
    events: list = field(default_factory=list)
    done: bool = False
    cancel: threading.Event = field(default_factory=threading.Event)
    lock: threading.Condition = field(default_factory=threading.Condition)

    def emit(self, event: dict):
        with self.lock:
            if self.done:
                return
            record = {"seq": len(self.events) + 1, **event}
            self.events.append(record)
            if event.get("done"):
                self.done = True
            self.touched = time.monotonic()
            self.lock.notify_all()

    def stop(self):
        self.cancel.set()
        self.emit({"cancelled": True, "done": True})

    def wait(self, after: int, timeout: float):
        with self.lock:
            if not self.done and len(self.events) <= after:
                self.lock.wait(timeout)
            self.touched = time.monotonic()
            return self.events[after:], self.done


def _clean(raw):
    if not isinstance(raw, list) or not raw:
        raise ValueError("Пустой запрос")
    result = []
    for item in raw[-20:]:
        if not isinstance(item, dict):
            continue
        role, content = item.get("role"), item.get("content")
        if role in ("user", "assistant") and isinstance(content, str) and content.strip():
            result.append({"role": role, "content": content.strip()[:8000]})
    if not result or result[-1]["role"] != "user":
        raise ValueError("Последнее сообщение должно быть вопросом")
    return result


def _fingerprint(messages, model):
    value = json.dumps([messages, model], ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _cleanup(now):
    for key, session in list(_SESSIONS.items()):
        if session.done and now - session.touched > _TTL:
            _SESSIONS.pop(key, None)


def _create(uid, identifier, messages, model, groq_key_path, proxy_getter, resume_only=False):
    fp = _fingerprint(messages, model)
    with _LOCK:
        now = time.monotonic()
        _cleanup(now)
        key = (uid, identifier)
        current = _SESSIONS.get(key)
        if current is not None:
            if current.fingerprint != fp:
                raise ValueError("Идентификатор запроса уже занят другим вопросом")
            return current
        if resume_only:
            raise LookupError('Запрос уже недоступен на сервере. Автоматически повторять его нельзя.')
        if len(_SESSIONS) >= _MAX_SESSIONS:
            raise RuntimeError("Слишком много ожидающих запросов")
        if sum(1 for s in _SESSIONS.values() if s.user == uid and not s.done) >= _ACTIVE_PER_USER:
            raise RuntimeError("Сначала заверши текущий запрос")
        session = Session(uid, identifier, fp, messages, model)
        session.emit({"status": "processing"})
        _SESSIONS[key] = session
        # Start exactly once under lock, even if another tab reconnects at once.
        threading.Thread(target=_run, args=(session, groq_key_path, proxy_getter),
                         daemon=True, name="npcore-gpt-live").start()
        return session


def _providers(model, groq_key_path):
    groq = ai._key((groq_key_path,))
    router = ai._key(ai.OPENROUTER_KEYS)
    if model != "openrouter" and groq and not ai._wait_seconds("groq"):
        yield ai.GROQ_URL, "groq", groq, model or ai.GROQ_DEFAULT_MODEL, True
    if router:
        for selected in ai.FREE_MODELS:
            if not ai._wait_seconds(selected):
                yield ai.OPENROUTER_URL, selected, router, selected, False


def _delta(event):
    choices = event.get("choices") or []
    if not choices:
        return ""
    delta = choices[0].get("delta") or {}
    data = delta.get("content") or ""
    if isinstance(data, list):
        return "".join(chunk.get("text", "") for chunk in data if isinstance(chunk, dict))
    return data if isinstance(data, str) else ""


def _run(session, groq_key_path, proxy_getter):
    started = time.monotonic()
    if not ai._LIMIT.acquire(blocking=False):
        session.emit({"error": "ИИ обрабатывает другие запросы. Повтори позже.", "done": True})
        return
    try:
        full = prepare_messages(session.messages)
        proxy = proxy_getter()
        deadline = time.monotonic() + 50
        tried = False
        for url, provider, key, model, direct in _providers(session.model, groq_key_path):
            if session.cancel.is_set():
                return
            remaining = deadline - time.monotonic()
            if remaining < 3:
                break
            tried = True
            headers = {"Authorization": "Bearer " + key,
                       "Content-Type": "application/json"}
            if direct:
                headers["X-NPCore-Direct-AI"] = "1"
            payload = {"model": model, "messages": full,
                       "max_tokens": 2048, "stream": True}
            if direct:
                payload["temperature"] = 0.6
            chunks = []
            actual_model = model
            try:
                # Each retry is permitted only before the first published delta.
                with httpx.Client(proxy=proxy, timeout=min(15.0, remaining)) as client:
                    with client.stream("POST", url, headers=headers, json=payload) as response:
                        if response.status_code != 200:
                            ai._block(provider, response.status_code,
                                      response.headers.get("retry-after", ""))
                            continue
                        for line in response.iter_lines():
                            if session.cancel.is_set():
                                return
                            if not line.startswith("data:"):
                                continue
                            data = line[5:].strip()
                            if data == "[DONE]":
                                break
                            try:
                                event = json.loads(data)
                            except (ValueError, TypeError):
                                continue
                            if isinstance(event, dict):
                                actual_model = str(event.get("model") or actual_model)
                                fragment = _delta(event)
                                if fragment:
                                    chunks.append(fragment)
                                    session.emit({"delta": fragment})
                        if not chunks or not "".join(chunks).strip():
                            ai._block(provider)
                            continue
                ai._success(provider)
                raw = "".join(chunks)
                answer = apply_reply_format(
                    {"content": raw, "model": actual_model or model,
                     "provider": provider}, session.messages)
                if answer["content"] != raw:
                    session.emit({"replace": answer["content"]})
                session.emit({"done": True, "model": actual_model or model,
                              "elapsed": round(time.monotonic() - started, 1)})
                return
            except (httpx.HTTPError, OSError, ValueError) as exc:
                if session.cancel.is_set():
                    return
                if chunks:
                    session.emit({"error": "Соединение с моделью оборвалось после начала ответа.",
                                  "done": True})
                    return
                ai._block(provider)
                continue
        if not session.cancel.is_set():
            session.emit({"error": "ИИ временно недоступен. Попробуй позже."
                          if tried else "Нет доступного AI-провайдера.",
                          "done": True})
    except Exception:
        if not session.cancel.is_set():
            session.emit({"error": "Сервис ИИ временно недоступен.", "done": True})
    finally:
        ai._LIMIT.release()


async def _sse(session, after):
    while True:
        events, done = await asyncio.to_thread(session.wait, after, 3.0)
        for event in events:
            after = event["seq"]
            yield "data: " + json.dumps(event, ensure_ascii=False) + "\n\n"
        if done:
            return
        if not events:
            yield ": keepalive\n\n"


def register(app, groq_key_path: str, proxy_getter: Callable[[], str | None]):
    @app.post("/api/gpt/live")
    async def gpt_live(request: Request, body: dict):
        uid = getattr(request.state, "uid", None)
        if type(uid) is not int or uid <= 0:
            return JSONResponse({"error": "Нет доступа"}, status_code=403)
        identifier = body.get("request_id")
        if not isinstance(identifier, str) or not _ID.fullmatch(identifier):
            return JSONResponse({"error": "Некорректный ID запроса"}, status_code=422)
        try:
            after = int(body.get("after", 0))
            if not 0 <= after <= 20000:
                raise ValueError("Некорректная позиция ответа")
            messages = _clean(body.get("messages"))
            model = str(body.get("model") or "")[:200]
            session = _create(uid, identifier, messages, model, groq_key_path, proxy_getter,
                              resume_only=body.get('resume_only') is True)
        except LookupError as exc:
            return JSONResponse({'error': str(exc)}, status_code=410)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=409)
        except (TypeError, RuntimeError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=429)
        return StreamingResponse(_sse(session, after),
                                 media_type="text/event-stream",
                                 headers={"X-Accel-Buffering": "no",
                                          "Cache-Control": "no-store"})

    @app.post("/api/gpt/live/cancel")
    async def gpt_live_cancel(request: Request, body: dict):
        uid = getattr(request.state, "uid", None)
        identifier = body.get("request_id")
        if type(uid) is not int or uid <= 0:
            return JSONResponse({"error": "Нет доступа"}, status_code=403)
        if not isinstance(identifier, str) or not _ID.fullmatch(identifier):
            return JSONResponse({"error": "Некорректный ID запроса"}, status_code=422)
        with _LOCK:
            session = _SESSIONS.get((uid, identifier))
        if session is None:
            return JSONResponse({"error": "Запрос не найден"}, status_code=404)
        session.stop()
        return {"ok": True, "cancelled": True}

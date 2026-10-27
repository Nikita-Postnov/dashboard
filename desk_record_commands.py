"""Two-step, user-scoped destructive actions for paired NPCore desktop clients."""
from __future__ import annotations

import asyncio
import hashlib
import inspect
import json
import re
import secrets
import time
from fastapi import HTTPException, Request

import desk_link

TTL_SECONDS = 120
MAX_PENDING = 250
SECTIONS = {"reminders", "notes", "tasks", "shared"}


_RU_UNITS = {
    "один": 1, "одна": 1, "одно": 1, "два": 2, "две": 2, "три": 3,
    "четыре": 4, "пять": 5, "шесть": 6, "семь": 7, "восемь": 8, "девять": 9,
    "десять": 10, "одиннадцать": 11, "двенадцать": 12,
    "тринадцать": 13, "четырнадцать": 14, "пятнадцать": 15,
    "шестнадцать": 16, "семнадцать": 17, "восемнадцать": 18,
    "девятнадцать": 19,
}
_RU_TENS = {"двадцать": 20, "тридцать": 30, "сорок": 40, "пятьдесят": 50,
            "шестьдесят": 60, "семьдесят": 70, "восемьдесят": 80, "девяносто": 90}
_RU_HUNDREDS = {"сто": 100, "двести": 200, "триста": 300, "четыреста": 400,
                "пятьсот": 500, "шестьсот": 600, "семьсот": 700,
                "восемьсот": 800, "девятьсот": 900}


def _spoken_number(tail):
    found = re.match(r"\s*([1-9]\d{0,8})(?!\d)", tail)
    if found:
        return int(found.group(1))
    result, previous_rank, count, previous_value = 0, 4, 0, 0
    for token in re.findall(r"[а-я]+", tail)[:4]:
        if token in _RU_HUNDREDS:
            rank, value = 3, _RU_HUNDREDS[token]
        elif token in _RU_TENS:
            rank, value = 2, _RU_TENS[token]
        elif token in _RU_UNITS:
            rank, value = 1, _RU_UNITS[token]
        else:
            break
        if rank >= previous_rank or (previous_rank == 2 and value >= 10):
            return None
        previous_rank, previous_value = rank, value
        result += value
        count += 1
    return result if count and result > 0 else None


def parse_delete_command(text):
    """Delete only an explicitly named record with a spoken or numeric id."""
    if not isinstance(text, str) or len(text) > 1400:
        return None
    phrase = " ".join(text.casefold().replace("ё", "е").split())
    if not re.search(r"(?<!\w)(?:удали|удалить|удалите|удаляем|сотри|стереть|убери|убрать)(?!\w)", phrase):
        return None
    label = re.search(r"(?<!\w)(?P<kind>напоминани[еяю]|заметк[уаие]|задач[уаие]|пункт[а]?)(?!\w)", phrase)
    if not label:
        return None
    section = ("reminders" if label.group("kind").startswith("напоминан") else
               "notes" if label.group("kind").startswith("замет") else
               "tasks" if label.group("kind").startswith("задач") else "shared")
    tail = phrase[label.end():]
    tail = re.sub(r"^\s*(?:под\s+)?номер(?:ом|а)?\b\s*|^\s*[№#]\s*", "", tail)
    rid = _spoken_number(tail)
    if rid is None:
        return None
    result = {"intent": "record_delete", "section": section, "id": rid}
    if section == "shared":
        marker = re.search(r"(?:в|из)\s+(?:общ(?:ем|его|ий)\s+)?списк[аеу]\b", phrase[label.end():])
        if not marker:
            return None
        tail = phrase[label.end() + marker.end():]
        tail = re.sub(r"^\s*(?:под\s+)?номер(?:ом|а)?\b\s*|^\s*[№#]\s*", "", tail)
        list_id = _spoken_number(tail)
        if list_id is None:
            return None
        result["list_id"] = list_id
    return result


def _fingerprint(record):
    raw = json.dumps(record, sort_keys=True, ensure_ascii=False, default=str, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def install(app, store, allowed, get_record, delete_record):
    """Read and mutation callbacks receive (uid, section, rid, list_id)."""
    pending = {}
    lock = asyncio.Lock()

    async def call(fn, *args):
        r = fn(*args)
        return await r if inspect.isawaitable(r) else r

    async def uid_from(request):
        auth = request.headers.get("Authorization", "")
        token = auth[7:] if auth.startswith("Bearer ") else ""
        return await asyncio.to_thread(desk_link.token_uid, store(), token, allowed)

    def identity(body):
        if not isinstance(body, dict):
            raise HTTPException(422, "Некорректная команда")
        section, rid = body.get("section"), body.get("id")
        list_id = body.get("list_id", 0)
        if section not in SECTIONS or type(rid) is not int or not 0 < rid < 1_000_000_000:
            raise HTTPException(422, "Укажите раздел и положительный номер записи")
        if type(list_id) is not int or list_id < 0 or list_id >= 1_000_000_000:
            raise HTTPException(422, "Некорректный номер общего списка")
        if section == "shared" and not list_id:
            raise HTTPException(422, "Для общего пункта укажи номер списка")
        if section != "shared" and list_id:
            raise HTTPException(422, "Номер списка допустим только для общих пунктов")
        return section, rid, list_id

    @app.post("/api/desk/records/preview")
    async def record_preview(request: Request, body: dict):
        uid = await uid_from(request)
        section, rid, list_id = identity(body)
        record = await call(get_record, uid, section, rid, list_id)
        if not isinstance(record, dict):
            raise HTTPException(422, "Запись не найдена или не принадлежит тебе")
        if section == "reminders" and record.get("enabled") == 0:
            raise HTTPException(409, "Напоминание уже отключено")
        title = {"reminders": "Напоминание", "notes": "Заметка", "tasks": "Задача", "shared": "Пункт общего списка"}[section]
        preview = {"section": section, "id": rid, "list_id": list_id,
                   "title": title, "text": str(record.get("text") or "")[:400],
                   "due": str(record.get("due") or "")[:80],
                   "list_title": str(record.get("list_title") or "")[:100]}
        now = time.monotonic()
        async with lock:
            for key, value in list(pending.items()):
                if value[0] <= now:
                    del pending[key]
            if len(pending) >= MAX_PENDING:
                raise HTTPException(429, "Слишком много ожидающих подтверждений")
            challenge = secrets.token_urlsafe(32)
            pending[challenge] = (now + TTL_SECONDS, uid, section, rid, list_id, _fingerprint(record))
        return {"ok": True, **preview, "confirm_token": challenge, "expires_in": TTL_SECONDS}

    @app.post("/api/desk/records/delete")
    async def record_delete(request: Request, body: dict):
        uid = await uid_from(request)
        challenge = body.get("confirm_token") if isinstance(body, dict) else None
        if not isinstance(challenge, str) or len(challenge) > 128:
            raise HTTPException(422, "Подтверждение не получено")
        async with lock:
            item = pending.get(challenge)
            if item is None or item[0] <= time.monotonic():
                pending.pop(challenge, None)
                raise HTTPException(409, "Подтверждение устарело. Повтори команду")
            if item[1] != uid:
                raise HTTPException(409, "Подтверждение недоступно")
            pending.pop(challenge, None)
            _, _, section, rid, list_id, expected = item
            current = await call(get_record, uid, section, rid, list_id)
            if not isinstance(current, dict) or _fingerprint(current) != expected:
                raise HTTPException(409, "Запись уже изменилась. Повтори команду и проверь текст")
            result = await call(delete_record, uid, section, rid, list_id)
            if not isinstance(result, dict) or result.get("ok") is not True:
                raise HTTPException(409, "Сервер не подтвердил удаление")
        return {"ok": True, "section": section, "id": rid, "list_id": list_id}

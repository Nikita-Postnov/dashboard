import base64
import binascii
import json
import sqlite3
import time
import re
import uuid
from contextlib import contextmanager
from datetime import date
from urllib.parse import urlsplit
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

STATUSES = ("idea", "planned", "ordered", "bought", "given", "archived")
FIELDS = {"title": 160, "recipient": 120, "occasion": 120, "notes": 4000, "url": 2000, "due": 10}

def valid_birthday_id(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{32}", value) is not None


def ensure_birthday_ids(records, owner):
    seen = set()
    changed = False
    for row in records:
        if not isinstance(row, dict) or row.get("user_id") != owner:
            continue
        value = row.get("birthday_id")
        if not valid_birthday_id(value) or value in seen:
            value = uuid.uuid4().hex
            row["birthday_id"] = value
            changed = True
        seen.add(value)
    return changed


def normalize(body):
    if set(body) - (set(FIELDS) | {"status", "priority", "budget", "actual", "photo", "birthday_id"}):
        raise HTTPException(422, "Неизвестные поля")
    result = {}
    for key, limit in FIELDS.items():
        value = body.get(key, "")
        if not isinstance(value, str) or len(value) > limit:
            raise HTTPException(422, "Некорректное поле: " + key)
        result[key] = value.strip()
    birthday_id = body.get("birthday_id")
    if birthday_id is not None and not valid_birthday_id(birthday_id):
        raise HTTPException(422, "Некорректная связь с днём рождения")
    result["birthday_id"] = birthday_id
    if not result["title"]:
        raise HTTPException(422, "Укажите название подарка")
    if result["due"]:
        try:
            if date.fromisoformat(result["due"]).isoformat() != result["due"]:
                raise ValueError()
        except ValueError:
            raise HTTPException(422, "Некорректная дата")
    if result["url"]:
        try:
            url = urlsplit(result["url"])
            if url.scheme not in ("http", "https") or not url.hostname or url.username or url.password:
                raise ValueError()
        except ValueError:
            raise HTTPException(422, "Некорректная ссылка")
    for key in ("budget", "actual"):
        value = body.get(key)
        if value is not None and (type(value) is not int or not 0 <= value <= 100000000000):
            raise HTTPException(422, "Некорректная стоимость")
        result[key] = value
    photo = body.get("photo", "")
    if not isinstance(photo, str) or len(photo) > 1400000:
        raise HTTPException(422, "Фото слишком большое")
    if photo:
        try:
            prefix, encoded = photo.split(",", 1)
            raw = base64.b64decode(encoded, validate=True)
            valid = (prefix == "data:image/jpeg;base64" and raw.startswith(b"\xff\xd8\xff")) or (prefix == "data:image/png;base64" and raw.startswith(b"\x89PNG\r\n\x1a\n"))
            if not valid or len(raw) > 1000000:
                raise ValueError()
        except (ValueError, binascii.Error):
            raise HTTPException(422, "Некорректное фото")
    result["photo"] = photo
    result["status"] = body.get("status", "idea")
    result["priority"] = body.get("priority", "normal")
    if result["status"] not in STATUSES or result["priority"] not in ("low", "normal", "high"):
        raise HTTPException(422, "Некорректный статус или приоритет")
    return result

def register(app, env):
    def uid(request):
        value = getattr(request.state, "uid", None)
        if type(value) is not int or value <= 0 or not env["_gate_uid_ok"](value):
            raise HTTPException(403, "Нет подтверждённого пользователя")
        return value

    @contextmanager
    def database():
        db = sqlite3.connect(env["DB_PATH"], timeout=5)
        try:
            with db:
                db.execute("CREATE TABLE IF NOT EXISTS gift_ideas (id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL)")
                db.execute("CREATE INDEX IF NOT EXISTS gift_ideas_uid ON gift_ideas(uid,id)")
                yield db
        finally:
            db.close()

    def response(data):
        return JSONResponse(data, headers={"Cache-Control": "no-store"})

    def check_birthday(owner, birthday_id):
        if birthday_id is None:
            return
        if not valid_birthday_id(birthday_id) or not env["_gift_birthday_exists"](owner, birthday_id):
            raise HTTPException(422, "День рождения недоступен. Выберите другой или введите повод вручную.")

    @app.get("/api/gift-ideas")
    def list_gifts(request: Request, birthday_id: str = None):
        owner = uid(request)
        check_birthday(owner, birthday_id)
        with database() as db:
            rows = db.execute("SELECT id,data,updated FROM gift_ideas WHERE uid=? ORDER BY id DESC", (owner,)).fetchall()
        items = [dict(json.loads(data), id=ident, updated=updated) for ident, data, updated in rows]
        if birthday_id is not None:
            items = [item for item in items if item.get("birthday_id") == birthday_id]
        return response({"ok": True, "items": items})

    @app.post("/api/gift-ideas")
    def create_gift(body: dict, request: Request):
        owner = uid(request)
        data = normalize(body)
        check_birthday(owner, data['birthday_id'])
        with database() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT count(*) FROM gift_ideas WHERE uid=?", (owner,)).fetchone()[0] >= 100:
                raise HTTPException(409, "Достигнут лимит идей")
            ident = db.execute("INSERT INTO gift_ideas(uid,data,updated) VALUES(?,?,?)", (owner,json.dumps(data,ensure_ascii=False),int(time.time()))).lastrowid
        return response({"ok": True, "id": ident})

    @app.put("/api/gift-ideas/{ident}")
    def update_gift(ident: int, body: dict, request: Request):
        owner = uid(request)
        data = normalize(body)
        check_birthday(owner, data['birthday_id'])
        with database() as db:
            if not db.execute("UPDATE gift_ideas SET data=?,updated=? WHERE uid=? AND id=?", (json.dumps(data,ensure_ascii=False),int(time.time()),owner,ident)).rowcount:
                raise HTTPException(404, "Идея не найдена")
        return response({"ok": True})

    @app.delete("/api/gift-ideas/{ident}")
    def delete_gift(ident: int, request: Request):
        owner = uid(request)
        with database() as db:
            if not db.execute("DELETE FROM gift_ideas WHERE uid=? AND id=?", (owner,ident)).rowcount:
                raise HTTPException(404, "Идея не найдена")
        return response({"ok": True})

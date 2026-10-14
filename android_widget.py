"""Revocable, single-list Android capabilities. No Telegram credentials leave MiniApp.

Use shared_core's database and transaction lock so membership checks, capability
revocation, version checks and item changes cannot race within a write transaction.
Only SHA-256 hashes of high-entropy pairing codes/device tokens are persisted.
"""
import asyncio
import hashlib
import re
import secrets
import time
from pathlib import Path

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse

PAIR_TTL = 600
DEVICE_TTL = 365 * 86400
MAX_DEVICES = 20
_SCHEMA = """
CREATE TABLE IF NOT EXISTS widget_pairs (
 hash TEXT PRIMARY KEY, uid INTEGER NOT NULL, list_id INTEGER NOT NULL,
 expires REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS widget_devices (
 id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, uid INTEGER NOT NULL,
 list_id INTEGER NOT NULL, name TEXT NOT NULL, created REAL NOT NULL,
 expires REAL NOT NULL, seen REAL NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS widget_devices_user ON widget_devices(uid, list_id);
CREATE TABLE IF NOT EXISTS widget_add_requests (
 device TEXT NOT NULL, request_id TEXT NOT NULL, text TEXT NOT NULL,
 item_id INTEGER NOT NULL, PRIMARY KEY(device, request_id)
);
CREATE TABLE IF NOT EXISTS widget_add_request_items (
 device TEXT NOT NULL, request_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
 item_id INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(device, request_id, ordinal)
);
"""


def native_route(method, path):
    return (method == "POST" and path in ("/api/widget/redeem", "/api/widget/disconnect", "/api/widget/push", "/api/widget/items")
            or method == "GET" and path == "/api/widget/list"
            or method in ("GET", "HEAD") and path == "/api/widget/android.apk"
            or method == "POST" and re.fullmatch(r"/api/widget/items/[1-9][0-9]*(?:/delete)?", path) is not None)


def _digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def _secret(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", value):
        raise HTTPException(401, "Подключение недействительно")
    return _digest(value)


MEMBER_NAME_LEN = 40


def _member_names(s, db, list_id, viewer):
    """Display names of the other active members: owner first, then join order.

    Only names leave the server — never uids, roles or pending invitations. The
    widget owner is excluded, so an empty list means «only me».
    """
    rows = db.execute("SELECT uid FROM shared_members WHERE list_id=? AND status='active' AND uid!=? "
                      "ORDER BY role!='owner', joined_at, uid", (list_id, viewer)).fetchall()
    if not rows:
        return []
    reg = s.users()
    names = []
    for r in rows:
        uid = int(r["uid"])
        name = " ".join(((reg.get(uid) or {}).get("name") or "").split())
        names.append(name[:MEMBER_NAME_LEN] or "Участник")
    return names


def register(app, env):
    def transaction(fn):
        s = env["_shared"]()
        with s._lock, s._connect() as db:
            db.executescript(_SCHEMA)
            import widget_push
            widget_push.ensure_schema(db)
            db.execute("BEGIN IMMEDIATE")
            try:
                return fn(s, db)
            except s.AccessDenied:
                raise HTTPException(403, "Нет доступа к списку") from None
            except s.NotFound:
                raise HTTPException(404, "Пункт удалён") from None

    def member(s, db, uid, lid):
        if not env["_gate_uid_ok"](uid):
            raise HTTPException(403, "Доступ отключён")
        s._require(db, lid, uid)

    def device(s, db, request):
        auth = request.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            raise HTTPException(401, "Подключи список заново")
        row = db.execute("SELECT * FROM widget_devices WHERE hash=? AND revoked=0 AND expires>?",
                         (_secret(auth[7:]), time.time())).fetchone()
        if row is None:
            raise HTTPException(401, "Подключи список заново")
        member(s, db, row["uid"], row["list_id"])
        db.execute("UPDATE widget_devices SET seen=? WHERE id=?", (time.time(), row["id"]))
        return row

    async def run(fn):
        data = await asyncio.to_thread(transaction, fn)
        return JSONResponse(data, headers={"Cache-Control": "no-store"})

    @app.post("/api/widget/pair/{list_id}")
    async def pair(list_id: int, request: Request):
        uid = env["_shared_uid"](request)
        def create(s, db):
            member(s, db, uid, list_id)
            now = time.time()
            db.execute("DELETE FROM widget_pairs WHERE expires<=?", (now,))
            if db.execute("SELECT count(*) FROM widget_devices WHERE uid=? AND revoked=0 AND expires>?",
                          (uid, now)).fetchone()[0] >= MAX_DEVICES:
                raise HTTPException(409, "Сначала отключи один из виджетов")
            # A new code replaces older unused codes for this exact user/list.
            db.execute("DELETE FROM widget_pairs WHERE uid=? AND list_id=?", (uid, list_id))
            code = secrets.token_urlsafe(32)
            db.execute("INSERT INTO widget_pairs VALUES(?,?,?,?)", (_digest(code), uid, list_id, now + PAIR_TTL))
            return {"ok": True, "code": code, "expires_in": PAIR_TTL}
        return await run(create)

    @app.post("/api/widget/redeem")
    async def redeem(body: dict):
        code_hash = _secret(body.get("code"))
        name = body.get("name", "Android")
        if not isinstance(name, str):
            raise HTTPException(422, "Некорректное имя устройства")
        name = " ".join(name.split())[:60] or "Android"
        def exchange(s, db):
            now = time.time()
            row = db.execute("SELECT * FROM widget_pairs WHERE hash=? AND expires>?", (code_hash, now)).fetchone()
            if row is None:
                raise HTTPException(401, "Код истёк или уже использован")
            member(s, db, row["uid"], row["list_id"])
            if db.execute("SELECT count(*) FROM widget_devices WHERE uid=? AND revoked=0 AND expires>?",
                          (row["uid"], now)).fetchone()[0] >= MAX_DEVICES:
                raise HTTPException(409, "Сначала отключи один из виджетов")
            token, identifier = secrets.token_urlsafe(32), secrets.token_hex(12)
            db.execute("DELETE FROM widget_pairs WHERE hash=?", (code_hash,))
            db.execute("INSERT INTO widget_devices VALUES(?,?,?,?,?,?,?,?,0)",
                       (identifier, _digest(token), row["uid"], row["list_id"], name, now, now + DEVICE_TTL, now))
            title = db.execute("SELECT title FROM shared_lists WHERE id=?", (row["list_id"],)).fetchone()[0]
            return {"ok": True, "token": token, "device_id": identifier,
                    "list_id": row["list_id"], "title": title, "expires_in": DEVICE_TTL}
        return await run(exchange)

    @app.get("/api/widget/devices/{list_id}")
    async def devices(list_id: int, request: Request):
        uid = env["_shared_uid"](request)
        def read(s, db):
            # Revocation remains available even after the user leaves the list.
            rows = db.execute("SELECT id,name,created,seen FROM widget_devices "
                              "WHERE uid=? AND list_id=? AND revoked=0 AND expires>? ORDER BY created DESC",
                              (uid, list_id, time.time())).fetchall()
            return {"ok": True, "devices": [dict(r) for r in rows]}
        return await run(read)

    @app.delete("/api/widget/devices/{device_id}")
    async def revoke(device_id: str, request: Request):
        uid = env["_shared_uid"](request)
        def remove(s, db):
            db.execute("UPDATE widget_devices SET revoked=1 WHERE id=? AND uid=?", (device_id, uid))
            return {"ok": True}
        return await run(remove)

    @app.get("/api/widget/list")
    async def read_list(request: Request):
        def read(s, db):
            row = device(s, db, request)
            meta = db.execute("SELECT id,title,kind,rev FROM shared_lists WHERE id=?", (row["list_id"],)).fetchone()
            items = db.execute("SELECT id,text,done,version,quantity,unit FROM shared_items WHERE list_id=? ORDER BY done,sort_order,created_at,id",
                               (row["list_id"],)).fetchall()
            return {"ok": True, **dict(meta), "items": __import__("shared_images").widget_previews(db,row["list_id"],[dict(it, text=s.item_caption(dict(it), meta["kind"])) for it in items]),
                    "members": _member_names(s, db, row["list_id"], row["uid"]), "updated": int(time.time())}
        return await run(read)

    @app.post("/api/widget/disconnect")
    async def disconnect(request: Request):
        auth = request.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            raise HTTPException(401, "Нет подключения")
        digest = _secret(auth[7:])
        def remove(s, db):
            # Possession only permits revoking this same token, even after a kick.
            db.execute("UPDATE widget_devices SET revoked=1 WHERE hash=?", (digest,))
            return {"ok": True}
        return await run(remove)

    @app.post("/api/widget/push")
    async def push(body: dict, request: Request):
        import widget_push
        try:
            value = widget_push.token(body.get("token"))
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        def connect(s, db):
            row = device(s, db, request)
            revision = db.execute("SELECT rev FROM shared_lists WHERE id=?", (row["list_id"],)).fetchone()[0]
            db.execute("INSERT INTO widget_push_tokens VALUES(?,?,?) ON CONFLICT(device) "
                       "DO UPDATE SET token=excluded.token,updated=excluded.updated",
                       (row["id"], value, time.time()))
            db.execute("INSERT INTO widget_push_outbox(device,revision) VALUES(?,?) ON CONFLICT(device) "
                       "DO UPDATE SET revision=excluded.revision,attempts=0,next_try=0", (row["id"], revision))
            return {"ok": True, "device_id": row["id"],
                    "push_available": request.app.state.widget_push.sender.configured()}
        return await run(connect)

    @app.post("/api/widget/items")
    async def add(body: dict, request: Request):
        text, request_id = body.get("text"), body.get("request_id")
        if not isinstance(text, str) or not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9]{32}", request_id):
            raise HTTPException(422, "Нужны текст и код отправки")
        # Same separators as shared_core.add_items; parse before whitespace folding.
        parts = [" ".join(part.split()) for part in text.replace("\n", ",").split(",") if part.strip()]
        text = " ".join(text.split())
        if not parts or len(text) > 200:
            raise HTTPException(422, "От 1 до 200 символов в отправке")
        def reply(ids, changed):
            result = {"ok": True, "changed": changed, "item_id": ids[0]}
            if len(ids) > 1:
                result["item_ids"] = ids
            return result
        def create(s, db):
            row = device(s, db, request)
            previous = db.execute("SELECT text,item_id FROM widget_add_requests WHERE device=? AND request_id=?",
                                  (row["id"], request_id)).fetchone()
            if previous is not None:
                saved = db.execute("SELECT item_id,text FROM widget_add_request_items WHERE device=? AND request_id=? ORDER BY ordinal",
                                   (row["id"], request_id)).fetchall()
                # Pre-upgrade receipts still acknowledge the original single item,
                # even if it contained commas. Never split or recreate it on retry.
                if (saved and [item["text"] for item in saved] != parts) or (not saved and previous["text"] != text):
                    raise HTTPException(409, "Эта отправка уже содержит другой текст")
                return reply([item["item_id"] for item in saved] if saved else [previous["item_id"]], False)
            count = db.execute("SELECT count(*) FROM shared_items WHERE list_id=?", (row["list_id"],)).fetchone()[0]
            if count + len(parts) > s.MAX_ITEMS_PER_LIST:
                raise HTTPException(422, f"В списке может быть до {s.MAX_ITEMS_PER_LIST} пунктов")
            now, ids = time.time(), []
            for ordinal, part in enumerate(parts):
                item_id = db.execute("INSERT INTO shared_items(list_id,text,added_by,created_at,updated_at) VALUES(?,?,?,?,?)",
                                     (row["list_id"], part, row["uid"], now, now)).lastrowid
                ids.append(item_id)
                db.execute("INSERT INTO widget_add_request_items VALUES(?,?,?,?,?)", (row["id"], request_id, ordinal, item_id, part))
                s._event(db, row["list_id"], row["uid"], "add", part)
            db.execute("INSERT INTO widget_add_requests VALUES(?,?,?,?)", (row["id"], request_id, text, ids[0]))
            s._bump(db, row["list_id"])
            return reply(ids, True)
        return await run(create)

    @app.post("/api/widget/items/{item_id}/delete")
    async def delete(item_id: int, body: dict, request: Request):
        if type(body.get("version")) is not int or body["version"] < 1:
            raise HTTPException(422, "Нужна версия пункта")
        def remove(s, db):
            row = device(s, db, request)
            item = db.execute("SELECT * FROM shared_items WHERE id=?", (item_id,)).fetchone()
            if item is None:
                return {"ok": True, "changed": False}
            if item["list_id"] != row["list_id"]:
                raise HTTPException(404, "Пункт не найден в этом списке")
            if item["version"] != body["version"]:
                raise HTTPException(409, "Пункт изменился. Обнови виджет")
            db.execute("DELETE FROM shared_items WHERE id=?", (item_id,))
            s._event(db, row["list_id"], row["uid"], "del", item["text"])
            s._bump(db, row["list_id"])
            return {"ok": True, "changed": True}
        return await run(remove)

    @app.post("/api/widget/items/{item_id}")
    async def mark(item_id: int, body: dict, request: Request):
        if type(body.get("done")) is not bool or type(body.get("version")) is not int:
            raise HTTPException(422, "Нужны отметка и версия пункта")
        def update(s, db):
            row = device(s, db, request)
            item = db.execute("SELECT * FROM shared_items WHERE id=? AND list_id=?",
                              (item_id, row["list_id"])).fetchone()
            if item is None:
                raise HTTPException(404, "Пункт удалён")
            # Repeated explicit actions are safe; stale text/version changes aren't.
            if bool(item["done"]) == body["done"]:
                return {"ok": True, "changed": False}
            if item["version"] != body["version"]:
                raise HTTPException(409, "Список изменился. Обнови виджет")
            db.execute("UPDATE shared_items SET done=?,done_by=?,updated_at=?,version=version+1 WHERE id=?",
                       (int(body["done"]), row["uid"] if body["done"] else None, time.time(), item_id))
            s._event(db, row["list_id"], row["uid"], "done" if body["done"] else "undone", item["text"])
            s._bump(db, row["list_id"])
            return {"ok": True, "changed": True}
        return await run(update)

    @app.api_route("/api/widget/android.apk", methods=["GET", "HEAD"])
    @app.api_route("/widget/android.apk", methods=["GET", "HEAD"])
    async def apk():
        path = Path(__file__).parent / "android-widget" / "dist" / "npcore-widget.apk"
        if not path.is_file():
            raise HTTPException(503, "Установщик пока недоступен")
        return FileResponse(path, media_type="application/vnd.android.package-archive",
                            filename="npcore-widget.apk", headers={"Cache-Control": "no-cache",
                            "Access-Control-Allow-Origin": "https://web.telegram.org",
                            "X-Content-Type-Options": "nosniff"})

"""Owner-scoped Ozon observations from a paired desktop extension. No Ozon HTTP requests."""
from __future__ import annotations

import hashlib
import io
import math
import re
import secrets
import time
import zipfile
from contextlib import closing, contextmanager
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import HTTPException, Request
from fastapi.responses import Response

PAIR_TTL = 600
TOKEN_TTL = 180 * 86400
# Only this fixed, public archive is exempt from launch authentication.
# Keep it under /api/ so both deployed nginx entry points proxy the download.
EXTENSION_DOWNLOAD = "/api/watch/browser/extension.zip"
_NATIVE = {("POST", "/api/watch/browser/pair"),
           ("GET", "/api/watch/browser/feed"),
           ("POST", "/api/watch/browser/observe")}
_SCHEMA = """
CREATE TABLE IF NOT EXISTS watch_browser_codes (
 uid INTEGER PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, expires REAL NOT NULL);
CREATE TABLE IF NOT EXISTS watch_browsers (
 id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE,
 created REAL NOT NULL, expires REAL NOT NULL, last_seen REAL NOT NULL DEFAULT 0,
 revoked INTEGER NOT NULL DEFAULT 0);
"""


def native_route(method, path):
    return (method, path) in _NATIVE or (method == "GET" and path == EXTENSION_DOWNLOAD)


def product_url(value):
    if not isinstance(value, str) or len(value) > 4096:
        raise ValueError("Нужна ссылка на карточку товара Ozon")
    try:
        u = urlsplit(value.strip())
        match = re.fullmatch(r"/product/(?:[a-zA-Z0-9_-]+-)?([0-9]{4,20})/?", u.path)
        valid = (u.scheme == "https" and u.hostname in ("ozon.ru", "www.ozon.ru")
                 and not u.username and not u.password and u.port in (None, 443) and match)
    except ValueError:
        valid = False
    if not valid:
        raise ValueError("Вставь полную ссылку https://www.ozon.ru/product/…")
    # Retain the human-readable path; drop share identifiers and fragments.
    return "https://www.ozon.ru" + u.path.rstrip("/") + "/", match[1]


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def init(W):
    with W._lock, closing(W._connect()) as c, c:
        c.executescript(_SCHEMA)


@contextmanager
def transaction(W):
    with W._lock, closing(W._connect()) as c, c:
        c.execute("BEGIN IMMEDIATE")
        yield c


def issue(W, uid, now=None):
    now = time.time() if now is None else now
    code = secrets.token_urlsafe(18)
    with transaction(W) as c:
        c.execute("INSERT OR REPLACE INTO watch_browser_codes VALUES(?,?,?)",
                  (uid, digest(code), now + PAIR_TTL))
    return {"code": code, "expires_in": PAIR_TTL}


def pair(W, code, allowed, now=None):
    now = time.time() if now is None else now
    if not isinstance(code, str) or not re.fullmatch(r"[A-Za-z0-9_-]{24}", code):
        raise HTTPException(403, "Код недействителен или истёк")
    with transaction(W) as c:
        row = c.execute("SELECT * FROM watch_browser_codes WHERE code_hash=?", (digest(code),)).fetchone()
        if not row or row["expires"] <= now or not allowed(row["uid"]):
            raise HTTPException(403, "Код недействителен или истёк")
        c.execute("DELETE FROM watch_browser_codes WHERE uid=?", (row["uid"],))
        # A new pairing replaces the previous browser; stolen older capabilities stop working.
        c.execute("UPDATE watch_browsers SET revoked=1 WHERE uid=?", (row["uid"],))
        token = secrets.token_urlsafe(32)
        c.execute("INSERT INTO watch_browsers(uid,token_hash,created,expires) VALUES(?,?,?,?)",
                  (row["uid"], digest(token), now, now + TOKEN_TTL))
    return {"ok": True, "token": token, "expires_in": TOKEN_TTL}


def authenticate(c, token, allowed, now):
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        raise HTTPException(403, "Подключи браузер заново")
    row = c.execute("SELECT * FROM watch_browsers WHERE token_hash=?", (digest(token),)).fetchone()
    if not row or row["revoked"] or row["expires"] <= now or not allowed(row["uid"]):
        raise HTTPException(403, "Подключи браузер заново")
    c.execute("UPDATE watch_browsers SET last_seen=? WHERE id=?", (now, row["id"]))
    return row["uid"]


def status(W, uid):
    with transaction(W) as c:
        row = c.execute("SELECT last_seen,expires FROM watch_browsers WHERE uid=? AND revoked=0 "
                        "AND expires>? ORDER BY id DESC LIMIT 1", (uid, time.time())).fetchone()
    return {"connected": bool(row), "last_seen": row["last_seen"] if row else 0}


def revoke(W, uid):
    with transaction(W) as c:
        c.execute("UPDATE watch_browsers SET revoked=1 WHERE uid=?", (uid,))
        c.execute("DELETE FROM watch_browser_codes WHERE uid=?", (uid,))


def create(W, uid, url, kind, op="", threshold=None, interval=180):
    url, _ = product_url(url)
    if kind not in ("regular", "card") or interval not in W.INTERVALS:
        raise ValueError("Проверь вид цены и интервал")
    with transaction(W) as c:
        if c.execute("SELECT COUNT(*) FROM watchers WHERE uid=?", (uid,)).fetchone()[0] >= W.MAX_PER_USER:
            raise ValueError(f"Не больше {W.MAX_PER_USER} наблюдений")
        _, pid = product_url(url)
        rows = c.execute("SELECT url FROM watchers WHERE uid=? AND provider='browser' AND price_kind=?",
                         (uid, kind)).fetchall()
        if any(product_url(row["url"])[1] == pid for row in rows):
            raise ValueError("За этой ценой товара уже слежу")
        wid = c.execute("INSERT INTO watchers(uid,url,title,mode,op,threshold,interval_min,currency,"
                        "last_value,created_at,provider,price_kind) VALUES(?,?,?,'price',?,?,?,'RUB',?,?, 'browser',?)",
                        (uid, url, "Ozon · " + pid, op, threshold, interval,
                         "Жду цену из браузера", time.time(), kind)).lastrowid
    return wid


def feed(W, token, allowed, now=None):
    now = time.time() if now is None else now
    with transaction(W) as c:
        uid = authenticate(c, token, allowed, now)
        rows = c.execute("SELECT id,url,price_kind,last_check,browser_requested_at,interval_min "
                         "FROM watchers WHERE uid=? AND provider='browser' AND status='active' ORDER BY id", (uid,))
        items = []
        for row in rows:
            item = dict(row)
            _, item["product_id"] = product_url(row["url"])
            item["due"] = (row["last_check"] + row["interval_min"] * 60 <= now
                           or row["browser_requested_at"] > row["last_check"])
            items.append(item)
    return {"ok": True, "items": items}


def observe(W, token, payload, allowed, now=None):
    now = time.time() if now is None else now
    if not isinstance(payload, dict) or len(payload) > 12:
        raise HTTPException(422, "Неверное наблюдение")
    wid = payload.get("id")
    if type(wid) is not int or wid <= 0:
        raise HTTPException(422, "Неверная запись")
    for name in ("last_check", "browser_requested_at"):
        value = payload.get(name)
        if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
            raise HTTPException(422, "Неверная версия записи")
    error = payload.get("error")
    if error is not None and (not isinstance(error, str) or not error or len(error) > 200):
        raise HTTPException(422, "Неверное описание ошибки")
    price = payload.get("price")
    title = payload.get("title", "")
    if error is None:
        if type(price) not in (int, float) or not math.isfinite(price) or not 0 < price < 1e10:
            raise HTTPException(422, "Неверная цена")
        if not isinstance(title, str) or len(title) > 500:
            raise HTTPException(422, "Неверное название")
    with transaction(W) as c:
        uid = authenticate(c, token, allowed, now)
        row = c.execute("SELECT * FROM watchers WHERE id=? AND uid=? AND provider='browser'", (wid, uid)).fetchone()
        if not row or row["status"] != "active":
            raise HTTPException(404, "Слежение недоступно")
        w = dict(row)
        if (payload.get("product_id") != product_url(w["url"])[1]
                or payload.get("price_kind") != w["price_kind"]):
            raise HTTPException(422, "Товар или вид цены не совпадает")
        if any(payload[k] != w[k] for k in ("last_check", "browser_requested_at")):
            raise HTTPException(409, "Наблюдение устарело")
        message = None
        changed = False
        if error is not None:
            fails = w["fail_count"] + 1
            paused = fails >= W.FAILS_PAUSE
            c.execute("UPDATE watchers SET last_check=?,last_error=?,fail_count=?,status=? WHERE id=?",
                      (now, error, fails, "paused" if paused else "active", wid))
            if fails in (W.FAILS_WARN, W.FAILS_PAUSE):
                message = ("⏸ Слежение на паузе" if paused else "⚠️ Браузер не получил цену") + ": " + w["title"] + "\n" + error
        else:
            price = round(float(price), 2)
            if price <= 0:
                raise HTTPException(422, "Неверная цена")
            snap = {"num": price, "value": W._fmt_num(price), "hash": W._h(str(price))}
            changed = w["last_num"] is not None and price != w["last_num"]
            name = " ".join(title.split())[:120] or w["title"]
            w["title"] = name
            # First observation establishes a baseline. An already-met target is useful immediately.
            if changed or (w["last_num"] is None and w["op"] and W._cond(w["op"], w["threshold"], price)):
                message = W.decide(w, snap)
            c.execute("UPDATE watchers SET title=?,last_value=?,last_num=?,last_hash=?,last_check=?,"
                      "last_error='',fail_count=0,last_change=CASE WHEN ? THEN ? ELSE last_change END WHERE id=?",
                      (name, snap["value"], price, snap["hash"], now, changed, now, wid))
            if changed or w["last_num"] is None:
                c.execute("INSERT INTO watch_history VALUES(?,?,?)", (wid, now, price))
                c.execute("DELETE FROM watch_history WHERE watcher_id=? AND ts<?", (wid, now - 365 * 86400))
        if message:
            label = "с банками-партнёрами" if w["price_kind"] == "card" else "с другими банками"
            c.execute("INSERT INTO watch_events(watcher_id,uid,text,ts) VALUES(?,?,?,?)",
                      (wid, uid, message + "\nВид цены: " + label, now))
    return {"ok": True, "changed": changed}


def extension_zip():
    root = Path(__file__).parent / "ozon-extension"
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as z:
        for name in ("manifest.json", "parser.js", "content.js", "background.js",
                     "options.html", "options.js", "README.md"):
            info = zipfile.ZipInfo("NPCore-Ozon/" + name, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, (root / name).read_bytes())
    return out.getvalue()


def install(app, get_core, get_uid, allowed, owner_id):
    import asyncio

    def core():
        W = get_core()
        init(W)
        return W

    def owner(request):
        uid = get_uid(request)
        if uid != owner_id:
            raise HTTPException(403, "Только для владельца")
        return uid

    def bearer(request):
        value = request.headers.get("Authorization", "")
        return value[7:] if value.startswith("Bearer ") else ""

    async def run(fn, *args):
        return await asyncio.to_thread(fn, core(), *args)

    @app.get(EXTENSION_DOWNLOAD)
    async def download():
        return Response(extension_zip(), media_type="application/zip", headers={
            "Content-Disposition": 'attachment; filename="npcore-ozon-extension.zip"'})

    @app.get("/api/watch/browser/status")
    async def get_status(request: Request):
        return {"ok": True, **(await run(status, owner(request)))}

    @app.post("/api/watch/browser/code")
    async def code(request: Request):
        return {"ok": True, **(await run(issue, owner(request)))}

    @app.post("/api/watch/browser/revoke")
    async def disconnect(request: Request):
        await run(revoke, owner(request))
        return {"ok": True}

    @app.post("/api/watch/browser/pair")
    async def pairing(body: dict):
        return await run(pair, body.get("code"), allowed)

    @app.get("/api/watch/browser/feed")
    async def get_feed(request: Request):
        return await run(feed, bearer(request), allowed)

    @app.post("/api/watch/browser/observe")
    async def observation(body: dict, request: Request):
        return await run(observe, bearer(request), body, allowed)

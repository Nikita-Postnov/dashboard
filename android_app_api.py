"""Android API v0.1: separate capabilities, explicit read-only data routes."""
from pathlib import Path
import stat
import os
import asyncio
import json
from urllib.parse import parse_qsl
import re
import time
from datetime import datetime, timezone, timedelta

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, HTMLResponse

import android_sessions as sessions

APK_PATH = Path("/root/npcore-android-releases/1.0.9/NPCore_1.0.9.apk")
USER_APK_PATH = Path("/root/npcore-android-releases/user/1.0.10/NPCore_User_1.0.10.apk")

_NATIVE = frozenset({
    ("GET", "/api/android/npcore.apk"),
    ("HEAD", "/api/android/npcore.apk"),
    ("GET", "/api/android/user.apk"),
    ("HEAD", "/api/android/user.apk"),
    ("POST", "/api/android/full/user-pair"),
    ("POST", "/api/android/full/user-link/redeem"),
    ("POST", "/api/android/full/user-web-session"),
    ("POST", "/api/android/pair"),
    ("POST", "/api/android/full/pair"),
    ("POST", "/api/android/full/web-session"),
    ("GET", "/api/android/session"),
    ("POST", "/api/android/disconnect"),
    ("POST", "/api/android/telegram/notification-status"),
    ("POST", "/api/android/user-telegram/notification-status"),
    ("POST", "/api/android/telegram/notification-watch"),
    ("GET", "/api/android/notes"),
    ("GET", "/api/android/todos"),
    ("GET", "/api/android/reminders"),
    ("GET", "/api/android/reminder-notices"),
    ("POST", "/api/android/reminder-notice-done"),
    ("GET", "/api/android/widget-summary"),
    ("GET", "/api/android/widget-summary-v2"),
    ("GET", "/api/android/user-widget-summary"),
    ("GET", "/api/android/widget-unread"),
    ("GET", "/api/android/user-widget-unread"),
    ("GET", "/api/android/offline-snapshot"),
    ("POST", "/api/android/offline-create"),
})


def widget_counts(tasks, reminders, now_ts):
    now = datetime.fromtimestamp(now_ts, timezone(timedelta(hours=3)))
    end = int((now.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)).timestamp())
    return {"tasks": sum(1 for t in tasks if isinstance(t, dict) and not t.get("done")),
            "reminders": sum(1 for t in reminders if isinstance(t, dict) and t.get("status") == "active"
                             and type(t.get("next_run_utc_ts")) is int and t["next_run_utc_ts"] < end),
            "updated": now_ts}


def offline_snapshot(notes, tasks, now_ts):
    result = {"version": 1, "updated": now_ts, "notes": [], "tasks": [], "limited": False}
    for key, records, cap in (("notes", notes, 50), ("tasks", tasks, 200)):
        if not isinstance(records, list):
            raise ValueError("Invalid snapshot source")
        if len(records) > cap:
            result["limited"] = True
        for record in records[:cap]:
            if not isinstance(record, dict):
                continue
            body = record.get("text")
            if not isinstance(body, str) or not body.strip():
                continue
            if len(body) > 4000:
                result["limited"] = True
            row = {"text": body[:4000]}
            if key == "tasks":
                row["done"] = record.get("done") is True
                name = record.get("list")
                if isinstance(name, str):
                    row["list"] = name[:120]
            rid, revision = record.get("id"), record.get("_revision")
            if (len(body) <= 4000 and type(rid) is int and 0 < rid <= 2**63-1
                    and type(revision) is str and re.fullmatch(r"[a-f0-9]{64}", revision)
                    and (key == "notes" or (isinstance(record.get("list"), str) and len(record["list"]) <= 120))):
                row.update(id=rid, revision=revision)
            result[key].append(row)
    return result


def native_route(method, path):
    return (method, path) in _NATIVE


FULL_ORIGIN = "https://45-15-252-19.sslip.io"
FULL_COOKIE = "__Host-npcore_android"
FULL_COOKIE_TTL = 30 * 86400


def owner_allowed(ns, uid):
    return uid == ns["_ADMIN_USER_ID"] and ns["_gate_uid_ok"](uid)


def user_android_allowed(ns, uid):
    """Allow registered MiniApp accounts only after isolation is ready."""
    if type(uid) is not int or uid <= 0 or not ns["_gate_uid_ok"](uid):
        return False
    if uid == ns["_ADMIN_USER_ID"]:
        return True
    if ns.get("_USERS_ISOLATION_READY") is not True:
        return False
    return os.environ.get("NPCORE_ANDROID_USERS_ENABLED", "1") == "1"


def credential_store(ns, user_only=False):
    directory = Path(ns["_NOTES_PATH"]).parent / ".android-auth"
    directory.mkdir(mode=0o700, exist_ok=True)
    st = directory.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_mode & 0o077:
        raise HTTPException(503, "Android credential storage unavailable")
    return sessions.Store(directory / "android_sessions.db",
                          lambda uid: user_android_allowed(ns, uid)
                          and (not user_only or uid != ns["_ADMIN_USER_ID"]))


def full_cookie_present(request):
    return FULL_COOKIE in request.cookies


async def full_web_uid(request, ns):
    # A full session is available only through the dedicated cookie. Native bearer
    # credentials and Telegram query parameters cannot silently elevate scope.
    if not full_cookie_present(request):
        return None
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        if request.headers.get("origin") != FULL_ORIGIN:
            raise HTTPException(403, "Недопустимый источник запроса")
        if request.headers.get("sec-fetch-site", "") not in ("", "same-origin"):
            raise HTTPException(403, "Недопустимый источник запроса")
    value = request.cookies.get(FULL_COOKIE, "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", value):
        raise HTTPException(401, "Подключи NPCore заново")
    try:
        return await asyncio.to_thread(credential_store(ns).authenticate_full, value)
    except sessions.AccessDenied:
        raise HTTPException(401, "Подключи NPCore заново") from None


def register(app, ns):
    import user_telegram_gateway
    user_telegram_gateway.register(app, ns)
    def store(user_only=False):
        return credential_store(ns, user_only=user_only)

    def signed(request, owner_only=False):
        uid = getattr(request.state, "uid", None)
        permitted = owner_allowed(ns, uid) if owner_only else user_android_allowed(ns, uid)
        if not permitted:
            raise HTTPException(403, "Подключение Android недоступно для этого аккаунта")
        return uid

    def token(request):
        value = request.headers.get("Authorization", "")
        return value[7:] if value.startswith("Bearer ") else ""

    def call(method, *args, user_only=False):
        try:
            return getattr(store(user_only=user_only), method)(*args)
        except sessions.AccessDenied:
            raise HTTPException(401, "Подключи NPCore заново") from None
        except sessions.DeviceLimit:
            raise HTTPException(409, "Отзови старое устройство") from None
        except ValueError:
            raise HTTPException(422, "Некорректные данные") from None

    def reply(data):
        return JSONResponse(data, headers={"Cache-Control": "no-store"})

    @app.api_route("/api/android/npcore.apk", methods=["GET", "HEAD"])
    async def download_apk():
        if not APK_PATH.is_file():
            raise HTTPException(503, "Установщик пока недоступен")
        return FileResponse(APK_PATH, media_type="application/vnd.android.package-archive",
                            filename="NPCore_1.0.9.apk",
                            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})

    @app.api_route("/api/android/user.apk", methods=["GET", "HEAD"])
    async def download_user_apk():
        if not USER_APK_PATH.is_file():
            raise HTTPException(503, "Пользовательская сборка пока недоступна")
        return FileResponse(USER_APK_PATH, media_type="application/vnd.android.package-archive",
                            filename="NPCore_User_1.0.10.apk",
                            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})

    @app.get("/api/android/availability")
    def availability(request: Request):
        uid = getattr(request.state, "uid", None)
        return reply({"available": user_android_allowed(ns, uid),
                      "owner": owner_allowed(ns, uid)})

    @app.post("/api/android/code")
    def code(request: Request):
        return reply({"ok": True, **call("issue", signed(request, owner_only=True))})

    @app.post("/api/android/full/code")
    def full_code(request: Request, body: dict):
        # Enrollment requires a fresh signed MiniApp launch, never an Android cookie.
        uid = signed(request)
        if getattr(request.state, "android_full", False):
            raise HTTPException(403, "Подтверди подключение в Telegram или VK")
        if body != {"confirm_full_access": True} or type(body.get("confirm_full_access")) is not bool:
            raise HTTPException(422, "Подтверди полный доступ")
        return reply({"ok": True, **call("issue_full", uid)})

    @app.post("/api/android/full/user-link/approve")
    async def approve_user_link(request: Request):
        raw = request.headers.get("X-Telegram-Init-Data", "")
        if not raw or len(raw)>16384 or getattr(request.state,"android_full",False):
            raise HTTPException(403,"Открой запрос из Telegram")
        try:
            pairs = dict(parse_qsl(raw, strict_parsing=True, keep_blank_values=True))
            launch = pairs.get("start_param","")
            auth_date = int(pairs["auth_date"])
            if not re.fullmatch(r"npuser_[a-f0-9]{64}",launch) or "hash" not in pairs or abs(int(time.time())-auth_date)>300:
                raise ValueError()
        except (ValueError, KeyError):
            raise HTTPException(403,"Запрос устарел или недействителен") from None
        uid = ns["_verify_init_data"](raw)
        if uid is None or uid != getattr(request.state,"uid",None) or owner_allowed(ns,uid) or not user_android_allowed(ns,uid):
            raise HTTPException(403,"Вход недоступен для этого аккаунта")
        raw_body = bytearray()
        async for part in request.stream():
            if len(raw_body)+len(part)>256:
                raise HTTPException(413,"Некорректный запрос")
            raw_body.extend(part)
        try:
            body = json.loads(raw_body)
        except (ValueError, UnicodeError):
            raise HTTPException(422,"Некорректный запрос") from None
        if body != {"confirm": True} or type(body.get("confirm")) is not bool:
            raise HTTPException(422,"Подтверди вход")
        await asyncio.to_thread(call,"approve_user_link",uid,launch[7:],user_only=True)
        return reply({"ok":True})

    @app.post("/api/android/full/user-link/redeem")
    async def redeem_user_link(request: Request):
        raw = bytearray()
        async for part in request.stream():
            if len(raw)+len(part)>1024:
                raise HTTPException(413,"Некорректный запрос")
            raw.extend(part)
        try:
            body = json.loads(raw)
            if type(body) is not dict or set(body)!={"proof","name"}:
                raise ValueError()
        except (ValueError, UnicodeError):
            raise HTTPException(422,"Некорректный запрос") from None
        result = await asyncio.to_thread(call,"redeem_user_link",body["proof"],body["name"],user_only=True)
        return reply(result)

    @app.get("/android/app")
    async def android_page(request: Request):
        uid = await full_web_uid(request, ns)
        if uid is None:
            raise HTTPException(401, "Подключи NPCore заново")
        source = await asyncio.to_thread(Path(ns["_MINIAPP_HTML"]).read_text, encoding="utf-8")
        marker = '<script src="/telegram-web-app.js"></script>'
        if source.count(marker) != 1:
            raise HTTPException(503, "Android interface unavailable")
        # A non-secret account identifier is needed by existing per-account caches.
        source = source.replace(marker, '<script>window.NPCoreAndroidUid=' + str(int(uid)) +
                                ';</script><script src="/android/platform.js"></script>', 1)
        if owner_allowed(ns, uid):
            source = source.replace("</body>", '<script defer src="/api/android/telegram/ui.js"></script><script defer src="/api/android/quick.js"></script></body>', 1)
        elif user_android_allowed(ns, uid):
            scripts = '<script defer src="/api/android/user-quick.js"></script>'
            if user_telegram_gateway.enabled():
                scripts += '<script>window.NPCoreUserTelegram=true;</script><script defer src="/api/android/user-telegram/ui.js"></script>'
            source = source.replace("</body>", scripts + "</body>", 1)
        return HTMLResponse(source, headers={"Cache-Control": "no-store",
                                             "Referrer-Policy": "no-referrer",
                                             "X-Frame-Options": "DENY"})

    @app.get("/api/android/quick.js")
    async def android_quick(request: Request):
        uid = await full_web_uid(request, ns)
        if not owner_allowed(ns, uid):
            raise HTTPException(403, "Только для владельца")
        return FileResponse(Path(__file__).with_name("android_native_quick.js"), media_type="application/javascript",
                            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})

    @app.get("/api/android/user-quick.js")
    async def android_user_quick(request: Request):
        uid = await full_web_uid(request, ns)
        if uid is None or owner_allowed(ns, uid) or not user_android_allowed(ns, uid):
            raise HTTPException(403, "Только для подключенного пользователя")
        return FileResponse(Path(__file__).with_name("android_native_quick.js"), media_type="application/javascript",
                            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})

    @app.get("/android/platform.js")
    async def android_platform():
        return FileResponse(Path(__file__).parent / "android_platform.js",
                            media_type="application/javascript",
                            headers={"Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"})

    @app.post("/api/android/full/pair")
    def full_pair(body: dict):
        return reply({"ok": True, **call("pair", body.get("code"), body.get("name"), True)})

    @app.post("/api/android/full/user-pair")
    def full_user_pair(body: dict):
        return reply({"ok": True, **call("pair", body.get("code"), body.get("name"), True, user_only=True)})

    def issue_web_cookie(request, user_only=False):
        value = token(request)
        uid = call("authenticate_full", value, user_only=user_only)
        response = reply({"ok": True, "uid": uid})
        response.set_cookie(FULL_COOKIE, value, max_age=FULL_COOKIE_TTL,
                            secure=True, httponly=True, samesite="strict", path="/")
        return response

    @app.post("/api/android/full/web-session")
    def full_web_session(request: Request):
        return issue_web_cookie(request)

    @app.post("/api/android/full/user-web-session")
    def full_user_web_session(request: Request):
        return issue_web_cookie(request, user_only=True)

    @app.get("/api/android/devices")
    def devices(request: Request):
        return reply({"devices": call("devices", signed(request))})

    @app.post("/api/android/revoke")
    def revoke(request: Request, body: dict):
        uid = signed(request)
        if set(body) != {"device_id"}:
            raise HTTPException(422, "Укажи устройство")
        return reply({"ok": call("revoke", uid, body["device_id"])})

    @app.post("/api/android/pair")
    def pair(body: dict):
        return reply({"ok": True, **call("pair", body.get("code"), body.get("name"))})

    @app.get("/api/android/session")
    def session(request: Request):
        call("authenticate", token(request))
        return reply({"ok": True})

    @app.post("/api/android/disconnect")
    def disconnect(request: Request):
        call("disconnect", token(request))
        return reply({"ok": True})

    async def read(request, handler):
        # Native token never authenticates the general MiniApp gate.
        uid = await asyncio.to_thread(call, "authenticate", token(request))
        if not owner_allowed(ns, uid):
            raise HTTPException(403, "Открой личные записи в основном приложении")
        request.state.uid = uid
        context = ns["_REQ_UID"]
        reset = context.set(uid)
        try:
            return reply(await ns[handler](request=request))
        finally:
            context.reset(reset)

    @app.get("/api/android/notes")
    async def notes(request: Request):
        return await read(request, "api_notes")

    @app.get("/api/android/todos")
    async def todos(request: Request):
        return await read(request, "api_todos")

    @app.get("/api/android/reminders")
    async def reminders(request: Request):
        return await read(request, "api_reminders_list")



    async def reminder_notice_uid(request, web=False):
        uid = await full_web_uid(request, ns) if web else await asyncio.to_thread(call, "authenticate_full", token(request))
        if not user_android_allowed(ns, uid):
            raise HTTPException(403, "Недоступно для этого аккаунта")
        return uid

    def reminder_notice_identity(body):
        from android_reminder_notifications import identity
        try:
            identity(body)
        except ValueError:
            raise HTTPException(422, "Некорректное срабатывание напоминания") from None
        return body

    @app.get("/api/android/reminder-notices")
    async def reminder_notices(request: Request):
        from android_reminder_notifications import listing
        uid = await reminder_notice_uid(request)
        items = await asyncio.to_thread(listing, ns["DB_PATH"], uid)
        if await reminder_notice_uid(request) != uid:
            raise HTTPException(403, "Account mismatch")
        return reply({"items": items})

    async def reminder_notice_complete(body, request, web=False):
        uid = await reminder_notice_uid(request, web)
        body = reminder_notice_identity(body)
        request.state.uid = uid
        request.state.npcore_reminder_notice = body
        context = ns["_REQ_UID"]
        reset = context.set(uid)
        try:
            result = await ns["api_reminder_done"](body["id"], request=request)
            if not result.get("ok"):
                raise HTTPException(409, "Напоминание изменилось или уже выполнено")
            return reply(result)
        finally:
            context.reset(reset)

    @app.post("/api/android/reminder-notice-done")
    async def reminder_notice_done(body: dict, request: Request):
        return await reminder_notice_complete(body, request)

    @app.post("/api/reminders/notification-done")
    async def reminder_notice_web_done(body: dict, request: Request):
        return await reminder_notice_complete(body, request, True)

    @app.post("/api/reminders/notification-detail")
    async def reminder_notice_detail(body: dict, request: Request):
        from android_reminder_notifications import detail
        uid = await reminder_notice_uid(request, True)
        body = reminder_notice_identity(body)
        item = await asyncio.to_thread(detail, ns["DB_PATH"], uid, body, ns["_rem_row_to_dict"])
        if await reminder_notice_uid(request, True) != uid:
            raise HTTPException(403, "Account mismatch")
        if item is None:
            raise HTTPException(409, "Напоминание изменилось или уже выполнено")
        return reply({"item": item, "occurrence": body})

    @app.get("/api/android/widget-summary")
    async def widget_summary(request: Request):
        uid = await asyncio.to_thread(call, "authenticate_full", token(request))
        if not owner_allowed(ns, uid):
            raise HTTPException(403, "Только для владельца")
        request.state.uid = uid
        context = ns["_REQ_UID"]
        reset = context.set(uid)
        try:
            tasks = await ns["api_todos"](request=request)
            reminders = await ns["api_reminders_list"](request=request)
            return reply(widget_counts(tasks, reminders["items"], int(time.time())))
        finally:
            context.reset(reset)


    async def widget_authenticate(credential, user_only):
        uid = await asyncio.to_thread(call, "authenticate_full", credential, user_only=user_only)
        if not user_android_allowed(ns, uid) or owner_allowed(ns, uid) == user_only:
            raise HTTPException(403, "Недоступно для этого аккаунта")
        return uid

    async def widget_summary_v2(request, user_only):
        from quick_assistant import owned_tasks
        from json_storage import StorageError
        credential = token(request)
        uid = await widget_authenticate(credential, user_only)
        request.state.uid = uid
        context = ns["_REQ_UID"]
        reset = context.set(uid)
        try:
            tasks = owned_tasks(ns["_read_json"](ns["_TODOS_PATH"]), uid, ns["_ADMIN_USER_ID"])
            raw_notes = ns["_read_json"](ns["_NOTES_PATH"])
            if not isinstance(raw_notes, list):
                raise ValueError("Invalid notes snapshot")
            notes = sum(1 for n in raw_notes if isinstance(n, dict)
                        and ns["_note_owned"](n, uid) and n.get("collection") != "memes")
            reminders = await ns["api_reminders_list"](request=request)
            if not isinstance(reminders.get("items"), list):
                raise ValueError("Invalid reminder snapshot")
            result = widget_counts(tasks, reminders["items"], int(time.time()))
            result["notes"] = notes
            result["active_reminders"] = sum(1 for n in reminders["items"]
                                             if isinstance(n, dict) and n.get("status") == "active")
            if await widget_authenticate(credential, user_only) != uid:
                raise HTTPException(403, "Account mismatch")
            return reply(result)
        except (StorageError, ValueError, KeyError, TypeError, OSError):
            raise HTTPException(503, "Счётчики недоступны", headers={"Cache-Control": "no-store"}) from None
        finally:
            context.reset(reset)

    @app.get("/api/android/widget-summary-v2")
    async def owner_widget_summary_v2(request: Request):
        return await widget_summary_v2(request, False)

    @app.get("/api/android/user-widget-summary")
    async def user_widget_summary(request: Request):
        return await widget_summary_v2(request, True)

    async def widget_unread(request, user_only):
        import hashlib
        import android_telegram_access as access
        import android_telegram_api as owner_gateway
        credential = token(request)
        uid = await widget_authenticate(credential, user_only)
        async def read_counts():
            if user_only:
                if not user_telegram_gateway.enabled():
                    raise HTTPException(503, "Чаты недоступны")
                device = hashlib.sha256(credential.encode("ascii")).hexdigest()
                async def list_peers():
                    result = await user_telegram_gateway.rpc(uid, device, {"op":"list"})
                    return {access.peer_id(x["peer_id"]) for x in result["selected"]}
                async def catalog():
                    return await user_telegram_gateway.rpc(uid, device, {"op":"catalog"})
            else:
                verified = await owner_gateway.rpc(uid, "identity")
                store = access.Selection(uid, verified["owner"], access.DEFAULT_DIR)
                async def list_peers():
                    return {access.peer_id(x["peer_id"]) for x in await asyncio.to_thread(store.list)}
                async def catalog():
                    return await owner_gateway.rpc(uid, "catalog")
            chosen = await list_peers()
            if not chosen:
                return 0
            data = await catalog()
            access.verify_telegram_account(uid, data["owner"])
            chosen &= await list_peers()
            unread = set()
            for row in data["dialogs"]:
                if row["peer_id"] not in chosen or row["peer_id"] == str(uid):
                    continue
                count = row["unread"]
                if type(count) is not int or count < 0:
                    raise ValueError("Invalid unread count")
                if count or row.get("unread_mark") is True:
                    unread.add(row["peer_id"])
            return len(unread)
        try:
            count = await asyncio.wait_for(read_counts(), timeout=12)
            if await widget_authenticate(credential, user_only) != uid:
                raise HTTPException(403, "Account mismatch")
            return reply({"unread_chats": count, "updated": int(time.time())})
        except (ValueError, KeyError, TypeError, OSError, asyncio.TimeoutError):
            raise HTTPException(503, "Счётчик чатов недоступен") from None

    @app.get("/api/android/widget-unread")
    async def owner_widget_unread(request: Request):
        return await widget_unread(request, False)

    @app.get("/api/android/user-widget-unread")
    async def user_widget_unread(request: Request):
        return await widget_unread(request, True)

    @app.get("/api/android/offline-snapshot")
    async def offline_snapshot_endpoint(request: Request):
        credential = token(request)
        uid = await asyncio.to_thread(call, "authenticate_full", credential)
        if not owner_allowed(ns, uid):
            raise HTTPException(403, "Только для владельца")
        request.state.uid = uid
        context = ns["_REQ_UID"]
        reset = context.set(uid)
        try:
            notes = await ns["api_notes"](request=request)
            tasks = await ns["api_todos"](request=request)
            if await asyncio.to_thread(call, "authenticate_full", credential) != uid:
                raise HTTPException(403, "Только для владельца")
            return reply(offline_snapshot(notes, tasks, int(time.time())))
        finally:
            context.reset(reset)


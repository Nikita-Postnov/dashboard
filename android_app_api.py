"""Android API v0.1: separate capabilities, explicit read-only data routes."""
from pathlib import Path
import stat

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse

import android_sessions as sessions

APK_PATH = Path("/root/npcore-android-releases/0.1/NPCore_0.1.apk")

_NATIVE = frozenset({
    ("GET", "/api/android/npcore.apk"),
    ("HEAD", "/api/android/npcore.apk"),
    ("POST", "/api/android/pair"),
    ("GET", "/api/android/session"),
    ("POST", "/api/android/disconnect"),
    ("GET", "/api/android/notes"),
    ("GET", "/api/android/todos"),
    ("GET", "/api/android/reminders"),
})


def native_route(method, path):
    return (method, path) in _NATIVE


def register(app, ns):
    def allowed(uid):
        return uid == ns["_ADMIN_USER_ID"] and ns["_gate_uid_ok"](uid)

    def store():
        directory = Path(ns["_NOTES_PATH"]).parent / ".android-auth"
        directory.mkdir(mode=0o700, exist_ok=True)
        st = directory.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_mode & 0o077:
            raise HTTPException(503, "Android credential storage unavailable")
        return sessions.Store(directory / "android_sessions.db", allowed)

    def signed(request):
        uid = getattr(request.state, "uid", None)
        if not allowed(uid):
            raise HTTPException(403, "Только для владельца")
        return uid

    def token(request):
        value = request.headers.get("Authorization", "")
        return value[7:] if value.startswith("Bearer ") else ""

    def call(method, *args):
        try:
            return getattr(store(), method)(*args)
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
                            filename="NPCore_0.1.apk",
                            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})

    @app.post("/api/android/code")
    def code(request: Request):
        return reply({"ok": True, **call("issue", signed(request))})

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
        uid = call("authenticate", token(request))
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

"""Android user-only Telegram gateway; no fallback to the owner's bridge."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
from fastapi import HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
import android_app_api as android

SOCKET = Path("/var/lib/npcore-user-telegram/bridge.sock")
MAX_BODY = 12 * 1024 * 1024

def enabled():
    return os.environ.get("NPCORE_USER_TELEGRAM_ENABLED") == "1"

async def require_user(request, ns):
    if not enabled():
        raise HTTPException(404, "User chats unavailable")
    uid = await android.full_web_uid(request, ns)
    if type(uid) is not int or uid == ns["_ADMIN_USER_ID"] or not android.user_android_allowed(ns, uid):
        raise HTTPException(403, "User Android session required")
    return uid

async def rpc(uid, device, payload):
    writer = None
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_unix_connection(str(SOCKET), limit=MAX_BODY), 3)
        writer.write(json.dumps({"uid":uid,"device":device,"payload":payload}, ensure_ascii=False).encode()+b"\n")
        await asyncio.wait_for(writer.drain(), 5)
        raw = await asyncio.wait_for(reader.readline(), 95)
        if not raw.endswith(b"\n") or len(raw)>MAX_BODY:
            raise ValueError()
        result = json.loads(raw)
        if type(result) is not dict:
            raise ValueError()
        if result.get("ok") is True and "data" in result:
            return result["data"]
        code = result.get("status")
        if type(code) is int and code in (403,404,409,422,428,429,503):
            raise HTTPException(code, "User Telegram operation unavailable")
        raise ValueError()
    except (OSError, ValueError, asyncio.TimeoutError):
        raise HTTPException(503, "User Telegram service unavailable") from None
    finally:
        if writer:
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass

def register(app, ns):
    @app.get("/api/android/user-telegram/ui.js")
    async def ui(request: Request):
        await require_user(request, ns)
        return FileResponse(Path(__file__).with_name("android_telegram_ui.js"), media_type="application/javascript",
                            headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"})

    @app.post("/api/android/user-telegram/command")
    async def command(request: Request):
        uid = await require_user(request, ns)
        raw = bytearray()
        async for part in request.stream():
            if len(raw)+len(part)>MAX_BODY:
                raise HTTPException(413, "Request too large")
            raw.extend(part)
        try:
            payload = json.loads(raw)
            if type(payload) is not dict or type(payload.get("op")) is not str:
                raise ValueError()
            if {"uid","owner","device","session","proof","token"} & payload.keys():
                raise ValueError()
        except (ValueError,TypeError):
            raise HTTPException(422, "Invalid command") from None
        device = hashlib.sha256(request.cookies[android.FULL_COOKIE].encode("ascii")).hexdigest()
        result = await rpc(uid,device,payload)
        if await require_user(request, ns) != uid:
            raise HTTPException(403, "Account mismatch")
        return JSONResponse(result, headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"})

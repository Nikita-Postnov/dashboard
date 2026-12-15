"""Android-only, owner-only Telegram RPC. No public socket or Telegram token."""
import asyncio
import json
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

import android_telegram_access as access
import android_app_api as android
import android_sessions as sessions

MAX_BODY = 12 * 1024 * 1024
MAX_RESPONSE = 12 * 1024 * 1024


async def rpc(owner, op, **args):
    writer = None
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_unix_connection(
            str(access.DEFAULT_DIR / "bridge.sock"), limit=MAX_RESPONSE), timeout=3)
        writer.write(json.dumps({**args, "owner": owner, "op": op}, ensure_ascii=False).encode() + b"\n")
        await asyncio.wait_for(writer.drain(), timeout=3)
        raw = await asyncio.wait_for(reader.readline(), timeout=95)
        if not raw.endswith(b"\n") or len(raw) > MAX_RESPONSE:
            raise ValueError()
        result = json.loads(raw)
    except (OSError, ValueError, asyncio.TimeoutError):
        raise HTTPException(503, "Telegram недоступен") from None
    finally:
        if writer:
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass
    if not isinstance(result, dict) or result.get("ok") is not True:
        error = result.get("error") if isinstance(result, dict) else None
        raise HTTPException({"denied": 403, "invalid": 422, "uncertain": 409}.get(error, 503),
                            "Операция Telegram не выполнена")
    return result["data"]


async def notification_status(owner, preview="hidden"):
    if preview not in ("hidden", "sender", "full"):
        raise ValueError("Invalid notification mode")
    verified = await rpc(owner, "identity")
    store = access.Selection(owner, verified["owner"], access.DEFAULT_DIR)
    if (await asyncio.to_thread(store.privacy))["notifications"] == "none":
        return {"chats": []}
    entries = await asyncio.to_thread(store.list)
    enabled = {x["peer_id"] for x in entries if x["notifications"]}
    if not enabled:
        return {"chats": []}
    catalog = await rpc(owner, "catalog")
    access.verify_telegram_account(owner, catalog["owner"])
    enabled &= {x["peer_id"] for x in await asyncio.to_thread(store.list) if x["notifications"]}
    if (await asyncio.to_thread(store.privacy))["notifications"] == "none":
        return {"chats": []}
    chats = []
    for x in catalog["dialogs"]:
        if x["peer_id"] not in enabled:
            continue
        row = {"peer_id": x["peer_id"], "last_id": x["last_id"], "unread": x["unread"]}
        if x.get("forum") is True:
            row["forum"] = True
            topic = x.get("last_topic_id")
            if type(topic) is int and 0 < topic <= 2147483647 and x["unread"] > 0:
                try:
                    detail = await rpc(owner, "forum", peer=x["peer_id"], action="resolve", topic_id=topic, message_id=x["last_id"])
                    if detail["topic"]["id"] == topic:
                        row["topic_id"] = topic
                        row["topic_muted"] = detail["topic"]["muted"] is True
                except (HTTPException, ValueError, KeyError, TypeError):
                    pass
        if preview != "hidden" and x["unread"] > 0 and x.get("last_out") is False:
            title = x.get("title")
            if isinstance(title, str):
                row["title"] = " ".join(title.split())[:100]
            if preview == "full":
                body = x.get("last_text")
                if isinstance(body, str):
                    row["text"] = " ".join(body.split())[:240]
        chats.append(row)
    enabled &= {x["peer_id"] for x in await asyncio.to_thread(store.list) if x["notifications"]}
    if (await asyncio.to_thread(store.privacy))["notifications"] == "none":
        return {"chats": []}
    return {"chats": [row for row in chats if row["peer_id"] in enabled]}


def register(app, ns):
    @app.post("/api/android/telegram/notification-status")
    async def notification_endpoint(request: Request):
        value = request.headers.get("Authorization", "")
        if not value.startswith("Bearer "):
            raise HTTPException(401, "Android session required")
        try:
            owner = await asyncio.to_thread(android.credential_store(ns).authenticate_full, value[7:])
        except sessions.AccessDenied:
            raise HTTPException(401, "Android session required") from None
        if type(owner) is not int or not android.owner_allowed(ns, owner):
            raise HTTPException(403, "Только для владельца")
        try:
            preview = request.headers.get("X-NPCore-Notification-Preview", "hidden")
            if preview not in ("hidden", "sender", "full"):
                raise HTTPException(422, "Недопустимый режим уведомлений")
            result = await notification_status(owner, preview)
            try:
                current = await asyncio.to_thread(android.credential_store(ns).authenticate_full, value[7:])
            except sessions.AccessDenied:
                raise HTTPException(401, "Android session required") from None
            if current != owner or not android.owner_allowed(ns, current):
                raise HTTPException(403, "Только для владельца")
        except (ValueError, KeyError, OSError, access.sqlite3.Error):
            raise HTTPException(503, "Telegram недоступен") from None
        return JSONResponse(result, headers={"Cache-Control": "no-store"})

    @app.post("/api/android/telegram/notification-watch")
    async def notification_watch(request: Request):
        value = request.headers.get("Authorization", "")
        if not value.startswith("Bearer "):
            raise HTTPException(401, "Android session required")
        credential = value[7:]
        async def authenticate():
            try:
                uid = await asyncio.to_thread(android.credential_store(ns).authenticate_full, credential)
            except sessions.AccessDenied:
                raise HTTPException(401, "Android session required") from None
            if type(uid) is not int or not android.owner_allowed(ns, uid):
                raise HTTPException(403, "Только для владельца")
            return uid
        owner = await authenticate()
        raw = bytearray()
        async for part in request.stream():
            if len(raw) + len(part) > 1024:
                raise HTTPException(413, "Слишком большой запрос")
            raw.extend(part)
        try:
            body = json.loads(raw)
            if not isinstance(body, dict) or set(body) != {"since"}:
                raise ValueError()
            since = body["since"]
            if since is not None and (type(since) is not str or len(since) != 32
                                      or any(ch not in "0123456789abcdef" for ch in since)):
                raise ValueError()
        except (ValueError, TypeError):
            raise HTTPException(422, "Некорректный запрос") from None
        try:
            verified = await rpc(owner, "identity")
            store = access.Selection(owner, verified["owner"], access.DEFAULT_DIR)
            async def allowed():
                return ((await asyncio.to_thread(store.privacy))["notifications"] != "none"
                        and any(x["notifications"] for x in await asyncio.to_thread(store.list)))
            enabled = await allowed()
            result = await rpc(owner, "watch", since=since) if enabled else {"revision": None}
            if await authenticate() != owner:
                raise HTTPException(403, "Только для владельца")
            enabled = enabled and await allowed()
            revision = result["revision"] if enabled else None
            if enabled and (type(revision) is not str or len(revision) != 32
                            or any(ch not in "0123456789abcdef" for ch in revision)):
                raise ValueError()
        except (ValueError, KeyError, OSError, access.sqlite3.Error):
            raise HTTPException(503, "Telegram недоступен") from None
        return JSONResponse({"enabled": enabled, "revision": revision}, headers={"Cache-Control": "no-store"})

    @app.get("/api/android/telegram/ui.js")
    async def ui(request: Request):
        from fastapi.responses import FileResponse
        from pathlib import Path
        await access.require_owner(request, ns)
        return FileResponse(Path(__file__).with_name("android_telegram_ui.js"),
                            media_type="application/javascript",
                            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


    @app.post("/api/android/telegram/command")
    async def command(request: Request):
        owner = await access.require_owner(request, ns)
        # No signed-launch fallback. All commands are POST with Android origin
        # validation even for reads; no sensitive data in URLs.
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > MAX_BODY:
                raise HTTPException(413, "Слишком большой запрос")
            raw.extend(chunk)
        try:
            data = json.loads(raw)
            if not isinstance(data, dict):
                raise ValueError()
            op = data.pop("op", None)
            permitted = {
                "catalog": set(), "list": set(), "set_offline": {"confirm"}, "forum": {"peer", "action", "topic_id", "cursor", "query", "offset", "text", "reply_to", "request_id", "name", "base64", "message_id", "confirm", "emoji", "enabled", "title", "capture"}, "archive": {"peer", "enabled"}, "search_selected": {"query", "peers"}, "transcribe": {"peer", "message_id", "confirm"}, "watch": {"since"}, "set_privacy": {"read_lock", "hide_previews", "notifications"}, "drafts": set(), "save_draft": {"peer", "text"}, "add": {"peer"},
                "remove": {"peer"}, "notifications": {"peer", "enabled"},
                "history": {"peer", "limit", "offset"},
                "search": {"peer", "limit", "offset", "query"},
                "send": {"peer", "text", "reply_to", "format", "request_id"},
                "edit": {"peer", "text", "message_id", "format"},
                "read": {"peer", "message_id"},
                "mark_unread": {"peer", "confirm"}, "pinned_messages": {"peer", "offset"},
                "peer_profile": {"peer"}, "activity": {"peer"},
                "delete": {"peer", "message_id", "confirm"},
                "upload": {"peer", "name", "base64", "text", "voice", "reply_to", "force_document", "request_id", "capture", "trim"},
                "album": {"peer", "files", "text", "reply_to", "request_id"},
                "first_unread": {"peer"},
                "react": {"peer", "message_id", "emoji"},
                "pin": {"peer", "message_id", "enabled", "confirm"},
                "schedule": {"peer", "text", "at", "confirm", "request_id"},
                "forward_many": {"peer", "message_ids", "target_peer", "confirm", "request_id"},
                "download": {"peer", "message_id"},
                "preview": {"peer", "message_id"},
                "avatar": {"peer"},
                "forward": {"peer", "message_id", "target_peer", "confirm", "request_id"},
            }
            if type(op) is not str or op not in permitted or set(data) - permitted[op]:
                raise ValueError()
            if op == "set_offline":
                if data.get("confirm") is not True:
                    raise ValueError()
            if "peer" in permitted[op]:
                access.peer_id(data.get("peer"))
            if op in ("watch", "activity"):
                if set(data) != ({"since"} if op == "watch" else {"peer"}):
                    raise ValueError()
                result = await rpc(owner, op, **data)
                if await access.require_owner(request, ns) != owner:
                    raise HTTPException(403, "Только для владельца")
                return JSONResponse(result, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
            verified = await rpc(owner, "identity")
            store = access.Selection(owner, verified["owner"], access.DEFAULT_DIR)
            if op == "list":
                result = {"selected": await asyncio.to_thread(store.list), "watch": True, "outgoing_ids": True,
                          "privacy": await asyncio.to_thread(store.privacy),
                          "archived": await asyncio.to_thread(store.archived), "chats3": True, "chats8": True, "manual_offline": True, "forum_topics": True}
            elif op == "set_offline":
                result = await rpc(owner, op, confirm=True)
                if result.get("owner") != owner or result.get("ok") is not True:
                    raise HTTPException(503, "Telegram не подтвердил изменение статуса")
            elif op == "archive":
                await asyncio.to_thread(store.set_archive, data["peer"], data["enabled"])
                result = {"ok": True}
            elif op == "search_selected":
                peers, query = data["peers"], data["query"]
                if type(peers) is not list or not 1 <= len(peers) <= 5 or type(query) is not str or not 1 <= len(query.strip()) <= 256:
                    raise ValueError()
                peers = list(dict.fromkeys(access.peer_id(p) for p in peers))
                for p in peers:
                    await asyncio.to_thread(store.require_selected, p)
                result = await rpc(owner, op, peers=peers, query=query.strip())
                still = {p["peer_id"] for p in await asyncio.to_thread(store.list)}
                result["matches"] = [row for row in result["matches"] if row["peer_id"] in still]
                if await access.require_owner(request, ns) != owner:
                    raise HTTPException(403, "Только для владельца")
            elif op == "set_privacy":
                result = await asyncio.to_thread(store.set_privacy, data["read_lock"], data["hide_previews"], data["notifications"])
            elif op == "drafts":
                result = {"drafts": await asyncio.to_thread(store.drafts)}
            elif op == "save_draft":
                await asyncio.to_thread(store.save_draft, data["peer"], data.get("text"))
                result = {"ok": True}
            elif op == "catalog":
                result = await rpc(owner, op)
                if (await asyncio.to_thread(store.privacy))["hide_previews"]:
                    for row in result["dialogs"]:
                        row.pop("last_text", None)
            elif op == "add":
                catalog = await rpc(owner, "catalog")
                access.verify_telegram_account(owner, catalog["owner"])
                await asyncio.to_thread(store.add, data["peer"],
                                        {x["peer_id"] for x in catalog["dialogs"]})
                result = {"ok": True}
            elif op == "remove":
                await asyncio.to_thread(store.remove, data["peer"])
                result = {"ok": True}
            elif op == "notifications":
                await asyncio.to_thread(store.notifications, data["peer"], data.get("enabled"))
                result = {"ok": True}
            else:
                await asyncio.to_thread(store.require_selected, data["peer"])
                if op == "read" and (await asyncio.to_thread(store.privacy))["read_lock"]:
                    raise HTTPException(403, "Отметка прочтения отключена")
                if op == "transcribe" and data.get("confirm") is not True:
                    raise ValueError()
                if op in ("forward", "forward_many"):
                    access.peer_id(data.get("target_peer"))
                    if data.get("confirm") is not True:
                        raise ValueError()
                    await asyncio.to_thread(store.require_selected, data["target_peer"])
                result = await rpc(owner, op, **data)
                if op == "transcribe":
                    await asyncio.to_thread(store.require_selected, data["peer"])
                    if await access.require_owner(request, ns) != owner:
                        raise HTTPException(403, "Только для владельца")
        except (ValueError, TypeError, KeyError):
            raise HTTPException(422, "Некорректный запрос") from None
        except (OSError, access.sqlite3.Error):
            raise HTTPException(503, "Хранилище недоступно") from None
        if await access.require_owner(request, ns) != owner:
            raise HTTPException(403, "Только для владельца")
        return JSONResponse(result, headers={"Cache-Control": "no-store",
                                            "Referrer-Policy": "no-referrer"})

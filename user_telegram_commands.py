"""Shared chat operations for the separate user Telegram service."""
import asyncio
from fastapi import HTTPException
import android_telegram_access as access
from npcore_telegram_bridge import Denied, Uncertain

async def execute(owner, payload, bridge, directory):
    async def rpc(uid, op, **args):
        if uid != owner:
            raise HTTPException(403, "Account mismatch")
        try:
            return await bridge.dispatch({**args, "owner": owner, "op": op})
        except Denied:
            raise HTTPException(403, "Operation denied") from None
        except Uncertain:
            raise HTTPException(409, "Unconfirmed send") from None

    async def verified_uid():
        actual = await rpc(owner, "identity")
        access.verify_telegram_account(owner, actual["owner"])
        return owner

    try:
        data = dict(payload) if type(payload) is dict else None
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
        if op == "watch":
            raise ValueError("User live watch not enabled")
        if op == "activity":
            return await rpc(owner, op, **data)
        verified = await rpc(owner, "identity")
        store = access.Selection(owner, verified["owner"], directory)
        if op == "list":
            result = {"selected": await asyncio.to_thread(store.list), "watch": False, "outgoing_ids": True,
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
            if await verified_uid() != owner:
                raise HTTPException(403, "Аккаунт Telegram не подтверждён")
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
                if await verified_uid() != owner:
                    raise HTTPException(403, "Аккаунт Telegram не подтверждён")
    except (ValueError, TypeError, KeyError):
        raise HTTPException(422, "Некорректный запрос") from None
    except (OSError, access.sqlite3.Error):
        raise HTTPException(503, "Хранилище недоступно") from None
    if await verified_uid() != owner:
        raise HTTPException(403, "Аккаунт Telegram не подтверждён")
    return result

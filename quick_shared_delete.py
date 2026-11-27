"""Single shared-item archive, using the existing shared_core transaction helpers."""
import hmac
import json
import re
import secrets
import time
from contextlib import closing

import quick_note_delete as signing
import quick_operation_registry as registry

_DOMAIN = "shared_item"
_COMMAND = re.compile(r"(удали|восстанови)\s+пункт\s+общего\s+списка\s+№\s*([1-9][0-9]{0,14})", re.I)

def parse(text):
    clean = text.strip().rstrip(".!?").strip()
    match = _COMMAND.fullmatch(clean)
    if not match:
        if re.match(r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*(?:восстанови\w*|верни)\b.*\b(?:пункт|список|списка)\b", clean, re.I):
            raise ValueError("Укажи один пункт: Восстанови пункт общего списка №42.")
        return None
    action = "delete" if match[1].casefold() == "удали" else "restore"
    registry.require_operation(action, _DOMAIN, action)
    return {"action": action, "id": int(match[2])}

def _exists(c, table):
    return c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone() is not None

def _membership(core, c, lid, uid):
    member = core._require(c, lid, uid)
    if member["role"] not in ("owner", "editor"):
        raise ValueError("Нет права изменять список")
    return member

def _snapshot(core, c, uid, rid, action, now):
    if action == "delete":
        item = dict(core._item(c, rid))
        lid = item["list_id"]
        member = _membership(core, c, lid, uid)
        if item["done"]:
            raise ValueError("Выполненный пункт удаляется по действующим правилам списка")
        if c.execute("SELECT 1 FROM shared_reminders WHERE list_id=? AND item_id=? AND status IN ('scheduled','queued')", (lid, rid)).fetchone():
            raise ValueError("У пункта есть ожидающие напоминания")
        if _exists(c, "quick_shared_archive") and c.execute("SELECT 1 FROM quick_shared_archive WHERE id=?", (rid,)).fetchone():
            raise ValueError("Пункт уже архивирован")
        deleted_at = None
    else:
        if not _exists(c, "quick_shared_archive"):
            raise ValueError("Пункт в архиве не найден")
        archived = c.execute("SELECT * FROM quick_shared_archive WHERE uid=? AND id=?", (uid, rid)).fetchone()
        if not archived or archived["deleted_at"] <= now - signing._RETENTION:
            raise ValueError("Пункт в архиве не найден или срок истёк")
        lid = archived["list_id"]
        member = _membership(core, c, lid, uid)
        item = json.loads(archived["snapshot"])
        deleted_at = archived["deleted_at"]
        if item["id"] != rid or item["list_id"] != lid or item["done"]:
            raise ValueError("Архив повреждён")
        if c.execute("SELECT 1 FROM shared_items WHERE id=?", (rid,)).fetchone():
            raise ValueError("Исходный номер уже занят")
        if c.execute("SELECT count(*) FROM shared_items WHERE list_id=?", (lid,)).fetchone()[0] >= core.MAX_ITEMS_PER_LIST:
            raise ValueError("Список заполнен")
    group = item.get("group_id")
    if group is not None and not c.execute("SELECT 1 FROM shared_item_groups WHERE id=? AND list_id=?", (group, lid)).fetchone():
        raise ValueError("Исходная группа больше недоступна")
    rev = c.execute("SELECT rev FROM shared_lists WHERE id=?", (lid,)).fetchone()[0]
    return {"item": item, "list_id": lid, "title": member["title"], "rev": rev, "deleted_at": deleted_at}

def preview(core, uid, command, now=None):
    now = int(time.time()) if now is None else now
    action, rid = command["action"], command["id"]
    registry.require_operation(action, _DOMAIN, action)
    with core._lock, closing(core._connect()) as c:
        c.execute("BEGIN")
        snapshot = _snapshot(core, c, uid, rid, action, now)
    item = snapshot["item"]
    body = {"type": _DOMAIN, "action": action, "id": rid, "expected_revision": signing._digest(snapshot),
            "request_id": secrets.token_hex(16), "expires": now + 300}
    body["signature"] = signing._sign(uid, body)
    lines = ["Общий список: " + snapshot["title"],
             "Пункт №" + str(rid) + ": " + item["text"],
             "Количество: " + str(item.get("quantity", "1")) + " " + str(item.get("unit", "шт")),
             "Изменение увидят все участники списка."]
    if action == "delete":
        lines.append("Восстановление удалившим участником в течение 30 дней.")
    else:
        lines.append("Пункт получит новый номер; старые ссылки не переносятся.")
    return {"title": "Подтверждение " + ("удаления" if action == "delete" else "восстановления") + " пункта",
            "section": "mutation", "lines": lines, "count": len(lines), "change": body}

def apply(core, uid, body, now=None):
    now = int(time.time()) if now is None else now
    if type(body) is not dict or set(body) != {"type", "action", "id", "expected_revision", "request_id", "expires", "signature"} or body["type"] != _DOMAIN or body["action"] not in ("delete", "restore"):
        raise ValueError("Некорректный запрос")
    action, rid = body["action"], body["id"]
    registry.require_operation(action, _DOMAIN, action)
    if any(type(body[k]) is not int or not 0 < body[k] < 2**63 for k in ("id", "expires")):
        raise ValueError("Некорректный номер или срок")
    for k, size in (("request_id", 32), ("signature", 64), ("expected_revision", 64)):
        if type(body[k]) is not str or not re.fullmatch("[a-f0-9]{" + str(size) + "}", body[k]):
            raise ValueError("Нужен новый предпросмотр")
    if not hmac.compare_digest(body["signature"], signing._sign(uid, {k:v for k,v in body.items() if k != "signature"})):
        raise ValueError("Недействительный предпросмотр")
    if body["expires"] <= now:
        raise ValueError("Срок предпросмотра истёк")
    with core._lock, closing(core._connect()) as c, c:
        c.execute("BEGIN IMMEDIATE")
        c.execute("CREATE TABLE IF NOT EXISTS quick_shared_archive(id INTEGER PRIMARY KEY, uid INTEGER NOT NULL, list_id INTEGER NOT NULL, deleted_at INTEGER NOT NULL, snapshot TEXT NOT NULL)")
        c.execute("CREATE TABLE IF NOT EXISTS quick_shared_archive_ops(uid INTEGER, request_id TEXT, list_id INTEGER, digest TEXT, result TEXT, PRIMARY KEY(uid,request_id))")
        receipt = c.execute("SELECT * FROM quick_shared_archive_ops WHERE uid=? AND request_id=?", (uid, body["request_id"])).fetchone()
        if receipt:
            _membership(core, c, receipt["list_id"], uid)
            if receipt["digest"] != signing._digest(body):
                raise ValueError("Конфликт запроса")
            return json.loads(receipt["result"])
        snapshot = _snapshot(core, c, uid, rid, action, now)
        if signing._digest(snapshot) != body["expected_revision"]:
            raise ValueError("Пункт или список изменился")
        lid, item = snapshot["list_id"], snapshot["item"]
        if action == "delete":
            c.execute("INSERT INTO quick_shared_archive VALUES(?,?,?,?,?)", (rid, uid, lid, now, json.dumps(item, ensure_ascii=False)))
            c.execute("DELETE FROM shared_items WHERE id=? AND list_id=?", (rid, lid))
            core._event(c, lid, uid, "del", item["text"])
            result = {"ok": True, "deleted": 1, "count": 1, "id": rid, "list_id": lid}
        else:
            rank = c.execute("SELECT COALESCE(MAX(sort_order),0)+1 FROM shared_items WHERE list_id=?", (lid,)).fetchone()[0]
            new_id = c.execute("INSERT INTO shared_items(list_id,text,done,added_by,done_by,done_at,created_at,updated_at,version,group_id,sort_order,quantity,unit) VALUES(?,?,0,?,NULL,NULL,?,?,1,?,?,?,?)",
                               (lid, item["text"], item["added_by"], item["created_at"], core._now(),
                                item.get("group_id"), rank, item["quantity"], item["unit"])).lastrowid
            core._event(c, lid, uid, "add", "Восстановлено: " + item["text"])
            c.execute("DELETE FROM quick_shared_archive WHERE id=? AND uid=?", (rid, uid))
            result = {"ok": True, "restored": 1, "count": 1, "id": new_id, "list_id": lid}
        core._bump(c, lid)
        c.execute("INSERT INTO quick_shared_archive_ops VALUES(?,?,?,?,?)", (uid, body["request_id"], lid, signing._digest(body), json.dumps(result)))
        return result

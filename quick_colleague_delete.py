"""Exact, confirmed single colleague deletion. No LLM or live-data tests."""
import hashlib
import hmac
import json
import re
import secrets
import time
from contextlib import closing

import colleagues
import quick_colleague_changes as edits
import quick_operation_registry as registry

_KEY = secrets.token_bytes(32)
_COMMAND = re.compile(r'удали\s+коллегу\s+' + edits._TARGET, re.I)
_TTL = 300

def parse(text):
    match = _COMMAND.fullmatch(text.strip().rstrip(".!?").strip())
    if not match:
        return None
    registry.require_operation("delete", "colleague", "delete")
    args = match.groupdict()
    return {"id": int(args["id"]) if args["id"] else None,
            "target": args["name"] or args["quoted"]}

def _sign(uid, body):
    raw = json.dumps([uid, body], sort_keys=True, ensure_ascii=False).encode()
    return hmac.new(_KEY, raw, hashlib.sha256).hexdigest()

def preview(path, uid, command):
    with closing(colleagues.connect(path)) as db:
        db.execute("BEGIN")
        row = edits._resolve(db, uid, command)
    body = {"type": "colleague", "action": "delete", "id": row["id"],
            "version": row["version"], "request_id": secrets.token_hex(16),
            "expires": int(time.time()) + _TTL}
    body["signature"] = _sign(uid, body)
    lines = ["Коллега №" + str(row["id"]) + ": " + row["name"],
             "Должность: " + (row["position"] or "Не указана"),
             "Контакт: " + (row["contact"] or "Не указан"),
             "Карточка будет удалена из списка. Копия сохранится в архиве БД.",
             "Восстановление через интерфейс пока недоступно.",
             "Подтверждение действительно 5 минут."]
    return {"title": "Подтверждение удаления коллеги", "section": "mutation",
            "lines": lines, "count": len(lines), "change": body}

def apply(path, uid, body):
    registry.require_operation("delete", "colleague", "delete")
    if type(body) is not dict or set(body) != {
        "type","action","id","version","request_id","expires","signature"
    } or body["type"] != "colleague" or body["action"] != "delete":
        raise ValueError("Некорректное удаление")
    if any(type(body[k]) is not int or not 0 < body[k] < 2**63
           for k in ("id","version","expires")):
        raise ValueError("Некорректные параметры карточки")
    for k, size in (("request_id",32),("signature",64)):
        if type(body[k]) is not str or not re.fullmatch("[a-f0-9]{"+str(size)+"}",body[k]):
            raise ValueError("Нужен новый предпросмотр")
    unsigned = {k:v for k,v in body.items() if k != "signature"}
    if not hmac.compare_digest(body["signature"], _sign(uid,unsigned)):
        raise ValueError("Недействительный предпросмотр")
    if body["expires"] <= int(time.time()):
        raise ValueError("Срок предпросмотра истёк. Разбери команду заново.")
    rid,version,token = body["id"],body["version"],body["request_id"]
    digest = hashlib.sha256(json.dumps([(rid,version)]).encode()).hexdigest()
    with closing(colleagues.connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        previous = db.execute("SELECT digest,result FROM colleague_delete_receipts WHERE uid=? AND request_id=?",(uid,token)).fetchone()
        if previous:
            if previous["digest"] != digest:
                raise edits.ColleagueConflict("Конфликт идентификатора запроса")
            return json.loads(previous["result"])
        row = edits._resolve(db,uid,{"id":rid})
        if row["version"] != version:
            raise edits.ColleagueConflict("Карточка изменилась. Разбери команду заново.")
        db.execute("CREATE TABLE IF NOT EXISTS quick_colleague_deleted (uid INTEGER NOT NULL,id INTEGER NOT NULL,deleted_at INTEGER NOT NULL,snapshot TEXT NOT NULL,PRIMARY KEY(uid,id))")
        db.execute("INSERT INTO quick_colleague_deleted VALUES(?,?,?,?)",
                   (uid,rid,int(time.time()),json.dumps(row,ensure_ascii=False)))
        if db.execute("DELETE FROM colleague_contacts WHERE uid=? AND id=? AND version=?",(uid,rid,version)).rowcount != 1:
            raise edits.ColleagueConflict("Карточка изменилась")
        result = {"ok":True,"deleted":1,"count":1}
        db.execute("INSERT INTO colleague_delete_receipts VALUES(?,?,?,?)",(uid,token,digest,json.dumps(result)))
    return result

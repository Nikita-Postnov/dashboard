"""Exact single-expense deletion and restoration with signed previews.

Restoration allocates a new ID: old edit previews cannot mutate a restored expense.
The original ID is retained only in the archive and confirmation receipt.
"""
import hashlib
import hmac
import json
import re
import secrets
import time
from contextlib import closing

import quick_expense_changes as edits
import quick_operation_registry as registry

_KEY = secrets.token_bytes(32)
_TTL = 300
_RETENTION = 30 * 86400
_COMMAND = re.compile(r"(удали|восстанови)\s+(?:расход|трату)\s+№\s*([1-9][0-9]{0,14})", re.I)
_HEAD = re.compile(r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*(?:восстанови(?:ть|те)?|верни)\b[^\n]{0,100}\b(?:расход\w*|трат\w*)", re.I)

def parse(text):
    clean = text.strip().rstrip(".!?").strip()
    match = _COMMAND.fullmatch(clean)
    if not match:
        if _HEAD.match(clean):
            raise ValueError("Укажи один расход: Восстанови расход №42.")
        return None
    action = "delete" if match[1].casefold() == "удали" else "restore"
    registry.require_operation(action, "expense", action)
    return {"action": action, "id": int(match[2])}

def _sign(uid, body):
    raw = json.dumps([uid, body], sort_keys=True, ensure_ascii=False).encode()
    return hmac.new(_KEY, raw, hashlib.sha256).hexdigest()

def _check_receipt(conn, rid):
    # Also protect a receipt with inconsistent owner metadata.
    if conn.execute("SELECT 1 FROM expense_receipts WHERE expense_id=?", (rid,)).fetchone():
        raise edits.ExpenseConflict("Расход связан с чеком. Используй раздел Расходы.")

def _load(conn, uid, rid):
    row = edits._load(conn, uid, rid)
    _check_receipt(conn, rid)
    return row

def _archive(conn, uid, rid, now):
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='quick_expense_deleted'").fetchone():
        raise edits.ExpenseNotFound("Расход в архиве не найден")
    item = conn.execute("SELECT deleted_at,generation,snapshot FROM quick_expense_deleted WHERE uid=? AND id=? AND deleted_at>?",
                        (uid, rid, now-_RETENTION)).fetchone()
    if not item:
        raise edits.ExpenseNotFound("Расход в архиве не найден или срок восстановления истёк")
    row = json.loads(item[2])
    if set(row) != set(edits._FIELDS) or row["id"] != rid or row["user_id"] != uid:
        raise ValueError("Некорректный архив расхода")
    _check_receipt(conn, rid)
    if conn.execute("SELECT 1 FROM expenses WHERE id=?", (rid,)).fetchone():
        raise edits.ExpenseConflict("Исходный номер расхода уже занят")
    revision = hashlib.sha256(json.dumps(list(item),ensure_ascii=False).encode()).hexdigest()
    return row, revision

def preview(db, uid, command, categories, money):
    action, rid = command["action"], command["id"]
    registry.require_operation(action, "expense", action)
    now = int(time.time())
    with closing(db()) as conn:
        conn.execute("BEGIN")
        if action == "delete":
            row = _load(conn, uid, rid)
            revision = edits.revision(row)
        else:
            row, revision = _archive(conn, uid, rid, now)
    body = {"type":"expense","action":action,"id":rid,"expected_revision":revision,
            "request_id":secrets.token_hex(16),"expires":now+_TTL}
    body["signature"] = _sign(uid, body)
    category = categories.get(row["category"], (row["category"], "", row["category"]))[2]
    lines = ["Расход №"+str(rid)+": "+str(row["note"]),
             "Сумма: "+money(row["amount"]), "Категория: "+category, "Дата: "+row["day"]]
    if action == "delete":
        title = "Подтверждение удаления расхода"
        lines += ["Расход будет исключён из статистики.",
                  "В течение 30 дней: Восстанови расход №"+str(rid)+"."]
    else:
        title = "Подтверждение восстановления расхода"
        lines += ["Расход вернётся в статистику за исходную дату с новым номером.",
                  "Если расход уже внесён вручную, не подтверждай восстановление."]
    lines.append("Подтверждение действительно 5 минут.")
    return {"title":title,"section":"mutation","lines":lines,"count":len(lines),"change":body}

def apply(db, uid, body):
    if type(body) is not dict or set(body)!={"type","action","id","expected_revision","request_id","expires","signature"} or body["type"]!="expense":
        raise ValueError("Некорректный запрос")
    action = body["action"]
    if action not in ("delete","restore"):
        raise ValueError("Недопустимое действие")
    registry.require_operation(action,"expense",action)
    if any(type(body[k]) is not int or not 0<body[k]<2**63 for k in ("id","expires")):
        raise ValueError("Некорректный номер или срок")
    for k,size in (("request_id",32),("signature",64),("expected_revision",64)):
        if type(body[k]) is not str or not re.fullmatch("[a-f0-9]{"+str(size)+"}",body[k]):
            raise ValueError("Нужен новый предпросмотр")
    if not hmac.compare_digest(body["signature"],_sign(uid,{k:v for k,v in body.items() if k!="signature"})):
        raise ValueError("Недействительный предпросмотр")
    rid, token = body["id"],body["request_id"]
    digest = hashlib.sha256(json.dumps(body,sort_keys=True).encode()).hexdigest()
    with closing(db()) as conn,conn:
        conn.execute("BEGIN IMMEDIATE")
        now = int(time.time())
        if body["expires"]<=now:
            raise ValueError("Срок предпросмотра истёк")
        conn.execute("CREATE TABLE IF NOT EXISTS quick_expense_operations (uid INTEGER NOT NULL,request_id TEXT NOT NULL,digest TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(uid,request_id))")
        previous = conn.execute("SELECT digest,result FROM quick_expense_operations WHERE uid=? AND request_id=?",(uid,token)).fetchone()
        if previous:
            if previous[0]!=digest:
                raise edits.ExpenseConflict("Конфликт идентификатора запроса")
            return json.loads(previous[1])
        if action == "delete":
            row = _load(conn,uid,rid)
            if edits.revision(row)!=body["expected_revision"]:
                raise edits.ExpenseConflict("Расход изменился. Разбери команду заново.")
            conn.execute("CREATE TABLE IF NOT EXISTS quick_expense_deleted (uid INTEGER NOT NULL,id INTEGER NOT NULL,deleted_at INTEGER NOT NULL,generation TEXT NOT NULL,snapshot TEXT NOT NULL,PRIMARY KEY(uid,id))")
            conn.execute("DELETE FROM quick_expense_deleted WHERE uid=? AND deleted_at<=?",(uid,now-_RETENTION))
            conn.execute("INSERT INTO quick_expense_deleted VALUES(?,?,?,?,?)",(uid,rid,now,secrets.token_hex(16),json.dumps(row,ensure_ascii=False,allow_nan=False)))
            if conn.execute("DELETE FROM expenses WHERE id=? AND user_id=?",(rid,uid)).rowcount!=1:
                raise edits.ExpenseConflict("Расход изменился")
            result={"ok":True,"count":1,"deleted":1}
        else:
            row,revision = _archive(conn,uid,rid,now)
            if revision!=body["expected_revision"]:
                raise edits.ExpenseConflict("Архив изменился. Разбери команду заново.")
            # Identical real purchases can coexist. Reject an exact match rather than
            # silently duplicate a possibly manually re-entered expense.
            if conn.execute("SELECT 1 FROM expenses WHERE user_id=? AND amount=? AND category=? AND note=? AND day=?",
                            (uid,row["amount"],row["category"],row["note"],row["day"])).fetchone():
                raise edits.ExpenseConflict("Найден совпадающий расход. Проверь список расходов.")
            new_id=conn.execute("INSERT INTO expenses(user_id,amount,category,note,day,created_ts) VALUES(?,?,?,?,?,?)",
                                (uid,row["amount"],row["category"],row["note"],row["day"],row["created_ts"])).lastrowid
            if new_id==rid:
                raise edits.ExpenseConflict("Не удалось выделить новый номер расхода")
            conn.execute("DELETE FROM quick_expense_deleted WHERE uid=? AND id=?",(uid,rid))
            result={"ok":True,"count":1,"restored":1,"id":new_id}
        conn.execute("INSERT INTO quick_expense_operations VALUES(?,?,?,?)",(uid,token,digest,json.dumps(result)))
    return result

"""Signed, owner-scoped reminder archive; never physically delete reminder rows."""
import re
import time
import secrets
import hmac
import json
import sqlite3
from contextlib import closing
from datetime import datetime
import quick_note_delete as signing
import quick_operation_registry as registry
import quick_reminder_changes as changes

def parse(text):
    clean=text.strip().rstrip(".!?").strip()
    m=re.fullmatch(r"(удали|восстанови)\s+напоминание\s+№\s*([1-9][0-9]{0,14})",clean,re.I)
    if not m:
        if re.match(r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*(?:восстанови\w*|верни)\b.*\bнапоминан",clean,re.I):
            raise ValueError("Укажи одно напоминание по номеру")
        return None
    action="delete" if m[1].casefold()=="удали" else "restore"
    registry.require_operation(action,"reminder",action)
    return {"action":action,"id":int(m[2])}

def _exists(c,table):
    return c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",(table,)).fetchone() is not None

def _row(c,uid,rid):
    row=c.execute("SELECT * FROM reminders WHERE user_id=? AND id=?",(uid,rid)).fetchone()
    if row is None:
        raise ValueError("Напоминание не найдено")
    return dict(row)

def _guard(c,row,now):
    if row["next_run_utc_ts"]<=now:
        raise ValueError("Время срабатывания прошло. Используй раздел Напоминания.")
    if row.get("precompleted_due_ts") is not None or row.get("escalate_count",0):
        raise ValueError("Напоминание уже обрабатывается или предварительно выполнено")
    if _exists(c,"todo_auto_reminders") and c.execute("SELECT 1 FROM todo_auto_reminders WHERE reminder_id=?",(row["id"],)).fetchone():
        raise ValueError("Напоминание связано с задачей")
    if _exists(c,"meter_prefs") and c.execute("SELECT 1 FROM meter_prefs WHERE reminder_id=?",(row["id"],)).fetchone():
        raise ValueError("Напоминание связано со счётчиками")
    if c.execute("SELECT 1 FROM reminder_delivery_attempts WHERE reminder_id=? AND scheduled_ts=?",(row["id"],row["next_run_utc_ts"])).fetchone():
        raise ValueError("Отправка уже началась или завершилась")
    if row.get("pause_until_utc_ts") is not None and row["pause_until_utc_ts"]<=now:
        raise ValueError("Срок паузы истёк")

def _snapshot(c,uid,rid,action,now):
    row=_row(c,uid,rid)
    _guard(c,row,now)
    archived=None
    if _exists(c,"quick_reminder_archive"):
        archived=c.execute("SELECT deleted_at,snapshot,disabled_revision FROM quick_reminder_archive WHERE uid=? AND id=?",(uid,rid)).fetchone()
    if action=="delete":
        if row["enabled"] not in (1,2) or archived:
            raise ValueError("Напоминание не доступно для удаления")
        return row,None
    if row["enabled"]!=0 or not archived or archived[0]<=now-signing._RETENTION:
        raise ValueError("Архив недоступен или срок восстановления истёк")
    original=json.loads(archived[1])
    if signing._digest(row)!=archived[2] or original["enabled"] not in (1,2):
        raise ValueError("Напоминание изменилось после удаления")
    _guard(c,original,now)
    return row,original

def preview(database,uid,command,now=None):
    now=int(time.time()) if now is None else now
    action,rid=command["action"],command["id"]
    registry.require_operation(action,"reminder",action)
    with closing(sqlite3.connect(database,timeout=15)) as c:
        c.row_factory=sqlite3.Row
        c.execute("BEGIN")
        row,original=_snapshot(c,uid,rid,action,now)
    body={"type":"reminder","action":action,"id":rid,"expected_revision":signing._digest([row,original]),
          "request_id":secrets.token_hex(16),"expires":now+300}
    body["signature"]=signing._sign(uid,body)
    lines=["Напоминание №"+str(rid)+": "+str(row.get("text") or "(без текста)")[:500],
           "Следующее срабатывание: "+datetime.fromtimestamp(row["next_run_utc_ts"],changes.MSK).strftime("%d.%m.%Y %H:%M МСК"),
           "Расписание и вложения сохраняются."]
    if action=="delete":
        lines.append("Восстановление до 30 дней, но только до наступления срока.")
    else:
        lines.append("Будет восстановлено исходное активное или приостановленное состояние.")
    return {"title":"Подтверждение "+("удаления" if action=="delete" else "восстановления")+" напоминания","section":"mutation","lines":lines,"count":len(lines),"change":body}

def apply(database,uid,body,audit,now=None):
    now=int(time.time()) if now is None else now
    if type(body) is not dict or set(body)!={"type","action","id","expected_revision","request_id","expires","signature"} or body["type"]!="reminder" or body["action"] not in ("delete","restore"):
        raise ValueError("Некорректный запрос")
    action,rid=body["action"],body["id"]
    registry.require_operation(action,"reminder",action)
    if any(type(body[k]) is not int or not 0<body[k]<2**63 for k in ("id","expires")):
        raise ValueError("Некорректный номер или срок")
    for k,size in (("request_id",32),("signature",64),("expected_revision",64)):
        if type(body[k]) is not str or not re.fullmatch("[a-f0-9]{"+str(size)+"}",body[k]):
            raise ValueError("Нужен новый предпросмотр")
    if not hmac.compare_digest(body["signature"],signing._sign(uid,{k:v for k,v in body.items() if k!="signature"})):
        raise ValueError("Недействительный предпросмотр")
    if body["expires"]<=now:
        raise ValueError("Срок предпросмотра истёк")
    with closing(sqlite3.connect(database,timeout=15)) as c,c:
        c.row_factory=sqlite3.Row
        c.execute("BEGIN IMMEDIATE")
        c.execute("CREATE TABLE IF NOT EXISTS quick_reminder_archive(uid INTEGER,id INTEGER,deleted_at INTEGER,snapshot TEXT,disabled_revision TEXT,PRIMARY KEY(uid,id))")
        c.execute("CREATE TABLE IF NOT EXISTS quick_reminder_archive_ops(uid INTEGER,request_id TEXT,digest TEXT,result TEXT,PRIMARY KEY(uid,request_id))")
        receipt=c.execute("SELECT digest,result FROM quick_reminder_archive_ops WHERE uid=? AND request_id=?",(uid,body["request_id"])).fetchone()
        if receipt:
            if receipt[0]!=signing._digest(body):
                raise ValueError("Конфликт запроса")
            return json.loads(receipt[1])
        row,original=_snapshot(c,uid,rid,action,now)
        if signing._digest([row,original])!=body["expected_revision"]:
            raise ValueError("Напоминание изменилось")
        enabled=0 if action=="delete" else original["enabled"]
        tagged=audit.tag(c,rid,action,"dashboard",uid)
        c.execute("UPDATE reminders SET enabled=? WHERE id=? AND user_id=?",(enabled,rid,uid))
        audit.clear(c,rid,tagged)
        if action=="delete":
            c.execute("INSERT INTO quick_reminder_archive VALUES(?,?,?,?,?)",(uid,rid,now,json.dumps(row,ensure_ascii=False),signing._digest(_row(c,uid,rid))))
        else:
            c.execute("DELETE FROM quick_reminder_archive WHERE uid=? AND id=?",(uid,rid))
        result={"ok":True,"id":rid,"action":action,"enabled":enabled,"count":1}
        c.execute("INSERT INTO quick_reminder_archive_ops VALUES(?,?,?,?)",(uid,body["request_id"],signing._digest(body),json.dumps(result)))
        return result

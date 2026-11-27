"""Conservative task archive: linked/deadline tasks are blocked, never orphaned."""
import json
import re
import secrets
import time
import uuid
import sqlite3
import os
import shutil
from pathlib import Path
from contextlib import closing

import quick_notes
import quick_note_delete as archive
import record_attachments
import quick_operation_registry as registry

_COMMAND=re.compile(r"(удали|восстанови)\s+задачу\s+№\s*([1-9][0-9]{0,14})",re.I)
_HEAD=re.compile(r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*(?:восстанови(?:ть|те)?|верни)\b[^\n]{0,100}\bзадач\w*",re.I)

def parse(text):
    clean=text.strip().rstrip(".!?").strip()
    m=_COMMAND.fullmatch(clean)
    if not m:
        if _HEAD.match(clean):
            raise ValueError("Укажи одну задачу: Восстанови задачу №42.")
        return None
    action="delete" if m[1].casefold()=="удали" else "restore"
    registry.require_operation(action,"todo",action)
    return {"id":int(m[2]),"action":action}

def _root(service):
    return Path(service.path("todo")).parent/".quick-task-archive"

def _slot(service,uid,rid):
    return _root(service)/str(uid)/str(rid)

def _guard(service,uid,item):
    # No cross-store mutation in this phase. Even a completed task with a
    # deadline can have a pending or manually disabled generated reminder.
    if item.get("deadline_at") is not None:
        raise ValueError("Задача имеет срок. Удаление через ассистента пока недоступно.")
    key=item.get("record_uid")
    db=Path(service.env["DB_PATH"])
    with closing(sqlite3.connect(db.as_uri()+"?mode=ro",uri=True)) as c:
        if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='todo_auto_reminders'").fetchone():
            if key and c.execute("SELECT 1 FROM todo_auto_reminders WHERE user_id=? AND record_uid=?",(uid,key)).fetchone():
                raise ValueError("Задача связана с автоматическим напоминанием.")
    links=Path(service.env["_NOTES_PATH"]).parent/"miniapp_records.db"
    if links.exists():
        with closing(sqlite3.connect(links.as_uri()+"?mode=ro",uri=True)) as c:
            if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='links'").fetchone():
                prefix="todo:"+str(item["id"])+":%"
                if c.execute("SELECT 1 FROM links WHERE uid=? AND (a LIKE ? OR b LIKE ?)",(uid,prefix,prefix)).fetchone():
                    raise ValueError("У задачи есть связанные записи. Используй раздел Задачи.")

def _active(rows,rid):
    found=[(n,t) for n,t in rows if type(t.get("id")) is int and t["id"]==rid]
    if len(found)!=1:
        raise ValueError("Задача не найдена или номер неоднозначен")
    return found[0]

def _global_count(data,rid):
    import record_history
    return sum(i==rid for _,i,_,_ in record_history.entries(data,"todo"))

def _archived(service,uid,rid,data):
    slot=_slot(service,uid,rid)
    if not (slot/"archive.json").is_file():
        raise ValueError("Задача в архиве не найдена")
    saved=archive._read_json(slot/"archive.json")
    if saved["uid"]!=uid or saved["item"]["id"]!=rid or saved["deleted_at"]<=int(time.time())-archive._RETENTION:
        raise ValueError("Архив недоступен или срок восстановления истёк")
    if _global_count(data,rid):
        raise ValueError("Номер задачи уже занят. Архив сохранён.")
    _guard(service,uid,saved["item"])
    if archive._manifest(slot/"files",archive._names(saved["item"]))!=saved["files"]:
        raise ValueError("Архив вложений повреждён")
    return saved

def preview(service,attach_dir,uid,command):
    action,rid=command["action"],command["id"]
    registry.require_operation(action,"todo",action)
    with quick_notes._locked(service.path("todo")):
        _,_,data,_,rows=service.read(uid,"todo")
        if action=="delete":
            name,item=_active(rows,rid)
            _guard(service,uid,item)
            if _global_count(data,rid)!=1:
                raise ValueError("Номер задачи неоднозначен во всём хранилище")
            files=archive._manifest(Path(attach_dir)/("todo_"+str(rid)),archive._names(item))
            revision=archive._digest([name,item,files])
        else:
            saved=_archived(service,uid,rid,data)
            name,item=saved["list"],saved["item"]
            revision=archive._digest(saved)
    body={"type":"todo","action":action,"id":rid,"expected_revision":revision,
          "request_id":secrets.token_hex(16),"expires":int(time.time())+archive._TTL}
    body["signature"]=archive._sign(uid,body)
    lines=["Задача №"+str(rid)+": "+str(item.get("text") or "(без текста)")[:500],
           "Список: "+name,"Вложений: "+str(len(archive._names(item))),
           "Подзадач: "+str(len(item.get("subtasks") or []))]
    if action=="delete":
        lines+=["Задача сохранится в архиве. В течение 30 дней: Восстанови задачу №"+str(rid)+"."]
    else:
        lines+=["Задача вернётся в исходный список с прежним номером."]
    lines+=["Подтверждение действительно 5 минут."]
    return {"title":"Подтверждение "+("удаления" if action=="delete" else "восстановления")+" задачи",
            "section":"mutation","lines":lines,"count":len(lines),"change":body}

def apply(service,attach_dir,uid,body):
    import hmac
    if type(body) is not dict or set(body)!={"type","action","id","expected_revision","request_id","expires","signature"} or body["type"]!="todo" or body["action"] not in ("delete","restore"):
        raise ValueError("Некорректный запрос")
    action,rid=body["action"],body["id"]
    registry.require_operation(action,"todo",action)
    if any(type(body[k]) is not int or not 0<body[k]<2**63 for k in ("id","expires")):
        raise ValueError("Некорректный номер или срок")
    for k,size in (("request_id",32),("signature",64),("expected_revision",64)):
        if type(body[k]) is not str or not re.fullmatch("[a-f0-9]{"+str(size)+"}",body[k]):
            raise ValueError("Нужен новый предпросмотр")
    if not hmac.compare_digest(body["signature"],archive._sign(uid,{k:v for k,v in body.items() if k!="signature"})):
        raise ValueError("Недействительный предпросмотр")
    with quick_notes._locked(service.path("todo")):
        if body["expires"]<=int(time.time()):
            raise ValueError("Срок предпросмотра истёк")
        path,raw,data,container,rows=service.read(uid,"todo")
        slot=_slot(service,uid,rid)
        receipt=_root(service)/str(uid)/"receipts"/(body["request_id"]+".json")
        if receipt.is_file():
            saved=archive._read_json(receipt)
            if saved["digest"]!=archive._digest(body):
                raise ValueError("Конфликт запроса")
            return saved["result"]
        directory=Path(attach_dir)/("todo_"+str(rid))
        if action=="delete":
            name,item=_active(rows,rid)
            _guard(service,uid,item)
            if _global_count(data,rid)!=1:
                raise ValueError("Номер задачи неоднозначен")
            files=archive._manifest(directory,archive._names(item))
            if archive._digest([name,item,files])!=body["expected_revision"]:
                raise ValueError("Задача изменилась")
            if slot.exists():
                raise ValueError("Архив уже существует. Нужна проверка.")
            archive._mkdir(slot.parent)
            temp=slot.parent/(".pending-"+uuid.uuid4().hex)
            try:
                archive._mkdir(temp)
                archive._copy_files(directory,temp/"files",files)
                archive._write_json(temp/"archive.json",{"uid":uid,"deleted_at":int(time.time()),"list":name,"item":item,"files":files})
                os.rename(temp,slot)
                archive._sync(slot.parent)
            finally:
                if temp.exists():
                    shutil.rmtree(temp)
            container[name].remove(item)
            service.save(path,raw,data)
            result={"ok":True,"count":1,"deleted":1}
        else:
            saved=_archived(service,uid,rid,data)
            if archive._digest(saved)!=body["expected_revision"]:
                raise ValueError("Архив изменился")
            name,item,files=saved["list"],saved["item"],saved["files"]
            if name in container and not isinstance(container[name],list):
                raise ValueError("Исходный список повреждён")
            if files:
                archive._mkdir(directory)
            for name_file,digest in files.items():
                dest=directory/name_file
                if dest.exists():
                    if archive._hash_file(dest)!=digest:
                        raise ValueError("Конфликт файла вложения")
                else:
                    archive._copy_files(slot/"files",directory,{name_file:digest})
            item["record_uid"]=item.get("record_uid") or uuid.uuid4().hex
            item["_quick_restored_generation"]=uuid.uuid4().hex
            container.setdefault(name,[]).append(item)
            record_attachments._write(path,raw,data,restored=(item["record_uid"],))
            result={"ok":True,"count":1,"restored":1,"id":rid}
        archive._mkdir(receipt.parent)
        archive._write_json(receipt,{"digest":archive._digest(body),"result":result})
        if action=="restore":
            shutil.rmtree(slot)
            archive._sync(slot.parent)
        return result

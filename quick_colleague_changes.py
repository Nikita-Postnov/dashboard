"""Local, single-card colleague edits with optimistic version checks."""
import re
from contextlib import closing
import colleagues
import quick_operation_registry as registry

ACTIONS = frozenset({"name","position","contact","notes","pinned"})
_TARGET = r'(?:№\s*(?P<id>[1-9][0-9]{0,14})|«(?P<name>[^«»\r\n]{1,150})»|"(?P<quoted>[^"\r\n]{1,150})")'
_VALUE = r'(?:«(?P<value>[^«»]{1,2000})»|"(?P<quoted_value>[^"]{1,2000})")'
_EDIT = re.compile(r"(?:измени|замени|исправь)\s+(?P<field>имя|фио|должность|контакт|заметки|примечание)\s+коллеги\s+"+_TARGET+r"\s+на\s+"+_VALUE,re.I)
_PIN = re.compile(r"(?P<verb>закрепи|открепи)\s+коллегу\s+"+_TARGET,re.I)
_HEAD = re.compile(r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*(?:измени|изменить|замени|исправь|отредактируй|переименуй|закрепи|открепи|сними|убери)\b[^«»\"\n]{0,100}\bколлег\w*",re.I)
_FIELDS = {"имя":"name","фио":"name","должность":"position","контакт":"contact","заметки":"notes","примечание":"notes"}
_LABELS = {"name":"Имя","position":"Должность","contact":"Контакт","notes":"Заметки","pinned":"Закрепление"}

class ColleagueNotFound(ValueError):
    pass

class ColleagueConflict(ValueError):
    pass

def normalize(action,value):
    registry.require_operation("update","colleague",action)
    if action=="pinned":
        if type(value) is not bool:
            raise ValueError("Нужен явный статус закрепления")
        return value
    if (type(value) is not str or not value.strip() or len(value)>colleagues.FIELDS[action]
        or any(ord(c)<32 and not (action=="notes" and c in "\n\r\t") for c in value)):
        raise ValueError("Укажи непустое значение допустимой длины")
    return value.strip()

def parse(text):
    if not isinstance(text,str):
        return None
    clean=text.strip().rstrip(".!?").strip()
    match=_EDIT.fullmatch(clean)
    if match:
        args=match.groupdict()
        action=_FIELDS[args["field"].casefold()]
        value=args["value"] or args["quoted_value"]
    else:
        match=_PIN.fullmatch(clean)
        if not match:
            if _HEAD.match(clean):
                raise ValueError("Укажи одного коллегу по номеру или точному имени и одно действие")
            return None
        args=match.groupdict()
        action="pinned"
        value=args["verb"].casefold()=="закрепи"
    return {"id":int(args["id"]) if args.get("id") else None,
            "target":args.get("name") or args.get("quoted"),
            "action":action,"value":normalize(action,value)}

def _resolve(db,uid,command):
    if command["id"] is not None:
        rows=db.execute("SELECT * FROM colleague_contacts WHERE uid=? AND id=?",(uid,command["id"])).fetchall()
    else:
        key=colleagues.identity_key(command["target"])
        rows=[row for row in db.execute("SELECT * FROM colleague_contacts WHERE uid=?",(uid,))
              if colleagues.identity_key(row["name"])==key]
    if not rows:
        raise ColleagueNotFound("Коллега не найден или недоступен")
    if len(rows)!=1:
        raise ColleagueConflict("Совпадают имена нескольких коллег. Укажи номер карточки.")
    return dict(rows[0])

def _duplicates(db,uid,row,action,value):
    if action not in ("name","contact") or row[action]==value:
        return
    others=[dict(r) for r in db.execute("SELECT id,name,contact FROM colleague_contacts WHERE uid=? AND id<>?",(uid,row["id"]))]
    key=colleagues.identity_key if action=="name" else colleagues.contact_key
    # Only the changed identity field is checked; existing unrelated duplicates are preserved.
    if any(key(r[action])==key(value) for r in others):
        raise ColleagueConflict("Новое имя или контакт совпадает с другой карточкой. Открой раздел Коллеги для проверки.")

def preview(path,uid,command):
    action,value=command["action"],normalize(command["action"],command["value"])
    with closing(colleagues.connect(path)) as db:
        db.execute("BEGIN")
        row=_resolve(db,uid,command)
        _duplicates(db,uid,row,action,value)
    def label(v):
        return ("Да" if v else "Нет") if action=="pinned" else (v or "Не указано")
    lines=["Коллега №"+str(row["id"])+": "+row["name"],"Поле: "+_LABELS[action],
           "Было: "+label(row[action]),"Станет: "+label(value)]
    answer={"title":"Предпросмотр изменения коллеги","section":"mutation","lines":lines,"count":len(lines)}
    if row[action]==value:
        lines.append("Изменение не требуется.")
        answer["count"]=len(lines)
    else:
        answer["change"]={"type":"colleague","id":row["id"],"action":action,"value":value,"version":row["version"]}
    return answer

def apply(path,uid,body):
    if type(body) is not dict or set(body)!={"type","id","action","value","version"} or body["type"]!="colleague":
        raise ValueError("Некорректное изменение карточки")
    rid,version,action=body["id"],body["version"],body["action"]
    if type(rid) is not int or not 0<rid<2**63 or type(version) is not int or not 0<version<2**63:
        raise ValueError("Нужны номер и версия карточки")
    value=normalize(action,body["value"])
    with closing(colleagues.connect(path)) as db,db:
        db.execute("BEGIN IMMEDIATE")
        row=_resolve(db,uid,{"id":rid})
        if row["version"]!=version:
            raise ColleagueConflict("Карточка изменилась после предпросмотра. Разбери команду заново.")
        _duplicates(db,uid,row,action,value)
        if row[action]==value:
            return {"ok":True,"count":0}
        stored=int(value) if action=="pinned" else value
        db.execute("UPDATE colleague_contacts SET "+action+"=?,version=version+1 WHERE id=? AND uid=? AND version=?",
                   (stored,rid,uid,version))
    return {"ok":True,"count":1}

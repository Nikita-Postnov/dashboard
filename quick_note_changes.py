"""Exact, owner-scoped note edits. No model calls and no writes during preview."""
import re
import record_history as history
import quick_operation_registry as registry

ACTIONS = registry.NOTE_EXACT_ACTIONS
_TARGET = r'(?:№\s*(?P<id>[1-9][0-9]{0,14})|«(?P<title>[^«»\r\n]{1,500})»|"(?P<quoted>[^"\r\n]{1,500})")'
_TEXT = r'(?:«(?P<text>[^«»]{1,3000})»|"(?P<quoted_text>[^"]{1,3000})")'
_TAG = r'(?:«(?P<tag>[^«»\r\n]{1,100})»|"(?P<quoted_tag>[^"\r\n]{1,100})")'
_PATTERNS = (
    ("note_text", r"(?:измени\s+текст\s+заметки|замени\s+текст\s+заметки)\s+" + _TARGET + r"\s+на\s+" + _TEXT),
    ("note_tags_add", r"добавь\s+тег\s+" + _TAG + r"\s+к\s+заметке\s+" + _TARGET),
    ("note_tags_remove", r"убери\s+тег\s+" + _TAG + r"\s+у\s+заметки\s+" + _TARGET),
    ("note_pinned", r"(?P<pin>закрепи|открепи)\s+заметку\s+" + _TARGET),
)
_HEAD = re.compile(
    r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*"
    r"(?:(?:измени|замени|закрепи|открепи|переименуй|отредактируй)\b[\s\S]*?\bзамет\w*"
    r"|(?:добавь|убери|сними)\s+тег\b[\s\S]*?\bзамет\w*)", re.I)

def _text(value):
    if type(value) is not str or not value.strip() or len(value) > 3000 or any(ord(c)<32 and c not in "\n\r\t" for c in value):
        raise ValueError("Новый текст должен содержать от 1 до 3000 символов")
    return value.strip()

def _tag(value):
    if type(value) is not str or not value.strip() or len(value)>100 or any(ord(c)<32 for c in value):
        raise ValueError("Тег должен содержать от 1 до 100 символов")
    return value.strip().lstrip("#").strip() or _bad_tag()

def _bad_tag():
    raise ValueError("Нужен непустой тег")

def normalize(action, value):
    if not isinstance(action,str) or action not in ACTIONS:
        raise ValueError("Недопустимое действие с заметкой")
    registry.require_operation("update","note",action)
    if action=="note_text":
        return _text(value)
    if action in ("note_tags_add","note_tags_remove"):
        return _tag(value)
    if type(value) is not bool:
        raise ValueError("Нужен явный статус закрепления")
    return value

def parse(text):
    if not isinstance(text,str):
        return None
    clean=text.strip().rstrip(".!?").strip()
    for action,pattern in _PATTERNS:
        m=re.fullmatch(pattern,clean,re.I)
        if not m:
            continue
        args=m.groupdict()
        if action=="note_text":
            value=args.get("text") or args.get("quoted_text")
        elif action=="note_pinned":
            value=args["pin"].casefold()=="закрепи"
        else:
            value=args.get("tag") or args.get("quoted_tag")
        return {"action":action,"value":normalize(action,value),
                "id":int(args["id"]) if args.get("id") else None,
                "target":args.get("title") or args.get("quoted")}
    if _HEAD.match(clean):
        raise ValueError("Укажи одну заметку по номеру или точному тексту в кавычках и одно действие")
    return None

def updated(item, action, value):
    value=normalize(action,value)
    if action=="note_text":
        old=item.get("text") or ""
        if not isinstance(old,str) or len(old)>3000:
            raise ValueError("Длинную заметку отредактируй в разделе Заметки")
        return {} if old==value else {"text":value}
    if action=="note_pinned":
        return {} if bool(item.get("pinned"))==value else {"pinned":value}
    old=item.get("tags") or []
    if type(old) is not list or any(type(t) is not str or not t.strip() or len(t)>100 for t in old):
        raise ValueError("Существующие теги требуют ручной проверки")
    def fold(t):
        return t.strip().lstrip("#").strip().casefold()
    if action=="note_tags_add":
        if any(fold(t)==fold(value) for t in old):
            return {}
        if len(old)>=30:
            raise ValueError("В заметке уже 30 тегов")
        return {"tags":old+[value]}
    new=[t for t in old if fold(t)!=fold(value)]
    return {} if new==old else {"tags":new}

def preview(command, rows):
    candidates=[item for _,item in rows if type(item.get("id")) is int and item["id"]>0]
    if command["id"] is not None:
        found=[item for item in candidates if item["id"]==command["id"]]
    else:
        found=[item for item in candidates if item.get("collection")!="memes"
               and str(item.get("text") or "").strip().casefold()==command["target"].strip().casefold()]
    if len(found)!=1 or found[0].get("collection")=="memes":
        raise ValueError("Заметка не найдена или совпадений несколько. Укажи точный номер.")
    item=found[0]
    if sum(n["id"]==item["id"] for n in candidates)!=1:
        raise ValueError("Номер заметки неоднозначен")
    action,value=command["action"],command["value"]
    update=updated(item,action,value)
    old=str(item.get("text") or "")
    label=old[:180]+("…" if len(old)>180 else "")
    lines=["Заметка №"+str(item["id"])+": "+(label or "(без текста)")]
    if action=="note_text":
        lines.extend(["Было: "+old,"Станет: "+value])
    elif action=="note_pinned":
        lines.extend(["Было: "+("Закреплена" if item.get("pinned") else "Не закреплена"),
                      "Станет: "+("Закреплена" if value else "Не закреплена")])
    else:
        tags=item.get("tags") or []
        lines.extend(["Было: "+(", ".join(tags) or "Без тегов"),
                      "Станет: "+(", ".join(update.get("tags",tags)) or "Без тегов")])
    if not update:
        lines.append("Изменение не требуется: это состояние уже установлено.")
    answer={"title":"Предпросмотр изменения заметки","lines":lines,"count":len(lines),"section":"mutation"}
    if update:
        answer["change"]={"type":"note","action":action,"value":value,"ids":[item["id"]],
                          "expected":[{"id":item["id"],"revision":history.revision(item,"note")}]}
    return answer

def validate_change(body):
    if type(body) is not dict or set(body)!={"type","action","value","ids","expected"} or body["type"]!="note":
        raise ValueError("Некорректное изменение заметки")
    ids,expected=body["ids"],body["expected"]
    if type(ids) is not list or len(ids)!=1 or type(ids[0]) is not int or not 0<ids[0]<2**63:
        raise ValueError("Укажи одну заметку")
    if type(expected) is not list or len(expected)!=1 or type(expected[0]) is not dict or set(expected[0])!={"id","revision"}:
        raise ValueError("Нужна версия заметки")
    e=expected[0]
    if type(e["id"]) is not int or e["id"]!=ids[0] or type(e["revision"]) is not str or not re.fullmatch("[a-f0-9]{64}",e["revision"]):
        raise ValueError("Версия заметки не соответствует выбранной записи")
    return ids[0],body["action"],normalize(body["action"],body["value"]),e["revision"]

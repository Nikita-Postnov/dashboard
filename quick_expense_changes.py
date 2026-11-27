"""Exact single expense edits with owner, revision and receipt protection."""
import hashlib
import json
import re
from contextlib import closing
from datetime import date, timedelta
from decimal import Decimal
import quick_operation_registry as registry

ACTIONS = frozenset({"amount","category","day","note"})
_FIELDS = ("id","user_id","amount","category","note","day","created_ts")
_HEAD = re.compile(r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*(?:измени|изменить|замени|исправь|перенеси|отредактируй)\b[^«»\"\n]{0,100}\b(?:расход\w*|трат\w*)\b",re.I)
_PATTERN = re.compile(r"(?:измени|замени|исправь)\s+(?P<field>сумму|категорию|дату|описание)\s+(?:расхода|траты)\s+№\s*(?P<id>[1-9][0-9]{0,14})\s+на\s+(?P<value>[\s\S]+)",re.I)
_AMOUNT = re.compile(r"([0-9]{1,3}(?:[ \u00a0\u202f][0-9]{3})+|[0-9]+)([.,][0-9]{1,2})?(?:\s*(?:₽|руб(?:лей|ля|ль)?\.?|р\.?))?",re.I)
_FIELD_MAP={"сумму":"amount","категорию":"category","дату":"day","описание":"note"}
_MONTHS=("января","февраля","марта","апреля","мая","июня","июля","августа","сентября","октября","ноября","декабря")

class ExpenseNotFound(ValueError):
    pass

class ExpenseConflict(ValueError):
    pass

def parse(text):
    if not isinstance(text,str):
        return None
    clean=text.strip()
    m=_PATTERN.fullmatch(clean)
    if m:
        action=_FIELD_MAP[m["field"].casefold()]
        value=m["value"].strip()
        if action in ("category","note"):
            quote=re.fullmatch(r'«([^«»\r\n]{1,200})»|"([^"\r\n]{1,200})"',value)
            if not quote:
                raise ValueError("Укажи новое значение в кавычках")
            value=quote[1] or quote[2]
        elif action=="amount":
            match=_AMOUNT.fullmatch(value)
            if not match:
                raise ValueError("Укажи одну сумму в рублях, до двух знаков после запятой")
            value=re.sub(r"\s","",match[1])+(match[2] or "").replace(",",".")
        registry.require_operation("update","expense",action)
        return {"id":int(m["id"]),"action":action,"value":value}
    if _HEAD.match(clean):
        raise ValueError("Укажи номер одного расхода и одно изменяемое поле")
    return None

def _day(value,today,command):
    if type(value) is not str:
        raise ValueError("Укажи дату")
    try:
        low=value.casefold().strip() if command else value
        if command and low in ("сегодня","вчера","позавчера"):
            result=today-timedelta(days={"сегодня":0,"вчера":1,"позавчера":2}[low])
        elif command and re.fullmatch(r"[0-9]{2}\.[0-9]{2}\.[0-9]{4}",low):
            d,m,y=map(int,low.split("."))
            result=date(y,m,d)
        elif re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}",low):
            result=date.fromisoformat(low)
        else:
            named=re.fullmatch(r"([0-9]{1,2}) ("+"|".join(_MONTHS)+r") ([0-9]{4})(?: года)?",low) if command else None
            if not named:
                raise ValueError()
            result=date(int(named[3]),_MONTHS.index(named[2])+1,int(named[1]))
    except (ValueError,OverflowError):
        raise ValueError("Укажи корректную дату: вчера, сегодня или ДД.ММ.ГГГГ") from None
    if result>today or result.year<2000:
        raise ValueError("Дата должна быть не раньше 2000 года и не позже сегодняшнего дня")
    return result.isoformat()

def normalize(action,value,today,categories,*,command=False):
    registry.require_operation("update","expense",action)
    if action=="amount":
        if type(value) is not str or not re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,2})?",value):
            raise ValueError("Нужна положительная сумма в рублях")
        amount=Decimal(value)
        if not 0<amount<10_000_000:
            raise ValueError("Сумма должна быть больше нуля и меньше 10 миллионов рублей")
        return format(amount.quantize(Decimal(".01")),"f")
    if action=="category":
        if type(value) is str:
            if command:
                found=[key for key,cat in categories.items() if value.strip().casefold() in (key.casefold(),cat[2].casefold())]
                if len(found)==1:
                    return found[0]
            elif value in categories:
                return value
        raise ValueError("Укажи существующую категорию: "+", ".join(c[2] for c in categories.values()))
    if action=="day":
        return _day(value,today,command)
    if type(value) is not str or not value.strip() or len(value)>200 or any(ord(c)<32 for c in value):
        raise ValueError("Описание: от 1 до 200 символов")
    return " ".join(value.split())

def _load(conn,uid,eid):
    raw=conn.execute("SELECT "+",".join(_FIELDS)+" FROM expenses WHERE id=? AND user_id=?",(eid,uid)).fetchone()
    if raw is None:
        raise ExpenseNotFound("Расход не найден или недоступен")
    if conn.execute("SELECT 1 FROM expense_receipts WHERE expense_id=? AND user_id=?",(eid,uid)).fetchone():
        raise ExpenseConflict("Расход связан с чеком. Открой чек для редактирования.")
    return dict(zip(_FIELDS,raw))

def revision(row):
    return hashlib.sha256(json.dumps(row,sort_keys=True,ensure_ascii=False,separators=(",",":"),allow_nan=False).encode()).hexdigest()

def _same(row,action,value):
    return Decimal(str(row["amount"]))==Decimal(value) if action=="amount" else row[action]==value

def preview(db,uid,command,today,categories,money):
    action=command["action"]
    value=normalize(action,command["value"],today,categories,command=True)
    with closing(db()) as conn:
        conn.execute("BEGIN")
        row=_load(conn,uid,command["id"])
    def label(v):
        if action=="amount":
            return money(v)
        if action=="category":
            return categories.get(v,(v,"",v))[2]
        return str(v)
    lines=["Расход №"+str(row["id"])+": "+str(row["note"]), "Дата: "+row["day"],
           "Было: "+label(row[action]),"Станет: "+label(value)]
    answer={"title":"Предпросмотр изменения расхода","lines":lines,"count":len(lines),"section":"mutation"}
    if _same(row,action,value):
        lines.append("Изменение не требуется.")
        answer["count"]=len(lines)
    else:
        answer["change"]={"type":"expense","id":row["id"],"action":action,"value":value,"expected_revision":revision(row)}
    return answer

def apply(db,uid,body,today,categories):
    if type(body) is not dict or set(body)!={"type","id","action","value","expected_revision"} or body["type"]!="expense":
        raise ValueError("Некорректное изменение расхода")
    eid,action,expected=body["id"],body["action"],body["expected_revision"]
    if type(eid) is not int or not 0<eid<2**63 or type(expected) is not str or not re.fullmatch("[a-f0-9]{64}",expected):
        raise ValueError("Нужен номер и версия расхода")
    value=normalize(action,body["value"],today,categories)
    with closing(db()) as conn,conn:
        conn.execute("BEGIN IMMEDIATE")
        row=_load(conn,uid,eid)
        if revision(row)!=expected:
            raise ExpenseConflict("Расход изменился после предпросмотра. Разбери команду заново.")
        if _same(row,action,value):
            return {"ok":True,"count":0}
        stored=float(value) if action=="amount" else value
        conn.execute("UPDATE expenses SET "+action+"=? WHERE id=? AND user_id=?",(stored,eid,uid))
    return {"ok":True,"count":1}

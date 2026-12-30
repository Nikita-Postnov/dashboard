"""Birthday age is evaluated on the next celebration date, not the current age."""
from datetime import date
import asyncio
from types import SimpleNamespace
import pytest
import dashboard as D

@pytest.mark.parametrize("day,month,year,today,age",[
    (13,1,1978,date(2026,12,30),49),
    (13,1,1978,date(2027,1,1),49),
    (13,1,1978,date(2027,1,13),49),
    (13,1,1978,date(2027,1,14),50),
    (31,12,1978,date(2026,12,30),48),
    (1,1,2000,date(2026,12,31),27),
    (29,2,2000,date(2027,2,28),27),
    (29,2,2000,date(2027,3,1),27),
    (29,2,2000,date(2027,3,2),28),
    (29,2,2000,date(2028,2,29),28),
    (13,1,None,date(2026,12,30),None),
    (13,1,2035,date(2026,12,30),None),
    (31,2,1978,date(2026,12,30),None),
    (13,1,True,date(2026,12,30),None),
])
def test_upcoming_age(day,month,year,today,age):
    assert D._bday_upcoming_age(day,month,year,today)==age

def test_greeting_age_from_owned_saved_birthday(monkeypatch):
    known='a'*32; other='b'*32
    monkeypatch.setattr(D,"_read_birthdays",lambda:[
        {"user_id":111,"birthday_id":known,"name":"Мама","day":13,"month":1,"birth_year":1978},
        {"user_id":222,"birthday_id":other,"name":"Чужой","day":1,"month":1,"birth_year":2000}])
    real=D._bday_upcoming_age
    monkeypatch.setattr(D,"_bday_upcoming_age",lambda d,m,y:real(d,m,y,date(2026,12,30)))
    calls=[]
    def greet(name,age,style):
        calls.append((name,age,style))
        return "Мама, с 48-м годом! Тебе исполняется 48 лет. Пусть 2027 год будет счастливым!"
    monkeypatch.setattr(D,"_bday_greeting_groq",greet)
    request=SimpleNamespace(state=SimpleNamespace(uid=111))
    response=asyncio.run(D.api_bday_greeting({"birthday_id":known,"name":"старое","age":48,"style":"warm"},request))
    assert response["ok"] and calls==[("Мама",49,"warm")]
    assert "с 49-летием" in response["text"] and "исполняется 49 лет" in response["text"]
    assert "2027 год" in response["text"]
    assert asyncio.run(D.api_bday_greeting({"birthday_id":other,"name":"fake","age":88},request))["ok"] is False
    assert asyncio.run(D.api_bday_greeting({"birthday_id":"bogus"},request))["ok"] is False
    assert len(calls)==1

def test_legacy_and_unknown_year(monkeypatch):
    calls=[]
    monkeypatch.setattr(D,"_bday_greeting_groq",lambda name,age,style:(calls.append((name,age)) or "Поздравляю!"))
    assert asyncio.run(D.api_bday_greeting({"name":"Друг","age":30}))["ok"]
    assert calls==[("Друг",30)]
    monkeypatch.setattr(D,"_read_birthdays",lambda:[{"user_id":111,"birthday_id":"a"*32,"name":"Друг","day":1,"month":1}])
    request=SimpleNamespace(state=SimpleNamespace(uid=111))
    assert asyncio.run(D.api_bday_greeting({"birthday_id":"a"*32,"age":99},request))["ok"]
    assert calls[-1]==("Друг",None)

def test_gifts_use_same_next_age(monkeypatch):
    monkeypatch.setattr(D,"_read_birthdays",lambda:[{"user_id":111,"name":"Мама","day":13,"month":1,"birth_year":1978}])
    real=D._bday_upcoming_age
    monkeypatch.setattr(D,"_bday_upcoming_age",lambda d,m,y:real(d,m,y,date(2026,12,30)))
    calls=[]
    monkeypatch.setattr(D,"_gift_llm",lambda prompt:(calls.append(prompt) or '{"ideas":["Книга"]}'))
    result=asyncio.run(D.api_birthday_gift_ideas(0,{},SimpleNamespace(state=SimpleNamespace(uid=111))))
    assert result["ok"] and "исполнится 49" in calls[0]

def test_correct_only_explicit_age_not_year():
    assert D._bday_fix_greeting_age("С 5-летием! Исполнится 5 лет. 2027 год.",21)=="С 21-летием! Исполнится 21 год. 2027 год."
    assert D._bday_fix_greeting_age("Пусть будет 2027 замечательных мгновений.",None)=="Пусть будет 2027 замечательных мгновений."

@pytest.mark.parametrize("label,recipient",[
    ("ДР мамы","Мама"),("день рождения папы","Папа"),("ДР: бабушки","Бабушка"),
    ("ДР Алёны Свинарёвой","Алёны Свинарёвой"),("Мама","Мама"),("Александр","Александр"),
])
def test_birthday_title_is_not_recipient(label,recipient):
    assert D._bday_recipient(label)==recipient

def test_greeting_event_label_cannot_become_address(monkeypatch):
    known='a'*32
    monkeypatch.setattr(D,"_read_birthdays",lambda:[{"user_id":111,"birthday_id":known,"name":"ДР мамы","day":13,"month":1,"birth_year":1978}])
    monkeypatch.setattr(D,"_bday_upcoming_age",lambda *a:49)
    def greet(name,age,style):
        assert name=="Мама" and age==49
        return "Дорогая ДР мамы! С 48-м годом!"
    monkeypatch.setattr(D,"_bday_greeting_groq",greet)
    result=asyncio.run(D.api_bday_greeting({"birthday_id":known},SimpleNamespace(state=SimpleNamespace(uid=111))))
    assert result=={"ok":True,"text":"Мама! С 49-летием!"}
    assert D._bday_fix_greeting_address("Дорогая ДР Алёны Свинарёвой! Желаю радости!","ДР Алёны Свинарёвой","Алёны Свинарёвой")=="С днём рождения! Желаю радости!"

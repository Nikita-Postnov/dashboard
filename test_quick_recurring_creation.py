from datetime import datetime
import sqlite3

import pytest

import dashboard as D
import quick_recurring_creation as q
import rrule_helpers as rr
from test_quick_tabs import cl, X


def test_monthly_without_fabricated_date():
    item=q.parse("Напомни каждый месяц записаться на обслуживание")
    assert item=={"type":"reminder","text":"Записаться на обслуживание",
                 "when":None,"at_ts":None,"recurrence":{"kind":"monthly","hhmm":None,"day":None}}


@pytest.mark.parametrize("text,recurrence",[
    ("Напомни ежемесячно 15-го числа в 09:30 записаться", {"kind":"monthly","day":15,"hhmm":"09:30"}),
    ("Каждый месяц 15 числа в 9 напомни записаться", {"kind":"monthly","day":15,"hhmm":"09:00"}),
    ("Напомни каждый день в 9 вечера проверить", {"kind":"daily","hhmm":"21:00"}),
    ("Напоминай по будням в 07:15 читать", {"kind":"weekdays","hhmm":"07:15"}),
    ("Напомни каждую пятницу в 17 отправить отчёт", {"kind":"weekly","weekday":4,"hhmm":"17:00"}),
    ("Напомни каждую неделю проверить", {"kind":"weekly","weekday":None,"hhmm":None}),
    ("Напомни ежегодно 12 марта в 10 позвонить", {"kind":"yearly","day":12,"month":3,"hhmm":"10:00"}),
])
def test_local_recurring_parse(text,recurrence):
    item=q.parse(text)
    assert item["recurrence"]==recurrence
    assert item["when"] is None and item["at_ts"] is None


def test_event_time_does_not_get_used_as_reminder_schedule():
    item=q.parse("Напомни каждый месяц записаться на встречу в 12:00")
    assert item["recurrence"]=={"kind":"monthly","day":None,"hhmm":None}
    assert item["text"].endswith("в 12:00")
    assert q.parse("Напомни завтра, что встреча каждый месяц") is None
    assert q.parse("Измени расписание напоминания №1 на каждый месяц") is None


@pytest.mark.parametrize("text",["Напомни каждый месяц 32-го в 09:00 записаться",
    "Напомни каждый день в 25:00 проверить","Напомни каждый месяц в 9:5 записаться",
    "Напомни каждый месяц записаться\nНапомни завтра купить","Напомни каждые 2 дня купить"])
def test_invalid_or_multiple_schedule_is_not_downgraded(text):
    with pytest.raises(ValueError):q.parse(text)


def test_api_preview_confirmation_persists_calendar_schedule_as_requesting_user(cl,monkeypatch):
    def no_ai(*a,**k): raise AssertionError("the explicit calendar schedule must not call an AI")
    monkeypatch.setattr(D,"_quick_llm",no_ai)
    prompt="Напомни каждый месяц записаться на обслуживание"
    old=cl(X,"POST","/api/quick_parse",{"text":prompt})[1]
    assert not old["ok"] # old client is not allowed to silently lose the repeat
    preview=cl(X,"POST","/api/quick_parse",{"text":prompt,"assistant_queries":True,"recurrence_preview":True})[1]
    assert preview["ok"] and preview["direct"] and not preview["ai"]
    item=preview["items"][0]
    assert item["recurrence"]["kind"]=="monthly"
    with sqlite3.connect(cl.db) as c:
        assert c.execute("SELECT COUNT(*) FROM reminders").fetchone()[0]==0
    body={"text":item["text"],"kind":"monthly","quick_recurrence":True,"day":15,"hhmm":"09:30"}
    # The same endpoint as the actual MiniApp workspace outbox; receipt must
    # be idempotent and owner-scoped even if the request is retried.
    req={"path":"/api/reminders/recurring","body":body,"request_id":"recurring-quick-test-001"}
    first=cl(X,"POST","/api/workspace/create",req)[1]
    assert first["ok"] and cl(X,"POST","/api/workspace/create",req)[1]==first
    with sqlite3.connect(cl.db) as c:
        rows=c.execute("SELECT user_id,text,kind,weekday_time_hhmm,next_run_utc_ts FROM reminders").fetchall()
    assert len(rows)==1
    assert rows[0][:4]==(X,item["text"],"monthly","15|09:30")
    due=datetime.fromtimestamp(rows[0][4],rr.TZ)
    assert (due.day,due.hour,due.minute)==(15,9,30)
    following=rr.next_occurrences("monthly","15|09:30",2,now_local=due)
    assert all((d.day,d.hour,d.minute)==(15,9,30) for d in following)
    assert following[0]>due


@pytest.mark.parametrize("body",[
    {"day":None,"hhmm":"09:00"},{"day":15,"hhmm":None},{"day":0,"hhmm":"09:00"},
    {"day":32,"hhmm":"09:00"},{"day":True,"hhmm":"09:00"},{"day":15,"hhmm":"25:00"},
])
def test_missing_or_invalid_schedule_does_not_write(cl,body):
    result=cl(X,"POST","/api/reminders/recurring",dict(body,text="Synthetic",kind="monthly",quick_recurrence=True))[1]
    assert not result["ok"]
    with sqlite3.connect(cl.db) as c:
        assert c.execute("SELECT COUNT(*) FROM reminders").fetchone()[0]==0


@pytest.mark.parametrize("phrase,expected",[
    ("Напомни по понедельникам в 9 проверить", {"kind":"weekly","weekday":0,"hhmm":"09:00"}),
    ("Напомни записаться каждый месяц", {"kind":"monthly","day":None,"hhmm":None}),
    ("Напомни проверить ежедневно в 8 часов утра", {"kind":"daily","hhmm":"08:00"}),
])
def test_spoken_recurrence_variants(phrase,expected):
    assert q.parse(phrase)["recurrence"]==expected


@pytest.mark.parametrize("phrase",[
    "Напомни по понедельникам и средам в 9 проверить",
    "Напомни каждый день в 9 и в 18 проверить",
    "Напомни каждые два дня проверить",
    "По выходным напомни проверить",
])
def test_complex_repeat_never_downgraded(phrase):
    with pytest.raises(ValueError):
        q.parse(phrase)

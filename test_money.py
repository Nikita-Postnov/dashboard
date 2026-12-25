"""💸 Расходы (EXPENSES v1), 🧮 Счётчики (METERS v1), 🎁 идеи подарков (BDAYGIFT v1), ✨ «такси 450».
Каждый запрос — через настоящий гейт (подпись initData подменена на uid:N); у каждого пользователя — только своё."""
import json
import os
import re
import sqlite3
import sys
from datetime import date, datetime, timedelta

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O, X = D._ADMIN_USER_ID, 333444
T = date(2026, 10, 6)

SCHEMA = """CREATE TABLE reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
    thread_id INTEGER NULL, text TEXT NOT NULL, kind TEXT NOT NULL, interval_seconds INTEGER NULL,
    weekday_time_hhmm TEXT NULL, next_run_utc_ts INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    created_at_utc_ts INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'tg');
CREATE TABLE user_settings (user_id INTEGER PRIMARY KEY, escalate_every INTEGER, timezone TEXT);"""


@pytest.fixture
def env(monkeypatch, tmp_path):
    db = tmp_path / "r.db"
    c = sqlite3.connect(db)
    c.executescript(SCHEMA)
    c.close()
    (tmp_path / "b.json").write_text(json.dumps([
        {"name": "Мама", "day": 13, "month": 10, "birth_year": 1970, "chat_id": 1, "user_id": O},
        {"name": "Чужой", "day": 1, "month": 1, "chat_id": 2, "user_id": X, "gifts": ["секрет гостя"]}],
        ensure_ascii=False), encoding="utf-8")
    monkeypatch.setattr(D, "DB_PATH", str(db))
    monkeypatch.setattr(D, "_BDAY_PATH", str(tmp_path / "b.json"))
    monkeypatch.setattr(D, "_wake_bot", lambda: None)
    monkeypatch.setattr(D, "_user_chat_or_owner", lambda uid: int(uid))
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (O, X))
    monkeypatch.setattr(D, "_exp_today", lambda uid: T)
    t = TestClient(D.app)

    def call(uid, method, path, body=None):
        r = t.request(method, path, json=body, headers={"X-Telegram-Init-Data": f"uid:{uid}"})
        return r.status_code, r.json()
    call.db, call.tmp = str(db), tmp_path
    return call


# ── разбор строки ──
@pytest.mark.parametrize("text,amount,cat,note,day", [
    ("такси 450", 450, "transport", "Такси", "2026-10-06"),
    ("вчера кофе 220", 220, "cafe", "Кофе", "2026-10-05"),
    ("позавчера аптека 890", 890, "health", "Аптека", "2026-10-04"),
    ("продукты 2 340,50 ₽ 3 октября", 2340.5, "food", "Продукты", "2026-10-03"),
    ("1.5к ремонт", 1500, "home", "Ремонт", "2026-10-06"),
    ("потратил 2300 на продукты", 2300, "food", "Продукты", "2026-10-06"),
    ("обед 12:30 650 руб", 650, "cafe", "Обед", "2026-10-06"),
    ("2 кофе 400", 400, "cafe", "2 кофе", "2026-10-06"),
    ("05.10 бензин 3000", 3000, "transport", "Бензин", "2026-10-05"),
    ("кино 25 декабря 800", 800, "fun", "Кино", "2025-12-25"),          # дата без года — прошедшая
    ("интернет 600", 600, "connect", "Интернет", "2026-10-06"),
    ("яндекс еда 1200", 1200, "cafe", "Яндекс еда", "2026-10-06"),
    ("вкусно и точка 500", 500, "cafe", "Вкусно и точка", "2026-10-06"),
    ("магазин одежды 4500", 4500, "clothes", "Магазин одежды", "2026-10-06"),
    ("450", 450, "other", "Другое", "2026-10-06"),
])
def test_parse_line(text, amount, cat, note, day):
    r = D._exp_parse(text, T)
    assert len(r) == 1, r
    assert r[0] == {"amount": amount, "category": cat, "note": note, "day": day}


def test_parse_several_and_nothing():
    r = D._exp_parse("такси 450, кофе 200 и продукты 1200", T)
    assert [(x["note"], x["amount"]) for x in r] == [("Такси", 450), ("Кофе", 200), ("Продукты", 1200)]
    assert D._exp_parse("купил", T) == [] and D._exp_parse("", T) == []


def test_cat_lists_match_frontend():
    finance_js = open(os.path.join(os.path.dirname(D.__file__), "miniapp_finance.js"), encoding="utf-8").read()
    assert "var _EXP_CATS = " in finance_js
    js = re.findall(r"\['(\w+)', '([^']+)', '([^']+)'\]", finance_js.split("var _EXP_CATS = ", 1)[1].split(";", 1)[0])
    assert [tuple(x) for x in js] == [tuple(c) for c in D._EXP_CATS]


# ── расходы ──
def test_expenses_month_and_compare(env):
    c = sqlite3.connect(env.db)
    D._exp_db().close()
    c.executemany("INSERT INTO expenses(user_id, amount, category, note, day, created_ts) VALUES(?,?,?,?,?,0)",
                  [(O, 1000, "food", "Сентябрь до 6-го", "2026-09-03"), (O, 9000, "food", "Сентябрь после", "2026-09-20")])
    c.commit()
    c.close()
    st, d = env(O, "POST", "/api/expenses", {"text": "такси 450, вчера кофе 250 и продукты 1300"})
    assert d["ok"] and len(d["items"]) == 3 and d["items"][1]["day"] == "2026-10-05"
    st, d = env(O, "GET", "/api/expenses")
    assert d["ok"] and d["month"] == "2026-10" and d["is_current"] and d["total"] == 2000
    assert d["count"] == 3 and d["next_month"] is None and d["prev_month"] == "2026-09"
    assert d["cmp_label"] == "на 100% больше, чем в сентябре к 6-му числу"        # 2000 против 1000 к 6-му
    assert [x["category"] for x in d["categories"]] == ["food", "transport", "cafe"] and d["categories"][0]["pct"] == 65
    assert [x["label"] for x in d["days"]] == ["Сегодня", "Вчера"] and d["days"][0]["total_label"] == "1 750 ₽"
    st, d = env(O, "GET", "/api/expenses?month=2026-09")
    assert d["total"] == 10000 and not d["is_current"] and d["next_month"] == "2026-10" and d["prev_month"] is None
    st, d = env(O, "GET", "/api/expenses?month=2027-01")                           # будущее → текущий
    assert d["month"] == "2026-10"


def test_expenses_edit_delete_validation_isolation(env):
    st, d = env(O, "POST", "/api/expenses", {"amount": "350,5", "category": "fun", "note": "Боулинг", "day": "2026-10-01"})
    eid = d["items"][0]["id"]
    assert d["items"][0]["amount"] == 350.5 and d["items"][0]["amount_label"] == "350,5 ₽"
    for bad, err in (({"amount": 0}, "больше нуля"), ({"amount": "abc"}, "не число"),
                     ({"amount": 10, "day": "2026-10-07"}, "будущем"), ({"amount": 10, "day": "x"}, "Дата")):
        st, d = env(O, "POST", "/api/expenses", bad)
        assert not d["ok"] and err in d["error"], (bad, d)
    st, d = env(O, "POST", "/api/expenses", {"amount": 99, "category": "nope", "note": "аптека"})
    assert d["items"][0]["category"] == "health"                                    # неизвестная → по словам
    # гость не видит, не правит и не удаляет чужое
    assert env(X, "GET", "/api/expenses")[1]["total"] == 0
    assert not env(X, "PATCH", f"/api/expenses/{eid}", {"amount": 1})[1]["ok"]
    assert not env(X, "DELETE", f"/api/expenses/{eid}")[1]["ok"]
    st, d = env(O, "PATCH", f"/api/expenses/{eid}", {"amount": 400, "category": "fun", "note": "Боулинг", "day": "2026-10-02"})
    assert d["ok"]
    st, d = env(O, "DELETE", f"/api/expenses/{eid}")
    assert d["ok"] and d["item"]["amount"] == 400 and d["item"]["day"] == "2026-10-02"
    assert env(O, "GET", "/api/expenses")[1]["total"] == 99
    assert not env(O, "POST", "/api/expenses", {"text": "просто слова"})[1]["ok"]
    st, d = env(O, "POST", "/api/expenses/parse", {"text": "метро 70"})
    assert d["ok"] and d["items"][0]["emoji"] == "🚕" and env(O, "GET", "/api/expenses")[1]["count"] == 1   # parse не пишет


def test_no_user_no_access(env):
    r = TestClient(D.app).get("/api/expenses")
    assert r.status_code in (401, 403)


# ── счётчики ──
def test_meters_flow(env):
    st, d = env(O, "POST", "/api/meters", {"kind": "gas", "initial": "100,5"})
    gas = d["id"]
    st, d = env(O, "POST", "/api/meters", {"kind": "cold"})
    cold = d["id"]
    st, d = env(O, "POST", "/api/meters", {"kind": "elec", "tariff": "6,43"})
    elec = d["id"]
    assert not env(O, "POST", "/api/meters", {"kind": "nuclear"})[1]["ok"]
    m = {x["id"]: x for x in env(O, "GET", "/api/meters")[1]["meters"]}
    assert m[gas]["name"] == "Газ" and m[gas]["unit"] == "м³" and m[gas]["last"]["value"] == 100.5
    assert m[cold]["name"] == "Холодная вода" and m[cold]["last"] is None
    assert env(O, "DELETE", f"/api/meters/{gas}")[1]["ok"]
    assert m[elec]["last"] is None and m[elec]["tariff"] == 6.43
    # показания за прошлые месяцы
    for day, v1, v2 in (("2026-08-20", 110, 1000), ("2026-09-20", 118, 1150)):
        st, d = env(O, "POST", "/api/meters/readings", {"day": day, "items": [{"meter_id": cold, "value": v1},
                                                                               {"meter_id": elec, "value": str(v2)}]})
        assert d["ok"] and d["saved"] == 2, d
    st, d = env(O, "GET", "/api/meters")
    assert d["due"] is True                                       # в октябре ещё не вносили
    st, d = env(O, "POST", "/api/meters/readings", {"items": [{"meter_id": cold, "value": "124,2"},
                                                              {"meter_id": elec, "value": "1 330"}]})
    assert d["ok"]
    d = env(O, "GET", "/api/meters")[1]
    m = {x["id"]: x for x in d["meters"]}
    assert m[cold]["usage"] == 6.2 and m[cold]["usage_label"] == "6,2" and m[cold]["trend"] == -22   # 6.2 против 8
    assert m[elec]["usage"] == 180 and m[elec]["cost_label"] == "1 157,4 ₽" and m[elec]["trend"] == 20
    assert m[cold]["done_this_month"] and d["due"] is False
    assert d["copy_text"] == "Холодная вода: 124,2 м³\nЭлектричество: 1 330 кВт·ч"
    # повтор в тот же день заменяет, а не дублирует
    env(O, "POST", "/api/meters/readings", {"items": [{"meter_id": cold, "value": 124.3}]})
    hist = {x["id"]: x for x in env(O, "GET", "/api/meters")[1]["meters"]}[cold]["history"]
    assert [h["value"] for h in hist] == [124.3, 118, 110]
    # меньше прошлого — спрашиваем; с force — сохраняем (меняли счётчик)
    st, d = env(O, "POST", "/api/meters/readings", {"day": "2026-10-06", "items": [{"meter_id": elec, "value": 5}]})
    assert not d["ok"] and d["need_force"] and "меньше прошлого" in d["error"]
    assert env(O, "POST", "/api/meters/readings", {"items": [{"meter_id": elec, "value": 5}], "force": True})[1]["ok"]
    e = {x["id"]: x for x in env(O, "GET", "/api/meters")[1]["meters"]}[elec]
    assert e["reset"] and "usage" not in e and "trend" not in e and e["history"][0]["usage_label"] == "сброс"
    assert e["history"][1]["usage_label"] == "+150"
    assert not env(O, "POST", "/api/meters/readings", {"day": "2026-10-07", "items": [{"meter_id": cold, "value": 200}]})[1]["ok"]
    assert not env(O, "POST", "/api/meters/readings", {"items": []})[1]["ok"]
    # гость: чужие счётчики не видны, показания в них не внести, не удалить
    assert env(X, "GET", "/api/meters")[1]["meters"] == []
    assert not env(X, "POST", "/api/meters/readings", {"items": [{"meter_id": cold, "value": 999}]})[1]["ok"]
    assert not env(X, "DELETE", f"/api/meters/{cold}")[1]["ok"]
    assert not env(X, "DELETE", f"/api/meters/readings/{hist[0]['id']}")[1]["ok"]
    assert not env(X, "PATCH", f"/api/meters/{cold}", {"name": "взлом"})[1]["ok"]
    # правка, удаление показания и счётчика
    assert env(O, "PATCH", f"/api/meters/{cold}", {"name": "Вода кухня", "tariff": "52,3"})[1]["ok"]
    assert env(O, "DELETE", f"/api/meters/readings/{hist[0]['id']}")[1]["ok"]
    m = {x["id"]: x for x in env(O, "GET", "/api/meters")[1]["meters"]}
    assert m[cold]["name"] == "Вода кухня" and m[cold]["last"]["value"] == 118 and m[cold]["kind"] == "cold"
    assert env(O, "DELETE", f"/api/meters/{cold}")[1]["ok"]
    c = sqlite3.connect(env.db)
    assert c.execute("SELECT COUNT(*) FROM meter_readings WHERE meter_id=?", (cold,)).fetchone()[0] == 0


def test_meters_reminder_monthly(env):
    env(O, "POST", "/api/meters", {"kind": "gas"})
    st, d = env(O, "POST", "/api/meters/prefs", {"day": 20, "hhmm": "09:30"})
    assert d["ok"] and d["day"] == 20
    c = sqlite3.connect(env.db)
    rows = c.execute("SELECT id, user_id, kind, weekday_time_hhmm, text FROM reminders").fetchall()
    assert len(rows) == 1 and rows[0][1] == O and rows[0][2] == "monthly" and rows[0][3].startswith("20")
    assert "показания" in rows[0][4]
    p = env(O, "GET", "/api/meters")[1]["prefs"]
    assert p == {"day": 20, "hhmm": "09:30"}
    # смена дня — старое напоминание не остаётся
    env(O, "POST", "/api/meters/prefs", {"day": 25, "hhmm": "10:00"})
    assert c.execute("SELECT COUNT(*) FROM reminders").fetchone()[0] == 1
    # пользователь сам удалил напоминание во вкладке «Напоминания» — настройка показывает «выкл.»
    c.execute("DELETE FROM reminders")
    c.commit()
    assert env(O, "GET", "/api/meters")[1]["prefs"]["day"] is None
    env(O, "POST", "/api/meters/prefs", {"day": 25, "hhmm": "10:00"})
    assert env(O, "POST", "/api/meters/prefs", {"day": None})[1]["ok"]
    assert c.execute("SELECT COUNT(*) FROM reminders").fetchone()[0] == 0
    for bad in ({"day": 29}, {"day": "x"}, {"day": 5, "hhmm": "25:00"}):
        assert not env(O, "POST", "/api/meters/prefs", bad)[1]["ok"], bad
    # гостю — своё напоминание, в его чат
    env(X, "POST", "/api/meters/prefs", {"day": 3})
    assert c.execute("SELECT user_id, chat_id FROM reminders").fetchall() == [(X, X)]


# ── идеи подарков ──
def test_gifts_crud_and_isolation(env):
    st, d = env(O, "GET", "/api/birthdays")
    assert d[0]["gifts"] == [] and len(d) == 1                                     # гостевую запись не видно
    assert env(O, "PUT", "/api/birthdays/0", {"gifts": "Наушники\n\n• Сертификат в спа\nНаушники"})[1]["ok"]
    assert env(O, "GET", "/api/birthdays")[1][0]["gifts"] == ["Наушники", "Сертификат в спа"]
    assert env(O, "PUT", "/api/birthdays/0", {"name": "Мама"})[1]["ok"]            # без поля — идеи не трогаем
    assert env(O, "GET", "/api/birthdays")[1][0]["gifts"] == ["Наушники", "Сертификат в спа"]
    assert env(O, "PUT", "/api/birthdays/0", {"gifts": []})[1]["ok"]
    raw = json.loads((env.tmp / "b.json").read_text(encoding="utf-8"))
    assert "gifts" not in raw[0] and raw[1]["gifts"] == ["секрет гостя"]
    assert env(O, "POST", "/api/birthdays", {"name": "Папа", "day": 1, "month": 2, "gifts": ["Удочка"]})[1]["ok"]
    assert {b["name"]: b["gifts"] for b in env(O, "GET", "/api/birthdays")[1]} == {"Мама": [], "Папа": ["Удочка"]}
    assert all("секрет" not in json.dumps(x, ensure_ascii=False) for x in env(O, "GET", "/api/birthdays")[1])


def test_gift_ideas_ai(env, monkeypatch):
    env(O, "PUT", "/api/birthdays/0", {"gifts": ["Наушники"]})
    seen = {}

    def fake(prompt):
        seen["p"] = prompt
        return '{"ideas": ["Наушники", "Сертификат на мастер-класс по керамике", " ", "Кашемировый плед (≈5000 ₽)"]}'
    monkeypatch.setattr(D, "_gift_llm", fake)
    st, d = env(O, "POST", "/api/birthdays/0/gift_ideas", {})
    assert d["ok"] and d["ideas"] == ["Сертификат на мастер-класс по керамике", "Кашемировый плед (≈5000 ₽)"]
    assert "Мама" in seen["p"] and "Наушники" in seen["p"]                       # уже записанное — не повторять
    assert not env(X, "POST", "/api/birthdays/5/gift_ideas", {})[1]["ok"]
    monkeypatch.setattr(D, "_gift_llm", lambda p: (_ for _ in ()).throw(OSError("нет сети")))
    st, d = env(O, "POST", "/api/birthdays/0/gift_ideas", {})
    assert not d["ok"] and "не отвечает" in d["error"]


# ── ✨: трата ──
def test_quick_expense(env, monkeypatch):
    monkeypatch.setattr(D, "_quick_llm", lambda p, validator=None: json.dumps({"items": [
        {"type": "expense", "text": "Такси", "amount": 450, "category": "transport", "when": None},
        {"type": "expense", "text": "кофе 220", "amount": None, "category": "zzz", "when": "2026-10-05"},
        {"type": "shop", "text": "Молоко", "when": None}]}))
    st, d = env(O, "POST", "/api/quick_parse", {"text": "такси 450, вчера кофе 220, купить молоко"})
    it = d["items"]
    assert [x["type"] for x in it] == ["expense", "expense", "shop"]
    assert it[0]["amount"] == 450 and it[0]["category"] == "transport"
    assert it[1]["amount"] == 220 and it[1]["text"] == "Кофе" and it[1]["category"] == "cafe" and it[1]["day"] == "2026-10-05"
    assert "expense" in D._quick_prompt("x", datetime(2026, 10, 6, 12, 0))

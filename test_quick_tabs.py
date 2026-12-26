"""✨ Быстрое добавление (/api/quick_parse, quick_voice, quick_reminder_ts), порядок вкладок (/api/ui_prefs)
и голосовое создание — запись уходит тому, кто говорит (раньше всё уходило владельцу)."""
import json
import os
import sqlite3
import sys
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O, X = D._ADMIN_USER_ID, 333


@pytest.fixture
def cl(monkeypatch, tmp_path):
    db = tmp_path / "r.db"
    c = sqlite3.connect(db)
    c.executescript("""CREATE TABLE user_settings (user_id INTEGER PRIMARY KEY, timezone TEXT, escalate_every INTEGER);
      CREATE TABLE reminders (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, thread_id INTEGER,
       text TEXT NOT NULL, kind TEXT NOT NULL, interval_seconds INTEGER, weekday_time_hhmm TEXT,
       next_run_utc_ts INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at_utc_ts INTEGER NOT NULL,
       source TEXT NOT NULL DEFAULT 'tg');""")
    c.execute("INSERT INTO user_settings(user_id, timezone) VALUES(?, ?)", (X, "America/Argentina/Buenos_Aires"))
    c.commit(); c.close()
    monkeypatch.setattr(D, "DB_PATH", str(db))
    monkeypatch.setattr(D, "_UI_PREFS_PATH", str(tmp_path / "ui_prefs.json"))
    monkeypatch.setattr(D, "_NOTES_PATH", str(tmp_path / "notes.json"))
    monkeypatch.setattr(D, "_TODOS_PATH", str(tmp_path / "todos.json"))
    monkeypatch.setattr(D, "_wake_bot", lambda: None)
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (O, X))
    t = TestClient(D.app)

    def call(uid, method, path, body=None, **kw):
        r = t.request(method, path, json=body, headers={"X-Telegram-Init-Data": f"uid:{uid}"}, **kw)
        return r.status_code, r.json()
    call.tmp, call.db = tmp_path, str(db)
    return call


def _ai(monkeypatch, payload):
    seen = {}

    def fake(prompt, validator=None):
        seen["prompt"] = prompt
        return payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False)
    monkeypatch.setattr(D, "_quick_llm", fake)
    return seen


def test_parse_splits_and_converts_time(cl, monkeypatch):
    tz = ZoneInfo("Europe/Moscow")
    when = (datetime.now(tz) + timedelta(days=1)).replace(hour=9, minute=0, second=0, microsecond=0)
    seen = _ai(monkeypatch, {"items": [
        {"type": "reminder", "text": "Позвонить в банк", "when": when.strftime("%Y-%m-%d %H:%M")},
        {"type": "shop", "text": "Молоко"}, {"type": "shop", "text": "Хлеб"},
        {"type": "todo", "text": "Починить кран", "when": "2020-01-01 10:00"}]})
    st, d = cl(O, "POST", "/api/quick_parse", {"text": "завтра в 9 позвонить в банк, купить молоко и хлеб, починить кран"})
    assert st == 200 and d["ok"] and d["ai"]
    assert [(i["type"], i["text"]) for i in d["items"]] == [
        ("reminder", "Позвонить в банк"), ("shop", "Молоко"), ("shop", "Хлеб"), ("todo", "Починить кран")]
    r = d["items"][0]
    # Mixed intents require an explicit schedule: dates may belong to another item.
    assert r["when"] is None and r["at_ts"] is None and r["needs_review"]
    assert d["items"][3]["when"] is None                     # у задачи времени нет
    assert "воскресенье" in seen["prompt"] or "(" in seen["prompt"]


def test_reminder_time_in_users_own_timezone(cl, monkeypatch):
    tz = ZoneInfo("America/Argentina/Buenos_Aires")
    when = (datetime.now(tz) + timedelta(days=2)).replace(hour=9, minute=0, second=0, microsecond=0)
    seen = _ai(monkeypatch, {"items": [{"type": "reminder", "text": "Встреча", "when": when.strftime("%Y-%m-%d %H:%M")}]})
    st, d = cl(X, "POST", "/api/quick_parse", {"text": "послезавтра в 9 встреча"})
    assert d["items"][0]["at_ts"] == int(when.timestamp())   # 9:00 по Буэнос-Айресу, а не по Москве
    assert datetime.now(tz).strftime("%Y-%m-%d %H:") in seen["prompt"]


def test_past_or_garbage_time_left_for_user(cl, monkeypatch):
    _ai(monkeypatch, '{"items": [{"type": "reminder", "text": "Старое", "when": "2001-01-01 10:00"},'
                     ' {"type": "reminder", "text": "Непонятно", "when": "когда-нибудь"}]} ')
    st, d = cl(O, "POST", "/api/quick_parse", {"text": "что-то"})
    assert d["ai"] and [i["when"] for i in d["items"]] == [None, None]


def test_ai_down_falls_back_to_note(cl, monkeypatch):
    def boom(p, validator=None):
        raise ValueError("Groq ответил 403")
    monkeypatch.setattr(D, "_quick_llm", boom)
    st, d = cl(O, "POST", "/api/quick_parse", {"text": "идея: бот для чеков"})
    assert d["ok"] and not d["ai"] and len(d["items"]) == 1
    item = d["items"][0]
    assert {k:item[k] for k in ("type","text","when","at_ts")} == {"type": "note", "text": "идея: бот для чеков", "when": None, "at_ts": None}
    assert item["needs_review"] is True
    assert not cl(O, "POST", "/api/quick_parse", {"text": "  "})[1]["ok"]


def test_manual_time_to_ts(cl):
    tz = ZoneInfo("America/Argentina/Buenos_Aires")
    w = (datetime.now(tz) + timedelta(days=1)).replace(hour=18, minute=30, second=0, microsecond=0)
    st, d = cl(X, "POST", "/api/quick_reminder_ts", {"when": w.strftime("%Y-%m-%dT%H:%M")})
    assert d == {"ok": True, "at_ts": int(w.timestamp())}
    assert not cl(X, "POST", "/api/quick_reminder_ts", {"when": "2001-01-01T10:00"})[1]["ok"]
    assert not cl(X, "POST", "/api/quick_reminder_ts", {"when": "завтра"})[1]["ok"]


def test_save_path_uses_existing_endpoints_per_user(cl, monkeypatch):
    """То, что делает окно «Сохранить»: каждая запись — своим эндпоинтом, от имени своего пользователя."""
    at = int(time.time()) + 86400 + 37
    assert cl(X, "POST", "/api/reminders", {"text": "Встреча", "datetime": "2099-01-01T09:00", "at_ts": at})[1]["ok"]
    assert cl(X, "POST", "/api/notes", {"text": "Мысль"})[1]["ok"]
    assert cl(X, "POST", "/api/todos", {"text": "Дело"})[1]["ok"]
    c = sqlite3.connect(cl.db)
    assert c.execute("SELECT user_id, next_run_utc_ts FROM reminders").fetchall() == [(X, at)]
    notes = json.loads((cl.tmp / "notes.json").read_text(encoding="utf-8"))
    assert [n.get("user_id") for n in notes if n.get("text") == "Мысль"] == [X]


def test_voice_create_belongs_to_speaker(cl, monkeypatch):
    monkeypatch.setattr(D, "_fix_audio_duration", lambda raw, ext: (raw, ext, "audio/webm"))
    monkeypatch.setattr(D, "_whisper_transcribe", lambda a, n: "Голосовая мысль")
    st, d = cl(X, "POST", "/api/voice_create?kind=note", files={"file": ("v.webm", b"123", "audio/webm")})
    assert d["ok"]
    notes = json.loads((cl.tmp / "notes.json").read_text(encoding="utf-8"))
    assert [n.get("user_id") for n in notes if n.get("text") == "Голосовая мысль"] == [X]   # раньше: владельцу
    monkeypatch.setattr(D, "_whisper_transcribe_diagnostic",
                        lambda raw, filename: {"ok": True, "text": "Голосовая мысль"})
    st, d = cl(X, "POST", "/api/quick_voice", files={"file": ("v.webm", b"123", "audio/webm")})
    assert d == {"ok": True, "text": "Голосовая мысль"}


def test_tab_order_per_user(cl):
    assert cl(O, "GET", "/api/ui_prefs")[1]["tab_order"] == []
    assert cl(O, "POST", "/api/ui_prefs/tab_order", {"order": ["notes", "today", "notes", "words"]})[1]["order"] == ["notes", "today", "words"]
    assert cl(O, "GET", "/api/ui_prefs")[1]["tab_order"] == ["notes", "today", "words"]
    assert cl(X, "GET", "/api/ui_prefs")[1]["tab_order"] == []          # у каждого свой порядок
    for bad in (["<script>"], "notes", [1, 2], ["a"] * 61):
        assert not cl(O, "POST", "/api/ui_prefs/tab_order", {"order": bad})[1]["ok"]
    assert cl(O, "POST", "/api/ui_prefs/tab_order", {"order": []})[1]["ok"]   # «как было»
    assert cl(O, "GET", "/api/ui_prefs")[1]["tab_order"] == []


def test_time_before_napomni_is_one_reminder(cl, monkeypatch):
    """QUICKREM v1: «В субботу в 16 напомни пойти тест в воскресенье в 9» — ИИ делил на два напоминания.
    Это одно: суббота 16:00, текст «Пойти тест в воскресенье в 9»."""
    tz = ZoneInfo("Europe/Moscow")
    now = datetime.now(tz)
    sat = (now + timedelta(days=(5 - now.weekday()) % 7)).replace(hour=16, minute=0, second=0, microsecond=0)
    if sat <= now:
        sat += timedelta(days=7)
    def no_ai(*args, **kwargs):
        pytest.fail("Явное расписание не должно обращаться к ИИ")
    monkeypatch.setattr(D, "_quick_llm", no_ai)
    st, d = cl(O, "POST", "/api/quick_parse", {"text": "В субботу в 16 напомни пойти тест в воскресенье в 9"})
    assert [(i["type"], i["text"]) for i in d["items"]] == [("reminder", "Пойти тест в воскресенье в 9")]
    assert d["items"][0]["at_ts"] == int(sat.timestamp())                 # суббота 16:00, а не воскресенье
    assert d["direct"] and not d["ai"]
    # «мне что …» срезается
    d = cl(O, "POST", "/api/quick_parse", {"text": "в субботу в 16 напомни мне что встреча перенесена на воскресенье в 9"})[1]
    assert [i["text"] for i in d["items"]] == ["Встреча перенесена на воскресенье в 9"]


def test_two_real_reminders_not_merged(cl, monkeypatch):
    """Два дела с разным временем без «напомни» в начале — остаются двумя; «купи …, а в субботу напомни» — не склеивается."""
    tz = ZoneInfo("Europe/Moscow")
    t1 = (datetime.now(tz) + timedelta(days=1)).replace(hour=9, minute=0, second=0, microsecond=0)
    t2 = t1.replace(hour=18)
    _ai(monkeypatch, {"items": [{"type": "reminder", "text": "Позвонить маме", "when": t1.strftime("%Y-%m-%d %H:%M")},
                                {"type": "reminder", "text": "Забрать посылку", "when": t2.strftime("%Y-%m-%d %H:%M")}]})
    d = cl(O, "POST", "/api/quick_parse", {"text": "завтра в 9 позвонить маме и в 18 забрать посылку"})[1]
    assert len(d["items"]) == 2
    _ai(monkeypatch, {"items": [{"type": "shop", "text": "Молоко"},
                                {"type": "reminder", "text": "Пойти на тест", "when": t2.strftime("%Y-%m-%d %H:%M")}]})
    d = cl(O, "POST", "/api/quick_parse", {"text": "купи молоко, а завтра в 18 напомни пойти на тест"})[1]
    assert [i["type"] for i in d["items"]] == ["shop", "reminder"]


def test_invalid_ai_output_is_not_partially_committed(cl, monkeypatch):
    _ai(monkeypatch, {"items":[{"type":"shop","text":"milk"},{"type":"unknown","text":"x"}]})
    status, data = cl(O, "POST", "/api/quick_parse", {"text":"milk"})
    assert status == 200 and not data["ai"]
    assert data["items"][0]["needs_review"] and data["items"][0]["text"] == "milk"


@pytest.mark.parametrize("phrase,key,value", [
    ("Напомни завтра позвонить", "known_date", "tomorrow"),
    ("Напомни в 9 позвонить", "known_time", "09:00"),
    ("Напомни завтра, что встреча в 15:00", "known_date", "tomorrow"),
])
def test_direct_reminder_partial_schedule_never_calls_ai(cl, monkeypatch, phrase, key, value):
    monkeypatch.setattr(D, "_quick_llm", lambda *a, **k: pytest.fail("unexpected AI"))
    result = cl(O, "POST", "/api/quick_parse", {"text":phrase})[1]
    item = result["items"][0]
    assert result["direct"] and item["type"] == "reminder"
    if value == "tomorrow":
        value = (datetime.now(ZoneInfo("Europe/Moscow")).date() + timedelta(days=1)).isoformat()
    assert item[key] == value and item["when"] is None and item["at_ts"] is None
    assert item["needs_review"] and item["schedule_only"]
    with sqlite3.connect(cl.db) as c:
        assert c.execute("SELECT COUNT(*) FROM reminders").fetchone()[0] == 0


def test_ai_hallucinated_clock_and_date_are_not_used(cl, monkeypatch):
    _ai(monkeypatch, {"items":[{"type":"reminder","text":"Встреча","when":"2099-12-01 09:00"}]})
    item = cl(O,"POST","/api/quick_parse",{"text":"Запиши встречу завтра"})[1]["items"][0]
    assert item["when"] is None and item["known_date"] == (datetime.now(ZoneInfo("Europe/Moscow")).date()+timedelta(days=1)).isoformat()
    item = cl(O,"POST","/api/quick_parse",{"text":"Запиши встречу через 2 недели в 15:00"})[1]["items"][0]
    expected = (datetime.now(ZoneInfo("Europe/Moscow"))+timedelta(weeks=2)).strftime("%Y-%m-%dT15:00")
    assert item["when"] == expected


def test_explicit_intent_not_overridden_by_model(cl, monkeypatch):
    monkeypatch.setattr(D, "_quick_llm", lambda *a, **k: pytest.fail("unexpected AI"))
    for source, kind, value in [
        ("Добавь задачу купить молоко", "todo", "купить молоко"),
        ("Запиши заметку: завтра в 9 встреча", "note", "завтра в 9 встреча"),
    ]:
        parsed = cl(O,"POST","/api/quick_parse",{"text":source})[1]
        assert parsed["direct"] and parsed["items"] == [{"type":kind,"text":value,"when":None,"at_ts":None}]


def test_two_ai_reminders_use_source_clocks_not_model_order(cl, monkeypatch):
    _ai(monkeypatch, {"items":[{"type":"reminder","text":"Забрать посылку","when":"2099-12-01 09:00"},
                              {"type":"reminder","text":"Позвонить маме","when":"2099-12-01 18:00"}]})
    items = cl(O,"POST","/api/quick_parse",{"text":"завтра в 9 позвонить маме и в 18 забрать посылку"})[1]["items"]
    assert [i["when"][-5:] for i in items] == ["18:00","09:00"]


def test_mixed_ai_drafts_never_borrow_other_records_schedule(cl, monkeypatch):
    _ai(monkeypatch, {"items":[{"type":"note","text":"Встреча завтра в 9"},
                              {"type":"reminder","text":"Позвонить маме","when":"2099-12-01 09:00"}]})
    result=cl(O,"POST","/api/quick_parse",{"text":"заметка встреча завтра в 9 и напомни позвонить маме"})[1]
    assert result["ok"] and result["ai"]
    note, reminder=result["items"]
    assert note["type"]=="note" and note["text"]=="Встреча завтра в 9"
    assert reminder["type"]=="reminder" and reminder["text"]=="Позвонить маме"
    assert reminder["when"] is None and reminder["at_ts"] is None and reminder["needs_review"]
    assert not reminder.get("known_date") and not reminder.get("known_time")


@pytest.mark.parametrize("phrase", [
    "Напомни в 99:99 " + "а" * 2001,
    "Напомни каждый месяц " + "а" * 2001,
    "Напомни завтра в 9 " + "а" * 3001,
    "Напомни завтра в 9 тест\0",
])
def test_invalid_long_or_nul_commands_not_truncated(cl, monkeypatch, phrase):
    monkeypatch.setattr(D, "_quick_llm", lambda *a, **k: pytest.fail("unexpected AI"))
    result=cl(O,"POST","/api/quick_parse",{"text":phrase,"recurrence_preview":True})[1]
    assert not result["ok"] and "items" not in result

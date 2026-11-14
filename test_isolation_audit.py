"""Аудит изоляции MiniApp: гость X не видит, не меняет и не удаляет данные владельца O — ни списками,
ни по номерам записей, ни через вложения, «Отменить», «Перенести», шаблоны и служебные разделы.
Каждый запрос идёт через настоящий гейт (подпись initData подменена на uid:N).
"""
import json
import os
import sqlite3
import sys
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O, X = D._ADMIN_USER_ID, 333444

SCHEMA = """CREATE TABLE reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
    thread_id INTEGER NULL, text TEXT NOT NULL, kind TEXT NOT NULL, interval_seconds INTEGER NULL,
    weekday_time_hhmm TEXT NULL, next_run_utc_ts INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    created_at_utc_ts INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'tg', vk_peer_id INTEGER NULL,
    attachment_file_id TEXT NULL, attachment_type TEXT NULL, cron_expr TEXT, geo_lat REAL, geo_lon REAL,
    geo_radius_m INTEGER DEFAULT 200, geo_place_name TEXT, trigger_type TEXT NOT NULL DEFAULT 'enter',
    was_in_zone INTEGER NOT NULL DEFAULT 0, not_before_local_hhmm TEXT, not_after_local_hhmm TEXT,
    checklist TEXT, cmd_msg_id INTEGER, card_msg_id INTEGER, escalate_count INTEGER DEFAULT 0,
    precompleted_due_ts INTEGER, attachments TEXT);
CREATE TABLE user_settings (user_id INTEGER PRIMARY KEY, escalate_every INTEGER, timezone TEXT);"""

SECRET = "СЕКРЕТ-владельца"


@pytest.fixture
def env(monkeypatch, tmp_path):
    db = tmp_path / "r.db"
    c = sqlite3.connect(db)
    c.executescript(SCHEMA)
    fut = int(time.time()) + 86400
    c.execute("INSERT INTO reminders(chat_id,user_id,text,kind,next_run_utc_ts,created_at_utc_ts) VALUES(?,?,?,?,?,?)",
              (-100, O, SECRET + " напоминание", "once", fut, fut - 100))
    c.commit()
    c.close()
    (tmp_path / "notes.json").write_text(json.dumps(
        [{"id": 1, "text": SECRET + " заметка", "tags": []},                      # легаси без user_id → владельца
         {"id": 2, "text": "заметка гостя", "tags": [], "user_id": X}], ensure_ascii=False), encoding="utf-8")
    (tmp_path / "todos.json").write_text(json.dumps(
        {str(O): {"default": [{"id": 1, "text": SECRET + " задача", "done": False}]},
         str(X): {"default": [{"id": 1, "text": "задача гостя", "done": False}]}}, ensure_ascii=False), encoding="utf-8")
    (tmp_path / "time_entries.json").write_text(json.dumps(
        {"active": None, "items": [{"id": 1, "label": SECRET + " секундомер", "start": 1, "end": 2, "sec": 1}]},
        ensure_ascii=False), encoding="utf-8")
    (tmp_path / "map_places.json").write_text(json.dumps([{"name": SECRET + " дом", "lat": 55.7, "lon": 37.6}],
                                                          ensure_ascii=False), encoding="utf-8")
    (tmp_path / "orders.json").write_text(json.dumps({str(O): {"Маша": [{"t": SECRET + " заказ", "d": False}]}},
                                                     ensure_ascii=False), encoding="utf-8")
    att = tmp_path / "att"
    att.mkdir()
    for k, v in {"DB_PATH": str(db), "_NOTES_PATH": str(tmp_path / "notes.json"),
                 "_TODOS_PATH": str(tmp_path / "todos.json"), "_ATTACH_DIR": str(att),
                 "_TIME_PATH": str(tmp_path / "time_entries.json"), "_PLACES_PATH": str(tmp_path / "map_places.json"),
                 "_ORDERS_PATH": str(tmp_path / "orders.json"), "_UIPREFS_PATH": str(tmp_path / "ui_prefs.json"),
                 "_UI_PREFS_PATH": str(tmp_path / "ui_prefs.json"), "_TEMPLATES_PATH": str(tmp_path / "tpl.json"),
                 "_SHOP_PATH": str(tmp_path / "shop.json")}.items():
        monkeypatch.setattr(D, k, v)
    monkeypatch.setattr(D, "_wake_bot", lambda: None)
    monkeypatch.setattr(D, "_user_chat_or_owner", lambda uid: int(uid))
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (O, X))
    D._undo_by_uid.clear()
    t = TestClient(D.app)

    def call(uid, method, path, body=None, **kw):
        r = t.request(method, path, json=body, headers={"X-Telegram-Init-Data": f"uid:{uid}"}, **kw)
        try:
            return r.status_code, r.json()
        except Exception:
            return r.status_code, r.content
    call.tmp, call.db = tmp_path, str(db)
    return call


def _owner_data_intact(env):
    notes = json.loads((env.tmp / "notes.json").read_text(encoding="utf-8"))
    todos = json.loads((env.tmp / "todos.json").read_text(encoding="utf-8"))
    c = sqlite3.connect(env.db)
    rem = c.execute("SELECT text, enabled FROM reminders WHERE user_id=?", (O,)).fetchall()
    c.close()
    assert any(SECRET in n["text"] for n in notes), "заметку владельца удалили"
    assert any(SECRET in t["text"] for t in todos[str(O)]["default"]), "задачу владельца удалили"
    assert rem and rem[0][1] == 1, "напоминание владельца тронули"


def test_lists_and_counts_show_only_own(env):
    for path in ("/api/notes", "/api/todos", "/api/reminders", "/api/time", "/api/map/places", "/api/orders",
                 "/api/counts", "/api/search?q=СЕКРЕТ", "/api/today"):
        st, d = env(X, "GET", path)
        assert SECRET not in json.dumps(d, ensure_ascii=False), f"{path}: гость видит данные владельца"
    st, d = env(X, "GET", "/api/counts")
    assert d.get("reminders", 0) == 0                              # раньше показывал счётчик владельца


def test_attachments_of_owner_unreachable(env):
    # владелец прикладывает файлы к своей заметке, задаче и напоминанию
    ids = {}
    for kind, path in (("note", "/api/notes/1/attach"), ("todo", "/api/todos/1/attach"), ("rem", "/api/reminders/1/attach")):
        st, d = env(O, "POST", path, files={"file": ("secret.txt", b"owner secret bytes", "text/plain")})
        assert st == 200 and d.get("ok"), (kind, d)
        ids[kind] = (d.get("attachment") or d.get("att") or {}).get("id") or d.get("id")
    # гость: скачать / удалить / дописать — нельзя
    for kind, base in (("note", "/api/notes/1/attach"), ("todo", "/api/todos/1/attach"), ("rem", "/api/reminders/1/attach")):
        aid = ids[kind]
        st, d = env(X, "GET", f"{base}/{aid}")
        assert st == 404 or (isinstance(d, dict) and not d.get("ok", False)), (kind, st)
        assert b"owner secret" not in (d if isinstance(d, bytes) else json.dumps(d).encode())
        st, d = env(X, "DELETE", f"{base}/{aid}")
        assert not (isinstance(d, dict) and d.get("ok")), (kind, d)
        st, d = env(X, "POST", base, files={"file": ("x.txt", b"guest", "text/plain")})
        assert not (isinstance(d, dict) and d.get("ok")) or kind == "todo", (kind, d)
    # у владельца всё на месте
    for kind, base in (("note", "/api/notes/1/attach"), ("todo", "/api/todos/1/attach"), ("rem", "/api/reminders/1/attach")):
        st, d = env(O, "GET", f"{base}/{ids[kind]}")
        assert st == 200 and d == b"owner secret bytes", kind


def test_guest_attaches_to_own_todo_not_owners(env):
    # у гостя тоже задача №1 — файл должен лечь к ЕГО задаче
    st, d = env(X, "POST", "/api/todos/1/attach", files={"file": ("g.txt", b"guest file", "text/plain")})
    assert d.get("ok")
    todos = json.loads((env.tmp / "todos.json").read_text(encoding="utf-8"))
    assert todos[str(X)]["default"][0].get("attachments")
    assert not todos[str(O)]["default"][0].get("attachments")


def test_undo_is_per_user(env):
    st, d = env(O, "DELETE", "/api/notes/1")
    assert d.get("ok")
    st, d = env(X, "GET", "/api/undo")
    assert not d.get("available"), "гость видит «Отменить» владельца (и текст удалённой заметки)"
    st, d = env(X, "POST", "/api/undo")
    assert not d.get("ok")
    st, d = env(O, "POST", "/api/undo")
    assert d.get("ok"), "владелец не смог отменить своё"
    _owner_data_intact(env)


def test_guest_cannot_delete_or_convert_owners_records(env):
    assert not env(X, "DELETE", "/api/note/1")[1].get("ok")             # старый маршрут удаления
    for frm in ("note", "todo", "reminder"):
        st, d = env(X, "POST", "/api/convert", {"from_type": frm, "to_type": "note" if frm != "note" else "todo", "id": 1})
        if frm == "todo":                                               # у гостя своя задача №1 — переносится ЕГО
            notes = json.loads((env.tmp / "notes.json").read_text(encoding="utf-8"))
            assert not any(SECRET in n["text"] and n.get("user_id") == X for n in notes)
        else:
            assert not d.get("ok"), (frm, d)
    st, d = env(X, "POST", "/api/template/toggle", {"type": "rem", "key": 1})
    assert not d.get("ok")
    _owner_data_intact(env)


def test_convert_and_recurring_land_in_guests_account(env):
    st, d = env(X, "POST", "/api/convert", {"from_type": "note", "to_type": "todo", "id": 2})
    assert d.get("ok"), d
    todos = json.loads((env.tmp / "todos.json").read_text(encoding="utf-8"))
    assert any(t["text"] == "заметка гостя" for t in todos[str(X)]["default"])
    assert not any(t["text"] == "заметка гостя" for t in todos[str(O)]["default"])
    st, d = env(X, "POST", "/api/reminders/recurring", {"text": "гостевое", "kind": "weekdays", "hhmm": "10:00"})
    assert d.get("ok"), d
    c = sqlite3.connect(env.db)
    row = c.execute("SELECT user_id, chat_id FROM reminders WHERE text='гостевое'").fetchone()
    c.close()
    assert row == (X, X), f"напоминание гостя ушло не ему: {row}"


def test_per_user_tools(env):
    env(X, "POST", "/api/time/start", {"label": "гость"})
    env(X, "POST", "/api/time/stop")
    assert SECRET in json.dumps(env(O, "GET", "/api/time")[1], ensure_ascii=False)        # данные владельца на месте
    assert "гость" not in json.dumps(env(O, "GET", "/api/time")[1], ensure_ascii=False)
    env(X, "POST", "/api/map/places", {"name": "Гостевое место", "lat": 1, "lon": 2})
    assert not env(X, "DELETE", "/api/map/places/" + SECRET + " дом")[1].get("ok")
    assert SECRET in json.dumps(env(O, "GET", "/api/map/places")[1], ensure_ascii=False)
    assert "Гостевое" not in json.dumps(env(O, "GET", "/api/map/places")[1], ensure_ascii=False)
    env(X, "POST", "/api/rem_settings", {"escalate_every": 60})
    assert env(O, "GET", "/api/rem_settings")[1]["escalate_every"] == 600
    env(X, "POST", "/api/todos/autoclean", {"enabled": True, "days": 1})
    assert env(O, "GET", "/api/todos/autoclean")[1]["enabled"] is False


@pytest.mark.parametrize("method,path", [
    ("POST", "/restart/united_bot"), ("GET", "/api/system"), ("POST", "/api/system/errors_clear"),
    ("GET", "/api/aiops/status"), ("POST", "/api/aiops/pause"), ("GET", "/api/guests"), ("POST", "/api/guests"),
    ("GET", "/api/users"), ("GET", "/api/monitor"), ("POST", "/api/sysnotify"), ("POST", "/api/doctor/fix"),
    ("GET", "/api/metrics"), ("GET", "/api/prometheus"), ("GET", "/api/sync/notes"), ("POST", "/api/qa_cache_clear"),
])
def test_service_endpoints_owner_only(env, method, path):
    st, d = env(X, method, path, {} if method == "POST" else None)
    assert st == 403, f"{method} {path}: гостю ответили {st}"


def test_owner_still_has_service_endpoints(env):
    assert env(O, "GET", "/api/users")[0] == 200
    st, d = env(O, "GET", "/api/sync/notes")
    assert st == 200 and all("гостя" not in n["text"] for n in d)       # десктоп-синк — только заметки владельца


def test_duplicate_copies_attachments_and_is_owner_only(env):
    st, d = env(O, "POST", "/api/notes/1/attach", files={"file": ("a.txt", b"attached", "text/plain")})
    assert d.get("ok"), d
    st, d = env(X, "POST", "/api/notes/1/duplicate")
    assert not d.get("ok")                                         # чужую заметку не скопировать
    st, d = env(O, "POST", "/api/notes/1/duplicate")
    assert d.get("ok"), d
    notes = json.loads((env.tmp / "notes.json").read_text(encoding="utf-8"))
    copy = max(notes, key=lambda n: n["id"])
    assert copy["id"] != 1 and len(copy.get("attachments") or []) == 1   # раньше вложения терялись (shutil)
    aid = copy["attachments"][0]["id"]
    st, d = env(O, "GET", f"/api/notes/{copy['id']}/attach/{aid}")
    assert st == 200 and d == b"attached"


def test_radio_fallback_without_network(env, monkeypatch):
    import httpx
    def boom(self, url, **kw):
        raise httpx.ConnectError("нет сети")
    monkeypatch.setattr(httpx.Client, "get", boom)
    D._RADIO_CACHE.clear()
    st, d = env(X, "GET", "/api/radio?genre=metal")
    assert st == 200 and d["ok"] is False and d["items"] == []      # раньше 500 (log не определён)


def test_no_undefined_names():
    import subprocess
    try:
        import pyflakes  # noqa: F401
    except ImportError:
        pytest.skip("pyflakes не установлен")
    out = subprocess.run([sys.executable, "-m", "pyflakes", D.__file__], capture_output=True, text=True).stdout
    bad = [l for l in out.splitlines() if "undefined name" in l]
    assert not bad, bad

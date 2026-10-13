"""Общие списки в Mini App (/api/shared): через настоящий HTTP-роутинг и гейт.

TestClient (а не прямой вызов функций) — чтобы поймать перехват путей:
/api/shared/items/{id} не должен уходить в /api/shared/{list_id}.
"""
import json
import os
import sys
import tempfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O, M, X = 111, 222, 333


@pytest.fixture
def cl(monkeypatch):
    fd, db = tempfile.mkstemp(suffix=".db"); os.close(fd)
    fd, up = tempfile.mkstemp(suffix=".json"); os.close(fd)
    json.dump({str(O): {"name": "Никита"}, str(M): {"name": "Мама"}, str(X): {"name": "Чужой"}},
              open(up, "w", encoding="utf-8"), ensure_ascii=False)
    monkeypatch.setattr(D, "DB_PATH", db)
    monkeypatch.setattr(D, "_shared_mod", None)
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (O, M, X))
    S = D._shared()
    S.USERS_PATH = __import__("pathlib").Path(up)
    c = TestClient(D.app)

    def call(uid, method, path, body=None):
        h = {"X-Telegram-Init-Data": f"uid:{uid}"} if uid else {}
        r = c.request(method, path, json=body, headers=h)
        return r.status_code, (r.json() if r.headers.get("content-type", "").startswith("application/json") else r.text)
    yield call
    os.unlink(db)
    os.unlink(up)


def _setup(cl):
    st, d = cl(O, "POST", "/api/shared", {"title": "Продукты"})
    lid = d["id"]
    cl(O, "POST", f"/api/shared/{lid}/invite", {"uid": M})
    cl(M, "POST", f"/api/shared/{lid}/respond", {"accept": True})
    return lid


def test_gate_without_initdata(cl):
    assert cl(None, "GET", "/api/shared")[0] == 403


def test_full_flow(cl):
    lid = _setup(cl)
    st, d = cl(M, "GET", "/api/shared")
    assert st == 200 and [l["id"] for l in d["lists"]] == [lid] and d["invites"] == []

    st, d = cl(M, "POST", f"/api/shared/{lid}/items", {"text": "молоко, хлеб"})
    assert st == 200 and len(d["ids"]) == 2
    milk = d["ids"][0]

    # отметка пункта — роут /items/{id}, а не /{list_id}
    st, d = cl(O, "PATCH", f"/api/shared/items/{milk}", {"done": True})
    assert st == 200 and d["ok"] and d["changed"] is True
    st, d = cl(M, "PATCH", f"/api/shared/items/{milk}", {"done": True})
    assert d["changed"] is False                                   # второй тап ничего не снимает

    st, det = cl(M, "GET", f"/api/shared/{lid}")
    assert [i["text"] for i in det["items"]] == ["хлеб", "молоко"] and det["items"][1]["done_by"] == "Никита"

    st, d = cl(M, "GET", f"/api/shared/{lid}?rev={det['rev']}")
    assert d == {"ok": True, "unchanged": True, "rev": det["rev"], "personal_reminder_summary": []}    # опрос без изменений — коротко

    bread = det["items"][0]
    st, d = cl(O, "PATCH", f"/api/shared/items/{bread['id']}", {"text": "хлеб бородинский", "version": bread["version"]})
    assert d["ok"]
    st, d = cl(M, "PATCH", f"/api/shared/items/{bread['id']}", {"text": "батон", "version": bread["version"]})
    assert d["ok"] is False and d["conflict"] is True

    st, d = cl(M, "POST", f"/api/shared/{lid}/clear_done")
    assert d == {"ok": True, "count": 1}
    st, d = cl(M, "DELETE", f"/api/shared/items/{bread['id']}")
    assert st == 200 and d["ok"]
    assert cl(O, "GET", f"/api/shared/{lid}")[1]["items"] == []


def test_stranger_gets_403_everywhere(cl):
    lid = _setup(cl)
    iid = cl(O, "POST", f"/api/shared/{lid}/items", {"text": "молоко"})[1]["ids"][0]
    for method, path, body in [
        ("GET", f"/api/shared/{lid}", None),
        ("POST", f"/api/shared/{lid}/items", {"text": "x"}),
        ("PATCH", f"/api/shared/items/{iid}", {"done": True}),
        ("DELETE", f"/api/shared/items/{iid}", None),
        ("POST", f"/api/shared/{lid}/clear_done", None),
        ("POST", f"/api/shared/{lid}/invite", {"uid": X}),
        ("GET", f"/api/shared/{lid}/invitable", None),
        ("PATCH", f"/api/shared/{lid}", {"title": "мой"}),
        ("DELETE", f"/api/shared/{lid}", None),
    ]:
        st, _ = cl(X, method, path, body)
        assert st == 403, (method, path, st)
    assert cl(O, "GET", f"/api/shared/{lid}")[1]["items"][0]["done"] is False


def test_editor_cannot_manage(cl):
    lid = _setup(cl)
    assert cl(M, "POST", f"/api/shared/{lid}/invite", {"uid": X})[0] == 403
    assert cl(M, "DELETE", f"/api/shared/{lid}")[0] == 403
    assert cl(M, "DELETE", f"/api/shared/{lid}/members/{O}")[0] == 403
    assert cl(M, "PATCH", f"/api/shared/{lid}", {"muted": True})[1]["ok"]      # своё mute — можно


def test_invites_and_leave(cl):
    st, d = cl(O, "POST", "/api/shared", {"title": "Дача", "kind": "todo"})
    lid = d["id"]
    st, d = cl(O, "GET", f"/api/shared/{lid}/invitable")
    assert [p["uid"] for p in d["items"]] == [M, X]
    cl(O, "POST", f"/api/shared/{lid}/invite", {"uid": M})
    st, d = cl(M, "GET", "/api/shared")
    assert d["lists"] == [] and d["invites"][0]["invited_by"] == "Никита"
    assert cl(M, "GET", f"/api/shared/{lid}")[0] == 403                    # до принятия — нет доступа
    assert cl(M, "POST", f"/api/shared/{lid}/respond", {"accept": True})[1]["ok"]
    assert cl(M, "POST", f"/api/shared/{lid}/leave")[1]["ok"]
    assert cl(M, "GET", f"/api/shared/{lid}")[0] == 403
    assert cl(O, "POST", f"/api/shared/{lid}/leave")[1]["ok"] is False     # владелец не выходит


def test_validation(cl):
    assert cl(O, "POST", "/api/shared", {"title": "  "})[1]["ok"] is False
    lid = cl(O, "POST", "/api/shared", {"title": "X"})[1]["id"]
    assert cl(O, "POST", f"/api/shared/{lid}/items", {"text": " , "})[1]["ok"] is False
    assert cl(O, "POST", f"/api/shared/{lid}/invite", {"uid": "abc"})[1]["ok"] is False
    assert cl(O, "POST", f"/api/shared/{lid}/invite", {"uid": 999})[1]["ok"] is False
    assert cl(O, "PATCH", "/api/shared/items/999999", {"done": True})[1]["ok"] is False


def test_archive_and_counts(cl):
    lid = _setup(cl)
    cl(M, "POST", f"/api/shared/{lid}/items", {"text": "a, b"})
    st, d = cl(M, "GET", "/api/counts")
    assert d.get("shared") == 2
    assert cl(O, "DELETE", f"/api/shared/{lid}")[1]["ok"]
    assert cl(M, "GET", "/api/shared")[1]["lists"] == []

"""📚 Словарь (/api/words) и очистка журнала AI-Ops (/api/aiops/clear).

Groq подменяется: _word_explain → фикстура. Проверяем: только владелец,
дубликаты не плодятся, формат words.json совместим с /word в боте.
"""
import json
import os
import sys
import tempfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O, X = D._ADMIN_USER_ID, 333


@pytest.fixture
def cl(monkeypatch, tmp_path):
    wp = tmp_path / "words.json"
    wp.write_text(json.dumps([{"word": "Эфемерный", "definition": "недолгий", "example": "э", "synonyms": [],
                               "added": "2026-01-01"}], ensure_ascii=False), encoding="utf-8")
    monkeypatch.setattr(D, "_WORDS_PATH", str(wp))
    monkeypatch.setattr(D, "_AIOPS_DIR", tmp_path)
    calls = []

    def fake(w):
        calls.append(w)
        return {"definition": f"опр {w}", "example": f"пример {w}", "synonyms": ["a", "b"]}
    monkeypatch.setattr(D, "_word_explain", fake)
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (O, X))
    c = TestClient(D.app)

    def call(uid, method, path, body=None):
        r = c.request(method, path, json=body, headers={"X-Telegram-Init-Data": f"uid:{uid}"})
        return r.status_code, r.json()
    call.path, call.calls, call.dir = wp, calls, tmp_path
    return call


def test_only_owner(cl):
    for m, p, b in [("GET", "/api/words", None), ("POST", "/api/words", {"word": "x"}),
                    ("POST", "/api/words/refresh", {"word": "x"}), ("POST", "/api/words/delete", {"word": "x"}),
                    ("POST", "/api/aiops/clear", {})]:
        st, _ = cl(X, m, p, b)
        assert st == 403, (m, p)
    assert cl.calls == []


def test_list_add_dup_refresh_delete(cl):
    st, d = cl(O, "GET", "/api/words")
    assert st == 200 and [w["word"] for w in d["items"]] == ["Эфемерный"]

    st, d = cl(O, "POST", "/api/words", {"word": "  Апофения  "})
    assert d["ok"] and d["item"]["word"] == "Апофения" and d["item"]["definition"] == "опр Апофения"
    assert d["item"]["added"]
    # дубль (регистр не важен) — ИИ не дёргаем
    st, d = cl(O, "POST", "/api/words", {"word": "эфемерный"})
    assert d["ok"] and d.get("exists") and len(cl.calls) == 1

    raw = json.loads(cl.path.read_text(encoding="utf-8"))
    assert {w["word"] for w in raw} == {"Эфемерный", "Апофения"}
    assert set(raw[1]) == {"word", "definition", "example", "synonyms", "added"}

    st, d = cl(O, "POST", "/api/words/refresh", {"word": "эфемерный"})
    assert d["ok"] and d["item"]["definition"] == "опр эфемерный" and d["item"]["word"] == "Эфемерный"
    st, d = cl(O, "POST", "/api/words/refresh", {"word": "нету"})
    assert not d["ok"]

    st, d = cl(O, "POST", "/api/words/delete", {"word": "АПОФЕНИЯ"})
    assert d["ok"]
    st, d = cl(O, "GET", "/api/words")
    assert [w["word"] for w in d["items"]] == ["Эфемерный"]


def test_bad_word_and_ai_error(cl, monkeypatch):
    assert not cl(O, "POST", "/api/words", {"word": "   "})[1]["ok"]
    assert not cl(O, "POST", "/api/words", {"word": "x" * 61})[1]["ok"]

    def boom(w):
        raise ValueError("Groq недоступен: X")
    monkeypatch.setattr(D, "_word_explain", boom)
    st, d = cl(O, "POST", "/api/words", {"word": "новое"})
    assert st == 200 and not d["ok"] and "Groq" in d["error"]
    assert len(json.loads(cl.path.read_text(encoding="utf-8"))) == 1


def test_aiops_clear(cl):
    f = cl.dir / "reports.jsonl"
    f.write_text('{"ts": 1}\n', encoding="utf-8")
    st, d = cl(O, "POST", "/api/aiops/clear", {})
    assert d["ok"] and not f.exists() and (cl.dir / "reports.cleared.jsonl").exists()
    assert cl(O, "POST", "/api/aiops/clear", {})[1]["ok"]  # повторно — без ошибки


def test_own_definition_add_and_edit(cl):
    # своё определение — ИИ не зовём
    st, d = cl(O, "POST", "/api/words", {"word": "Пиксель-хантинг", "definition": "  подгонка   макета до пикселя ",
                                          "example": "Опять пиксель-хантинг", "synonyms": "дотошность; перфекционизм, ,"})
    assert d["ok"] and d["item"]["own"] is True and cl.calls == []
    assert d["item"]["definition"] == "подгонка макета до пикселя"
    assert d["item"]["synonyms"] == ["дотошность", "перфекционизм"]
    # дубль своим определением → понятная ошибка + запись для правки
    st, d = cl(O, "POST", "/api/words", {"word": "эфемерный", "definition": "моё"})
    assert not d["ok"] and d["exists"] and d["item"]["word"] == "Эфемерный"
    # переписать определение от ИИ своими словами
    st, d = cl(O, "POST", "/api/words/edit", {"word": "эфемерный", "definition": "Мимолётный, на пять минут", "synonyms": ["временный"]})
    assert d["ok"] and d["item"]["own"] and d["item"]["definition"] == "Мимолётный, на пять минут" and d["item"]["word"] == "Эфемерный"
    raw = json.loads(cl.path.read_text(encoding="utf-8"))
    e = next(w for w in raw if w["word"] == "Эфемерный")
    assert e["own"] and e["synonyms"] == ["временный"] and e["added"] == "2026-01-01"   # дата добавления не меняется
    # «🔄 ИИ» заменяет своё и снимает метку
    st, d = cl(O, "POST", "/api/words/refresh", {"word": "Эфемерный"})
    assert d["ok"] and "own" not in d["item"] and d["item"]["definition"] == "опр Эфемерный"


def test_own_definition_validation_and_owner_only(cl):
    assert not cl(O, "POST", "/api/words/edit", {"word": "нет-такого", "definition": "x"})[1]["ok"]
    assert not cl(O, "POST", "/api/words/edit", {"word": "Эфемерный", "definition": "   "})[1]["ok"]
    assert not cl(O, "POST", "/api/words/edit", {"word": "Эфемерный", "definition": "x" * 1001})[1]["ok"]
    st, _ = cl(X, "POST", "/api/words/edit", {"word": "Эфемерный", "definition": "чужое"})
    assert st == 403
    st, _ = cl(X, "POST", "/api/words", {"word": "Чужое", "definition": "чужое"})
    assert st == 403

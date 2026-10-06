"""📚 Словарь (RUDICT v1): значения из Викисловаря (модуль бота ru_dict.py), ИИ — только если в словаре нет,
с пометкой ai; опечатки исправляются; «📖 Сверить все» переводит старые записи на словарь, свои не трогает."""
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O, X = D._ADMIN_USER_ID, 333444
S1 = {"text": "психиатр. навязчивое состояние", "hom": "", "sub": False, "example": "Обсессия чистоты.",
      "example_src": "Иван Тестов, «Книга», 1960", "synonyms": ["навязчивость"]}
DICT = {
    "абсессия": {"found": True, "word": "обсессия", "query": "абсессия", "corrected": True, "source": "Викисловарь",
                 "url": "https://ru.wiktionary.org/wiki/x", "senses": [S1]},
    "обсессия": {"found": True, "word": "обсессия", "query": "обсессия", "corrected": False, "source": "Викисловарь",
                 "url": "https://ru.wiktionary.org/wiki/x", "senses": [S1]},
    "конгломерат": {"found": True, "word": "конгломерат", "query": "конгломерат", "corrected": False,
                    "source": "Викисловарь", "url": "https://ru.wiktionary.org/wiki/k", "senses": [
                        {"text": "книжн. беспорядочная смесь", "hom": "", "sub": False, "example": "", "example_src": "", "synonyms": ["смесь"]},
                        {"text": "геол. горная порода", "hom": "", "sub": False, "example": "", "example_src": "", "synonyms": []}]},
    "кринж": {"found": False, "query": "кринж", "suggestions": []},
    "фывапр": {"found": False, "query": "фывапр", "suggestions": []},
}


@pytest.fixture
def cl(monkeypatch, tmp_path):
    wp = tmp_path / "words.json"
    wp.write_text("[]", encoding="utf-8")
    monkeypatch.setattr(D, "_WORDS_PATH", str(wp))
    monkeypatch.setattr(D, "_RU_DICT_PATH", os.path.join(os.path.realpath("/root/telegram_bot"), "ru_dict.py"))
    monkeypatch.setattr(D, "_word_lookup", lambda w: DICT[w])
    ai_calls = []

    def ai(w):
        ai_calls.append(w)
        if w == "фывапр":
            raise ValueError("такого слова нет")
        return {"definition": "неловкость, стыд (сленг)", "example": "Вот это кринж.", "synonyms": ["испанский стыд"]}
    monkeypatch.setattr(D, "_word_explain_ai", ai)
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (O, X))
    c = TestClient(D.app)

    def call(uid, method, path, body=None):
        r = c.request(method, path, json=body, headers={"X-Telegram-Init-Data": f"uid:{uid}"})
        return r.status_code, r.json()
    call.path, call.ai = wp, ai_calls
    return call


def _words(cl):
    return {w["word"]: w for w in json.loads(cl.path.read_text(encoding="utf-8"))}


def test_add_from_dictionary_with_typo_fixed(cl):
    st, d = cl(O, "POST", "/api/words", {"word": "абсессия"})
    assert d["ok"] and d["corrected_from"] == "абсессия" and d["item"]["word"] == "обсессия"
    w = _words(cl)["обсессия"]
    assert w["definition"] == "психиатр. навязчивое состояние" and w["url"] and w["source"] == "Викисловарь"
    assert w["ai"] is False and w["senses"][0]["example_src"].startswith("Иван") and w["example"] == "Обсессия чистоты."
    assert "абсессия" not in _words(cl) and cl.ai == []
    st, d = cl(O, "POST", "/api/words", {"word": "обсессия"})
    assert d["exists"]


def test_multiple_senses_numbered(cl):
    st, d = cl(O, "POST", "/api/words", {"word": "конгломерат"})
    assert d["item"]["definition"] == "1) книжн. беспорядочная смесь\n2) геол. горная порода"
    assert len(d["item"]["senses"]) == 2


def test_not_in_dictionary_ai_marked_and_nonexistent_rejected(cl):
    st, d = cl(O, "POST", "/api/words", {"word": "кринж"})
    assert d["ok"] and d["item"]["ai"] is True and not d["item"]["url"] and cl.ai == ["кринж"]
    st, d = cl(O, "POST", "/api/words", {"word": "фывапр"})
    assert d == {"ok": False, "error": "такого слова нет"} and "фывапр" not in _words(cl)


def test_refresh_all_moves_old_entries_keeps_own(cl):
    cl.path.write_text(json.dumps([
        {"word": "абсессия", "definition": "старое от ИИ", "example": "выдумка", "synonyms": [], "added": "2026-03-27"},
        {"word": "конгломерат", "definition": "крупная компания", "example": "", "synonyms": [], "added": "2026-03-26"},
        {"word": "кринж", "definition": "x", "added": "2026-03-25"},
        {"word": "фывапр", "definition": "y", "added": "2026-03-25"},
        {"word": "эфемерный", "definition": "моё определение", "own": True, "added": "2026-03-27"}], ensure_ascii=False),
        encoding="utf-8")
    st, d = cl(O, "POST", "/api/words/refresh_all")
    assert d["ok"] and d["dict"] == 2 and d["renamed"] == [["абсессия", "обсессия"]] and d["ai"] == ["кринж"]
    assert d["failed"] == [["фывапр", "такого слова нет"]] and d["own"] == 1
    w = _words(cl)
    assert w["обсессия"]["example"] == "Обсессия чистоты." and "абсессия" not in w
    assert w["конгломерат"]["definition"].startswith("1) книжн.") and w["кринж"]["ai"] is True
    assert w["фывапр"]["definition"] == "y"                                    # ошибка — запись не тронута
    assert w["эфемерный"] == {"word": "эфемерный", "definition": "моё определение", "own": True, "added": "2026-03-27"}


def test_refresh_does_not_rename_onto_existing(cl):
    cl.path.write_text(json.dumps([{"word": "абсессия", "definition": "a"}, {"word": "обсессия", "definition": "b"}],
                                  ensure_ascii=False), encoding="utf-8")
    st, d = cl(O, "POST", "/api/words/refresh", {"word": "абсессия"})
    assert d["ok"] and d["corrected_from"] == "" and set(_words(cl)) == {"абсессия", "обсессия"}


def test_guest_403(cl):
    st, _ = cl(X, "POST", "/api/words/refresh_all")
    assert st == 403 and cl.ai == []


def test_ru_dict_loaded_from_bot_and_errors_swallowed(monkeypatch):
    monkeypatch.setattr(D, "_RU_DICT_PATH", os.path.join(os.path.realpath("/root/telegram_bot"), "ru_dict.py"))
    sys.modules.pop("ru_dict", None)
    m = D._ru_dict()
    assert hasattr(m, "lookup") and hasattr(m, "entry_fields") and D._ru_dict() is m

    def boom(word, proxy=None):
        raise OSError("сеть")
    monkeypatch.setattr(m, "lookup", boom)
    assert D._word_lookup("x") == {"found": False, "suggestions": [], "error": "OSError"}

"""✍️ Правописание: /api/spell — ИИ + Яндекс.Спеллер; нецензурные слова проверяются как обычные."""
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O, X = D._ADMIN_USER_ID, 333


@pytest.fixture
def cl(monkeypatch):
    D._SPELL_CACHE.clear()
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (O, X))
    c = TestClient(D.app)

    def call(uid, text):
        r = c.post("/api/spell", json={"text": text}, headers={"X-Telegram-Init-Data": f"uid:{uid}"})
        return r.status_code, r.json()
    call.llm_calls = []
    return call


def fake(monkeypatch, cl, ya, llm):
    monkeypatch.setattr(D, "_spell_yandex", lambda t: ya)

    def f(t, hint):
        cl.llm_calls.append((t, hint))
        if isinstance(llm, Exception):
            raise llm
        return llm
    monkeypatch.setattr(D, "_spell_llm", f)


def test_obscene_word_correct_even_if_speller_doesnt_know(cl, monkeypatch):
    fake(monkeypatch, cl, [{"word": "пиздец", "s": ["пиз дец"]}],
         {"correct": True, "variants": [], "comment": "", "obscene": True})
    st, d = cl(X, "пиздец")                                         # гостю тоже можно
    assert st == 200 and d["ok"] and d["correct"] and d["obscene"]
    assert d["speller"] == ["пиз дец"] and d["source"] == "ИИ + Яндекс.Спеллер"
    assert cl.llm_calls[0][1] == [{"word": "пиздец", "s": ["пиз дец"]}]    # подсказку Спеллера ИИ получил


def test_obscene_misspelled_gets_variants(cl, monkeypatch):
    fake(monkeypatch, cl, [{"word": "пездец", "s": []}],
         {"correct": False, "variants": [{"word": "пиздец", "note": "нецензурное"}, "пездец", {"word": "пиздец"}],
          "comment": "Корень пизд- пишется через и.", "obscene": True})
    st, d = cl(O, "  пездец ")
    assert d["text"] == "пездец" and not d["correct"] and d["obscene"]
    assert d["variants"] == [{"word": "пиздец", "note": "нецензурное"}]     # без дублей и без самого слова
    assert "через и" in d["comment"]


def test_regular_misspelling_and_paronyms(cl, monkeypatch):
    fake(monkeypatch, cl, [{"word": "превет", "s": ["привет"]}], {"correct": False, "variants": [], "comment": ""})
    d = cl(O, "превет")[1]
    assert not d["correct"] and d["variants"] == [{"word": "привет", "note": ""}]   # пусто у ИИ → варианты Спеллера
    fake(monkeypatch, cl, [], {"correct": True, "variants": [{"word": "x"}], "comment": "компания — фирма; кампания — мероприятие"})
    d = cl(O, "компания")[1]
    assert d["correct"] and d["variants"] == [] and "кампания" in d["comment"]


def test_ai_down_falls_back_to_speller_not_cached(cl, monkeypatch):
    fake(monkeypatch, cl, [{"word": "превет", "s": ["привет", "превед"]}], ValueError("Groq ответил 503"))
    d = cl(O, "превет")[1]
    assert d["ok"] and d["partial"] and not d["correct"] and d["source"] == "Яндекс.Спеллер"
    assert [v["word"] for v in d["variants"]] == ["привет", "превед"] and "нецензурных" in d["comment"]
    assert "превет" not in D._SPELL_CACHE
    fake(monkeypatch, cl, None, ValueError("Groq недоступен: ConnectError"))
    d = cl(O, "слово")[1]
    assert not d["ok"] and "недоступна" in d["error"]


def test_cache(cl, monkeypatch):
    fake(monkeypatch, cl, [], {"correct": True, "variants": [], "comment": ""})
    cl(O, "Привет"); cl(X, "привет")
    assert len(cl.llm_calls) == 1 and cl(O, "ПРИВЕТ")[1].get("cached")


def test_validation(cl, monkeypatch):
    fake(monkeypatch, cl, [], {"correct": True})
    assert cl(O, "   ")[1] == {"ok": False, "error": "Введи слово"}
    assert "до 100" in cl(O, "а" * 101)[1]["error"]
    assert cl(O, "12345 !!")[1]["error"] == "Нужны буквы"
    assert cl.llm_calls == []
    fake(monkeypatch, cl, [], {"variants": []})                    # нет поля correct → ответ ИИ не понят
    d = cl(O, "слово")[1]
    assert d["ok"] and d["partial"]                                 # откат на Спеллер


def test_prompt_allows_obscene():
    p = D._spell_prompt("хуйня", [{"word": "хуйня", "s": ["хвоя"]}])
    assert "«хуйня»" in p and "нецензурное" in p and "без звёздочек" in p and "не отказывайся" in p
    assert "«хуйня» → хвоя" in p and "не доверяй ему слепо" in p
    assert "ошибок не нашёл" in D._spell_prompt("кот", []) and "недоступна" in D._spell_prompt("кот", None)


def test_no_hint_line_and_short_placeholder():
    html = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read()
    assert "Проверяю любые слова" not in html and "sp-hint" not in html      # подпись убрана по просьбе
    assert 'placeholder="Слово или фраза"' in html


def test_meanings_with_examples(cl, monkeypatch):
    """SPELLMEAN v1: «в течение / в течении» — каждое написание с объяснением и примером."""
    fake(monkeypatch, cl, [], {"correct": True, "variants": [], "comment": "", "obscene": False, "meanings": [
        {"word": "в течение", "when": "предлог времени — «на протяжении»", "example": "Отвечу в течение дня."},
        {"word": "в течении", "when": "существительное «течение» — о воде", "example": "В течении реки есть пороги."},
        {"word": "В течение", "when": "дубль", "example": "x"},                   # дубль без учёта регистра
        {"word": "пусто"}, "мусор", {"word": "", "when": "без слова"}]})
    d = cl(O, "в течении")[1]
    assert d["correct"] and [m["word"] for m in d["meanings"]] == ["в течение", "в течении"]
    assert d["meanings"][0] == {"word": "в течение", "when": "предлог времени — «на протяжении»",
                                "example": "Отвечу в течение дня."}


def test_meanings_single_is_dropped_and_variants_deduped(cl, monkeypatch):
    fake(monkeypatch, cl, [], {"correct": True, "variants": [], "comment": "", "meanings": [
        {"word": "привет", "when": "приветствие", "example": "Привет!"}]})
    assert cl(O, "привет")[1]["meanings"] == []                                  # одно написание — не показываем
    D._SPELL_CACHE.clear()
    fake(monkeypatch, cl, [{"word": "втечение", "s": ["в течение"]}], {"correct": False, "comment": "Пишется раздельно.",
         "variants": [{"word": "в течение", "note": "предлог"}, {"word": "в течении", "note": "сущ."}],
         "meanings": [{"word": "в течение", "when": "о времени", "example": "в течение часа"},
                      {"word": "в течении", "when": "о реке", "example": "в течении реки"}]})
    d = cl(O, "втечение")[1]
    assert not d["correct"] and len(d["meanings"]) == 2 and d["variants"] == []   # варианты уже карточками


def test_prompt_asks_for_meanings():
    p = D._spell_prompt("в течении", [])
    assert "meanings" in p and "в течение дня / в течении реки" in p and "example" in p
    assert "также/так же" in p and "компания/кампания" in p


def test_old_answer_without_meanings_ok(cl, monkeypatch):
    fake(monkeypatch, cl, [], {"correct": True, "variants": [], "comment": ""})
    assert cl(O, "кот")[1]["meanings"] == []


def test_meanings_block_in_miniapp():
    h = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read()
    for s in ("📖 Зависит от значения", "class=\"sp-mean\"", "пишется по-разному в зависимости от значения",
              "«в течение дня» / «в течении реки»"):
        assert s in h, s


def test_prompt_compound_conjunctions_and_meanings_scope():
    """«не то чтобы» — без запятой внутри; в meanings — только спорные слова (что бы / чтобы)."""
    p = D._spell_prompt("ну я не то что бы сильно хотел этого", [])
    assert "«не то чтобы»" in p and "запятая НЕ ставится" in p and "Розенталю" in p
    assert "что бы / чтобы, а не «не то, чтобы»" in p and "перепроверь" in p


def test_llm_payload_reasoning_and_fallback(monkeypatch):
    """Groq: reasoning_effort=high; если параметр не принят (400) — тот же запрос без него."""
    import httpx
    sent = []

    class R:
        def __init__(self, code, body):
            self.status_code, self._b, self.text = code, body, str(body)

        def json(self):
            return self._b

    class C:
        def __init__(self, *a, **k): pass
        def __enter__(self): return self
        def __exit__(self, *a): return False

        def post(self, url, headers=None, json=None):
            sent.append(dict(json))
            if "reasoning_effort" in json:
                return R(400, {"error": {"message": "reasoning_effort is not supported"}})
            return R(200, {"choices": [{"message": {"content": '{"correct": true, "variants": []}'}}]})
    monkeypatch.setattr(httpx, "Client", C)
    monkeypatch.setattr(D, "_groq_proxy_url", lambda: None)
    import builtins
    real_open = builtins.open
    monkeypatch.setattr(builtins, "open", lambda f, *a, **k: __import__("io").StringIO("key") if f == D._GROQ_KEY_PATH else real_open(f, *a, **k))
    j = D._spell_llm("кот", [])
    assert j == {"correct": True, "variants": []}
    assert sent[0]["reasoning_effort"] == "high" and sent[0]["max_tokens"] >= 4000
    assert "reasoning_effort" not in sent[1] and len(sent) == 2

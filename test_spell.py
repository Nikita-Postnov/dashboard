"""✍️ Правописание: /api/spell — ИИ + Яндекс.Спеллер; нецензурные слова проверяются как обычные."""
import os
from pathlib import Path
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
    assert "до 500" in cl(O, "а" * 501)[1]["error"]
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
    html = (Path(__file__).with_name("miniapp.html").read_text(encoding="utf-8") + "\n" + Path(__file__).with_name("miniapp_spell.js").read_text(encoding="utf-8"))
    assert "Проверяю любые слова" not in html and "sp-hint" not in html      # подпись убрана по просьбе
    assert 'placeholder="Слово, фраза или предложение"' in html


def test_meanings_with_examples(cl, monkeypatch):
    """SPELLMEAN v1: пара не из готового списка — карточки от ИИ (написание, когда, пример), без мусора и дублей."""
    fake(monkeypatch, cl, [], {"correct": True, "variants": [], "comment": "", "obscene": False, "meanings": [
        {"word": "болотный", "when": "относящийся к болоту", "example": "Болотный кулик."},
        {"word": "болотистый", "when": "покрытый болотами", "example": "Болотистая местность."},
        {"word": "Болотный", "when": "дубль", "example": "x"},                    # дубль без учёта регистра
        {"word": "пусто"}, "мусор", {"word": "", "when": "без слова"}]})
    d = cl(O, "болотный")[1]
    assert d["correct"] and [m["word"] for m in d["meanings"]] == ["болотный", "болотистый"]
    assert d["meanings"][0] == {"word": "болотный", "when": "относящийся к болоту", "example": "Болотный кулик."}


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
    h = (Path(__file__).with_name("miniapp.html").read_text(encoding="utf-8") + "\n" + Path(__file__).with_name("miniapp_spell.js").read_text(encoding="utf-8"))
    for s in ("📖 Зависит от значения", "class=\"sp-mean", "пишется по-разному в зависимости от значения",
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



def test_curated_pairs_override_ai(cl, monkeypatch):
    """SPELLMEAN v3: для частых пар — выверенные карточки, даже если ИИ их не дал или дал с ошибкой."""
    fake(monkeypatch, cl, [], {"correct": True, "variants": [], "comment": "", "meanings": [
        {"word": "в течение", "when": "x", "example": "Отвечу, в течение дня."}, {"word": "в течении", "when": "y", "example": "z"}]})
    d = cl(O, "в течении")[1]
    assert [m["word"] for m in d["meanings"]] == ["в течение", "в течении"]
    assert d["meanings"][0]["example"] == "Отвечу в течение дня."                   # выверенный, а не от ИИ
    for t, words in [("я также приду", ["также", "так же"]), ("Насчёт встречи", ["насчёт", "на счёт"]),
                     ("надень шапку", ["надеть", "одеть"]), ("втечение", ["в течение", "в течении"])]:
        assert [m["word"] for m in D._spell_pairs_for(t)] == words, t
    for t in ("кот", "понадеяться", "одеяло", "чтение"):
        assert D._spell_pairs_for(t) == [], t
    for _, items in D._SPELL_PAIRS:                                                  # каждая пара полная
        assert len(items) >= 2 and all(w and wh and ex for w, wh, ex in items)


def test_curated_pairs_self_consistent():
    """Каждое написание и каждый пример ловятся своей же регуляркой (опечатки в регулярках),
    обычные слова ничего не вызывают, слова в примерах выделяются."""
    import re
    assert len(D._SPELL_PAIRS) >= 50
    for rx, items in D._SPELL_PAIRS:
        for w, wh, ex in items:
            for probe in (w, ex):
                assert re.search(rx, probe.lower().replace("ё", "е")), (w, probe)
    for t in ("кот", "одеяло", "понадеяться", "чтение", "эффект", "экономика", "практика", "платье", "оплата",
              "поставить", "предельно", "представитель", "преступник", "ведро", "поступил", "приступ",
              "преданный", "прибыль", "развалины", "ведь"):
        assert D._spell_pairs_for(t) == [], t
    r = D._spell_pairs_for("я тоже не то что бы против, поэтому вместе пойдём")
    assert [(m["word"], m["g"]) for m in r] == [("тоже", 0), ("то же", 0), ("чтобы", 1), ("что бы", 1)]  # 2 пары по порядку


def test_phrase_fitting_and_pairs_for_real_case(cl, monkeypatch):
    """Живой ИИ вернул только «чтобы» и без карточек — во фразе подставлено, карточки «чтобы / что бы» есть."""
    fake(monkeypatch, cl, [], {"correct": False, "variants": [{"word": "чтобы", "note": "«не то чтобы» — составной союз"}],
                               "comment": "«Чтобы» здесь союз.", "meanings": []})
    d = cl(O, "ну я не то что бы сильно хотел этого")[1]
    assert d["variants"] == [{"word": "ну я не то чтобы сильно хотел этого", "note": "«не то чтобы» — составной союз"}]
    assert [m["word"] for m in d["meanings"]] == ["чтобы", "что бы"]
    f = D._spell_fit_phrase
    assert f("Вобщем всё хорошо", "в общем") == "В общем всё хорошо"
    assert f("я превет тебе говорю", "привет") == "я привет тебе говорю"
    assert f("Мы приехали в течении часа.", "в течение") == "Мы приехали в течение часа."
    assert f("он сказал то же самое", "абракадабра") is None and f("кот", "кит") is None
    assert f("я тоже", "тоже") is None                                               # ничего не меняется — не трогаем


def test_speller_only_also_gets_pairs(cl, monkeypatch):
    fake(monkeypatch, cl, [{"word": "втечении", "s": ["в течении"]}], ValueError("Groq ответил 503"))
    d = cl(O, "втечении")[1]
    assert d["partial"] and [m["word"] for m in d["meanings"]] == ["в течение", "в течении"]


def test_pairs_with_the_actual_error_first(cl, monkeypatch):
    """«я тоже не то что бы против … поэтому» — ошибка в «что бы», её карточки первыми, «тоже» — потом."""
    r = D._spell_pairs_for("я тоже не то что бы против, поэтому", ["я тоже не то чтобы против, поэтому"])
    assert [m["word"] for m in r] == ["чтобы", "что бы", "тоже", "то же"]
    fake(monkeypatch, cl, [], {"correct": False, "variants": [{"word": "чтобы", "note": ""}], "comment": ""})
    d = cl(O, "я тоже не то что бы против")[1]
    assert d["variants"][0]["word"] == "я тоже не то чтобы против" and d["meanings"][0]["word"] == "чтобы"


def test_phrase_keeps_one_whole_variant(cl, monkeypatch):
    """Живой ИИ на «флаг развивается на ветру» дал ещё «флаг развеваются…» и обрывок «развеваться» — оставляем один."""
    fake(monkeypatch, cl, [], {"correct": False, "comment": "", "variants": [
        {"word": "флаг развевается на ветру", "note": "колышется"}, {"word": "флаг развеваются на ветру", "note": ""},
        {"word": "развеваться", "note": ""}]})
    d = cl(O, "флаг развивается на ветру")[1]
    assert d["variants"] == [{"word": "флаг развевается на ветру", "note": "колышется"}]
    assert [m["word"] for m in d["meanings"]] == ["развевается", "развивается"]
    assert "РОВНО ОДИН вариант" in D._spell_prompt("флаг развивается на ветру", [])
    D._SPELL_CACHE.clear()
    fake(monkeypatch, cl, [], {"correct": False, "comment": "", "variants": [{"word": "развеваться", "note": ""}]})
    assert cl(O, "флаг развивается на ветру")[1]["variants"] == []      # только обрывок — лучше без него, карточки есть
    D._SPELL_CACHE.clear()
    fake(monkeypatch, cl, [], {"correct": False, "comment": "", "variants": [{"word": "привет", "note": "a"}, {"word": "превед", "note": "b"}]})
    assert len(cl(O, "превет")[1]["variants"]) == 2                     # одно слово — варианты как раньше


def test_prompt_names_disputed_spots():
    """SPELLMEAN v4: «он пришол во время» — ИИ прямо говорят проверить «во время / вовремя» по смыслу; «ё»."""
    p = D._spell_prompt("он пришол во время", [])
    assert "Спорные места" in p and "«во время» — «вовремя»" in p and "ПО СМЫСЛУ" in p
    assert "«ё»" in p
    assert "Спорные места" not in D._spell_prompt("кот", [])
    assert len(D._spell_pair_hints("я тоже не то что бы против, поэтому вместе зачем потому")) == 4


def test_yo_is_not_an_error(cl, monkeypatch):
    """SPELLYO v1: «И все-таки я прав» — ИИ считал ошибкой отсутствие «ё». Это не ошибка."""
    fake(monkeypatch, cl, [], {"correct": False, "comment": "Нарушено правило написания частицы «всё-таки» через букву ё",
                               "variants": [{"word": "И всё-таки я прав", "note": "частица «всё-таки» пишется через ё"}]})
    d = cl(O, "И все-таки я прав")[1]
    assert d["correct"] and d["variants"] == []
    assert d["comment"] == "Буква «ё» необязательна — можно писать и так: «И всё-таки я прав»."
    D._SPELL_CACHE.clear()
    fake(monkeypatch, cl, [], {"correct": False, "comment": "", "variants": [{"word": "еще", "note": ""}]})
    d = cl(O, "ещё")[1]                                                    # и в обратную сторону
    assert d["correct"] and d["variants"] == []
    D._SPELL_CACHE.clear()
    fake(monkeypatch, cl, [], {"correct": False, "comment": "Безударная гласная.",
                               "variants": [{"word": "всё-таки", "note": ""}, {"word": "он пришёл вовремя", "note": ""}]})
    d = cl(O, "он пришол во время")[1]                                     # настоящая ошибка рядом с «ё» — остаётся
    assert not d["correct"] and d["variants"][0]["word"] == "он пришёл вовремя"
    p = D._spell_prompt("все-таки", [])
    assert "«е» вместо «ё»" in p and "НЕ ошибка" in p


def test_vo_vremya_at_end_is_vovremya(cl, monkeypatch):
    """SPELLRULE v1: живой ИИ на «он пришол во время» дал «он пришел во время» — сервер доправляет «вовремя»."""
    fake(monkeypatch, cl, [], {"correct": False, "comment": "Безударная гласная.",
                               "variants": [{"word": "он пришел во время", "note": ""}]})
    d = cl(O, "он пришол во время")[1]
    assert not d["correct"] and d["variants"][0]["word"] == "он пришел вовремя"
    assert "вовремя" in d["comment"] and "Безударная" in d["comment"]
    D._SPELL_CACHE.clear()
    fake(monkeypatch, cl, [], {"correct": True, "comment": "", "variants": []})
    d = cl(O, "Он пришёл во время.")[1]                                   # ИИ счёл верным — всё равно ошибка
    assert not d["correct"] and d["variants"][0]["word"] == "Он пришёл вовремя."
    D._SPELL_CACHE.clear()
    fake(monkeypatch, cl, [{"word": "пришол", "s": ["пришёл", "пришел"]}], {"correct": True, "comment": "", "variants": []})
    assert cl(O, "он пришол во время")[1]["variants"][0]["word"] == "он пришёл вовремя"   # ИИ промолчал — Спеллер
    for t in ("во время урока мы молчали", "во время", "он пришёл вовремя"):    # тут правило не трогает
        D._SPELL_CACHE.clear()
        d = cl(O, t)[1]
        assert d["correct"], t


def test_correct_phrase_no_meaning_cards(cl, monkeypatch):
    """SPELLCTX v1: «Он пришёл во время грозы» — верно, смысл ясен: без карточек и ⚖️. Слово само по себе — с карточками."""
    fake(monkeypatch, cl, [], {"correct": True, "comment": "", "variants": []})
    d = cl(O, "Он пришёл во время грозы")[1]
    assert d["correct"] and d["meanings"] == []
    for t in ("во время", "также", "в течении"):                             # проверяют само слово
        D._SPELL_CACHE.clear()
        assert len(cl(O, t)[1]["meanings"]) >= 2, t
    D._SPELL_CACHE.clear()
    fake(monkeypatch, cl, [], {"correct": False, "comment": "", "variants": [{"word": "я также приду завтра", "note": ""}]})
    assert [m["word"] for m in cl(O, "я так же приду завтра")[1]["meanings"]] == ["также", "так же"]   # ошибка — карточки есть


def test_cards_only_when_pair_switched_and_minimal_edits(cl, monkeypatch):
    """SPELLCTX v2: «Ты пришёл во время того как чайник вскипел.» — ИИ переписал на «в то время, как»:
    карточки «вовремя / во время» тут не к месту. «что бы → чтобы» — к месту."""
    fake(monkeypatch, cl, [], {"correct": False, "comment": "",
                               "variants": [{"word": "Ты пришёл в то время, как чайник вскипел.", "note": ""}]})
    d = cl(O, "Ты пришёл во время того как чайник вскипел.")[1]
    assert not d["correct"] and d["meanings"] == []
    D._SPELL_CACHE.clear()
    fake(monkeypatch, cl, [], {"correct": False, "comment": "",
                               "variants": [{"word": "Ты пришёл во время того, как чайник вскипел.", "note": "запятая"}]})
    assert cl(O, "Ты пришёл во время того как чайник вскипел.")[1]["meanings"] == []   # пара не менялась
    D._SPELL_CACHE.clear()
    fake(monkeypatch, cl, [], {"correct": False, "comment": "", "variants": [{"word": "я тоже не то чтобы против", "note": ""}]})
    assert [m["word"] for m in cl(O, "я тоже не то что бы против")[1]["meanings"]] == ["чтобы", "что бы"]  # «тоже» не трогали
    D._SPELL_CACHE.clear()
    fake(monkeypatch, cl, [], {"correct": False, "comment": "", "variants": [{"word": "флаг развевается на ветру", "note": ""}]})
    assert [m["word"] for m in cl(O, "флаг развивается на ветру")[1]["meanings"]] == ["развевается", "развивается"]
    p = D._spell_prompt("Ты пришёл во время того как чайник вскипел.", [])
    assert "МИНИМАЛЬНО" in p and "«во время того как»" in p and "лучше: …" in p


def test_result_scrolls_into_view():
    h = (Path(__file__).with_name("miniapp.html").read_text(encoding="utf-8") + "\n" + Path(__file__).with_name("miniapp_spell.js").read_text(encoding="utf-8"))
    assert "SPELLSCROLL v2" in h and "setTimeout(go, kb ? 380 : 0)" in h


def test_ai_meanings_follow_same_switch_rule(cl, monkeypatch):
    """Живой ИИ: запятая исправлена, но свои карточки «во время / вовремя» прислал — их тоже убираем."""
    mm = [{"word": "во время", "when": "предлог", "example": "Во время урока нельзя разговаривать."},
          {"word": "вовремя", "when": "наречие", "example": "Он пришёл вовремя, как и планировалось."}]
    fake(monkeypatch, cl, [], {"correct": False, "comment": "", "meanings": mm,
                               "variants": [{"word": "Ты пришёл во время того, как чайник вскипел.", "note": ""}]})
    assert cl(O, "Ты пришёл во время того как чайник вскипел.")[1]["meanings"] == []
    D._SPELL_CACHE.clear()                                                  # пара не из списка, но сменилась — оставляем
    fake(monkeypatch, cl, [], {"correct": False, "comment": "", "variants": [{"word": "болотистая местность тут", "note": ""}],
                               "meanings": [{"word": "болотный", "when": "о болоте", "example": "Болотный кулик."},
                                            {"word": "болотистая", "when": "с болотами", "example": "Болотистая местность."}]})
    assert len(cl(O, "болотная местность тут")[1]["meanings"]) == 2


def test_compound_conjunction_comma(cl, monkeypatch):
    """SPELLRULE v2: живой ИИ на «Ты пришёл во время того как чайник вскипел.» то ставит запятую, то нет."""
    fake(monkeypatch, cl, [], {"correct": True, "comment": "", "variants": []})
    d = cl(O, "Ты пришёл во время того как чайник вскипел.")[1]
    assert not d["correct"] and d["variants"][0]["word"] == "Ты пришёл во время того, как чайник вскипел."
    assert "Составной союз «во время того как»" in d["comment"]
    for t, want in [("Он ушёл после того как стемнело", "Он ушёл после того, как стемнело"),
                    ("Я позвоню перед тем как выйти", "Я позвоню перед тем, как выйти"),
                    ("Он смотрел телевизор вместо того чтобы учиться", "Он смотрел телевизор вместо того, чтобы учиться"),
                    ("Прошёл год с тех пор как мы виделись", "Прошёл год с тех пор, как мы виделись")]:
        D._SPELL_CACHE.clear()
        assert cl(O, t)[1]["variants"][0]["word"] == want, t
    for t in ("Ты пришёл во время того, как чайник вскипел.", "Ты пришёл, во время того как чайник вскипел.",
              "После того как стемнело, мы ушли", "мы ушли после того"):
        D._SPELL_CACHE.clear()
        assert cl(O, t)[1]["correct"], t                                     # запятая есть / союз в начале / не союз
    D._SPELL_CACHE.clear()                                                   # ИИ нашёл другую ошибку — запятая добавится к его варианту
    fake(monkeypatch, cl, [], {"correct": False, "comment": "Безударная.",
                               "variants": [{"word": "Ты пришёл во время того как чайник вскипел.", "note": ""}]})
    d = cl(O, "Ты пришол во время того как чайник вскипел.")[1]
    assert d["variants"][0]["word"] == "Ты пришёл во время того, как чайник вскипел." and "Безударная." in d["comment"]


def test_conjunction_rewrite_replaced_by_minimal_comma(cl, monkeypatch):
    """Живой ИИ переписал «во время того как» на «в то время, как» — отдаём исходную фразу с одной запятой."""
    fake(monkeypatch, cl, [], {"correct": False, "comment": "",
                               "variants": [{"word": "Ты пришёл в то время, как чайник вскипел.", "note": ""}]})
    d = cl(O, "Ты пришёл во время того как чайник вскипел.")[1]
    assert d["variants"][0]["word"] == "Ты пришёл во время того, как чайник вскипел."


def test_history_single_delete():
    """SPELLHISTDEL v1: у каждой записи в «Недавних» свой ✕, удаляет только её."""
    h = (Path(__file__).with_name("miniapp.html").read_text(encoding="utf-8") + "\n" + Path(__file__).with_name("miniapp_spell.js").read_text(encoding="utf-8"))
    assert "window.spellDelHist" in h and "event.stopPropagation();spellDelHist(" in h and "sp-hist-x" in h

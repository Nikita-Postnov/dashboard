"""Dictionary variants must not become identical unqualified green verdicts."""
import pytest
import dashboard as D
from test_spell import cl, fake, O


@pytest.mark.parametrize('word,status,preferred', [('педрила','slang','педрила'),('пидрила','variant','педрила'),('ПИДРИЛА!','variant','ПЕДРИЛА!'),('пидрилы','variant','педрилы'),('пидрилами','variant','педрилами')])
def test_dictionary_distinguishes_headword_from_variant_even_with_a_stale_ai_cache(cl, monkeypatch, word, status, preferred):
    D._SPELL_CACHE[word.lower()] = {'ok':True,'correct':True,'text':word,'source':'ИИ','variants':[]}
    fake(monkeypatch, cl, None, ValueError('ИИ недоступен'))
    code, result = cl(O, word)
    assert code == 200 and result['correct'] and result['status'] == status
    assert result['preferred'] == preferred and result['obscene']
    assert result['source'] == 'Словарная проверка'
    assert result['dictionary_url'].startswith('https://ru.wiktionary.org/')
    assert cl.llm_calls == []


def test_dictionary_rule_does_not_approve_unrelated_words_or_entire_phrases(cl, monkeypatch):
    fake(monkeypatch, cl, [], {'correct':False,'variants':[{'word':'педрила','note':'Исправление'}]})
    assert D._spell_dictionary_variant('пидрилка') is None
    assert D._spell_dictionary_variant('он пидрила пришол') is None
    cl(O, 'пидрилка')
    assert len(cl.llm_calls) == 1

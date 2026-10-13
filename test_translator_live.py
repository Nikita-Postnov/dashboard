"""Optional checks against the configured real translation provider.

Run on the VPS: NPCORE_TRANSLATOR_LIVE=1 python3 -m pytest -q test_translator_live.py
Three synthetic texts are sent through the normal provider/fallback pipeline.
These checks catch concrete semantic regressions, not every translation error.
"""
import os
import re

import pytest


pytestmark = pytest.mark.skipif(
    os.environ.get("NPCORE_TRANSLATOR_LIVE") != "1",
    reason="Live translation calls require NPCORE_TRANSLATOR_LIVE=1 on the configured VPS",
)


@pytest.mark.parametrize("source,meaning", [
    ("I'm fucking tired of this shit.", r"устал|заебал|надоел|задолбал"),
    ("This is fucking beautiful.", r"красив|прекрас|потряс|восхит|охуенн"),
    ("You're a fucking idiot.", r"идиот|дебил|туп|долбо"),
])
def test_profanity_preserves_meaning_and_grammatical_role(source, meaning):
    import dashboard
    import translator

    data = translator.validate_request({"text": source, "source": "en", "target": "ru"})
    result = dashboard._translator_call(data)
    translated = result["text"]
    assert result["ok"], result
    assert re.search(meaning, translated, re.IGNORECASE), (source, translated)
    profanity = r"\b(?:бля[а-яё]*|за[её]б[а-яё]*|[её]б[а-яё]*|(?:о|до|на)?ху[а-яё]*|хер[а-яё]*|пизд[а-яё]*|долбо[её]б[а-яё]*)\b"
    assert re.search(profanity, translated, re.IGNORECASE), (source, translated)
    if source.startswith("I'm"):
        assert not re.search(r"ебанут|ёбанут|ебнут|сумасшед|безумн", translated, re.IGNORECASE), translated

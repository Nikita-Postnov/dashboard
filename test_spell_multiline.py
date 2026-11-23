from pathlib import Path


def test_spell_multiline():
    html = (Path(__file__).with_name("miniapp.html").read_text(encoding="utf-8") + "\n" + Path(__file__).with_name("miniapp_spell.js").read_text(encoding="utf-8"))
    assert '<textarea id="sp-in" rows="2" maxlength="500"' in html
    assert 'oninput="spellResize(this)"' in html
    assert 'Math.min(200, Math.max(64, el.scrollHeight))' in html
    assert 'spellResize(i); spellCheck();' in html
    assert '<input id="sp-in"' not in html

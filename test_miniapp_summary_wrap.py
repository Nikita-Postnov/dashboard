"""Long summary captions wrap instead of truncating on mobile."""
from pathlib import Path

HTML = Path(__file__).with_name("miniapp.html").read_text(encoding="utf-8")


def _new_css():
    begin = HTML.index("/* Flex-wrap keeps full countdown and exchange-rate previews readable")
    end = HTML.index("/* Keep Today within the Telegram viewport", begin)
    return HTML[begin:end]


def test_exchange_preview_wraps_without_truncation():
    assert '<summary><span class="fx-h">💱 Конвертер валют</span><span id="fx-peek" class="fx-peek"></span></summary>' in HTML
    css = _new_css()
    assert "#npcore-miniapp body #fx-box > summary" in css
    assert "display:flex;flex-wrap:wrap;align-items:center" in css
    assert "max-width:100%;min-width:0;margin-left:0;padding-left:0" in css
    assert "white-space:normal;overflow:visible;text-overflow:clip" in css


def test_countdown_title_and_deadline_wrap_without_ellipsis():
    assert '<span class="cd-h">⏳ Обратный отсчёт</span><span id="cd-peek" class="fx-peek"></span>' in HTML
    assert '<span class="cd-peek-t">' in HTML
    assert '<span class="cd-peek-d">' in HTML
    css = _new_css()
    assert "#npcore-miniapp body #cd-box > summary" in css
    assert "display:flex;flex-wrap:wrap;align-items:baseline" in css
    assert "#npcore-miniapp body #cd-peek .cd-peek-t" in css
    assert "overflow:visible;text-overflow:clip;white-space:normal;overflow-wrap:anywhere" in css
    assert "#npcore-miniapp body #cd-peek .cd-peek-d{flex:0 0 auto;white-space:nowrap;}" in css


def test_existing_countdown_and_currency_controls_unchanged():
    assert "id=\"fx-amount\"" in HTML
    assert "id=\"fx-from\"" in HTML
    assert "id=\"fx-to\"" in HTML
    assert "id=\"cd-list\"" in HTML
    assert "onclick=\"cdForm(0)\"" in HTML
    assert "window.fxUseRates = function (data)" in HTML
    assert "window.cdLoad = function (force)" in HTML

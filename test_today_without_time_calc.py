"""Regression: Today no longer embeds the legacy time calculator."""

from pathlib import Path

ROOT = Path(__file__).resolve().parent


def test_today_time_calculator_removed_without_affecting_main_calculator():
    html = (ROOT / "miniapp.html").read_text(encoding="utf-8")

    # The Today widget, its saved expansion state and callbacks are all removed.
    for legacy in (
        'time-calc-box', 'tc-base', '_tcNow', '_tcCalc', '_tcSetMode',
        '_tcCountdown', 'Калькулятор времени',
    ):
        assert legacy not in html

    # The standalone Calculator tab and neighbouring Today widgets remain.
    assert 'data-tab="calculator"' in html
    assert '📐 Калькулятор' in html
    assert '/miniapp/calculator.js' in html
    assert 'window.NPCalculator?.init()' in html
    assert 'id="quiet-box"' in html
    assert 'id="fx-box"' in html
    assert 'id="cd-box"' in html

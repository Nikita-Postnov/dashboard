# Постнов Никита
# Проверка оформления прогноза.
from pathlib import Path


def test_weather_cards():
    html = Path("miniapp.html").read_text(encoding="utf-8")

    assert 'class="wx-days"' in html
    assert 'class="wx-day"' in html
    assert 'class="wx-symbol ' in html
    assert 'class="wx-max ' in html
    assert 'class="wx-rates" data-today-rates' in html
    assert ".wx-day:first-child" in html

    for kind in ("sunny", "cloudy", "rainy", "snowy", "stormy"):
        assert ".wx-symbol." + kind in html

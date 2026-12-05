"""Browser geometry regression for Android-only compact styles.
Run with: python -m pytest -q test_android_compact_layout.py
Requires Playwright Chromium (or NPCORE_CHROMIUM=/path/to/chromium).
Only synthetic records are rendered; no backend or user data is accessed.
"""
import os
import re
from pathlib import Path

import pytest

playwright = pytest.importorskip("playwright.sync_api")
HTML = Path(__file__).with_name("miniapp.html").read_text(encoding="utf-8")
CSS = "\n".join(re.findall(r"<style(?:\s[^>]*)?>([\s\S]*?)</style>", HTML.split("<body", 1)[0]))
ROW = """
<div class="sh-shop-entry">
  <div class="shop-item">
    <div class="shop-check"></div>
    <div class="shop-text"><span id="record-name">Огнетушитель</span><span class="sh-by">Автор записи</span></div>
    <div class="sh-item-order"><button class="icon-btn sh-item-move" disabled>↑</button><button class="icon-btn sh-item-move">↓</button></div>
    <button class="icon-btn">🔗</button><button class="icon-btn">✎</button><button class="icon-btn del">×</button>
  </div>
  <div class="sh-quantity-controls"><button>−</button><button>1 шт</button><button>+</button></div>
  <div class="sh-images"><button class="sh-photo-add">📷 Фото</button></div>
</div>
"""


@pytest.fixture(scope="module")
def browser():
    with playwright.sync_playwright() as p:
        opts = {"headless": True, "args": ["--no-sandbox"]}
        if os.environ.get("NPCORE_CHROMIUM"):
            opts["executable_path"] = os.environ["NPCORE_CHROMIUM"]
        b = p.chromium.launch(**opts)
        yield b
        b.close()


def render(browser, width, compact):
    page = browser.new_page(viewport={"width": width, "height": 800}, is_mobile=True, has_touch=True, device_scale_factor=2)
    klass = ' class="npcore-android-compact"' if compact else ""
    page.set_content('<!doctype html><html id="npcore-miniapp"'+klass+'><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>'+CSS+'</style></head><body><div id="shared-list">'+ROW+'</div><div class="card" id="generic-card">Карточка <button id="generic-btn">Добавить</button></div></body></html>')
    return page


@pytest.mark.parametrize("width", [320, 360, 390, 412, 480])
def test_shared_title_and_controls_fit(browser, width):
    p = render(browser, width, True)
    try:
        g = p.evaluate("""() => {
            const row=document.querySelector('.shop-item'), r=row.getBoundingClientRect();
            const check=row.querySelector('.shop-check').getBoundingClientRect();
            const name=document.getElementById('record-name');
            const range=document.createRange();range.selectNodeContents(name);
            const title=row.querySelector('.shop-text').getBoundingClientRect();
            const buttons=[...row.querySelectorAll('button')].map(e=>e.getBoundingClientRect().toJSON());
            return {row:r.toJSON(),check:check.toJSON(),title:title.toJSON(),
                textLines:range.getClientRects().length,buttons,
                innerWidth,scrollWidth:document.documentElement.scrollWidth,
                display:getComputedStyle(row).display};
        }""")
        assert g["display"] == "grid"
        assert g["textLines"] == 1, g
        assert g["title"]["left"] >= g["check"]["right"], g
        assert g["scrollWidth"] <= g["innerWidth"] + 1, g
        for i, button in enumerate(g["buttons"]):
            assert button["width"] >= 35 and button["height"] >= 35, g
            assert button["left"] >= g["row"]["left"] and button["right"] <= g["row"]["right"] + .5, g
            assert button["top"] >= g["title"]["bottom"] - .5, g
            for other in g["buttons"][i+1:]:
                assert button["right"] <= other["left"] + .5 or other["right"] <= button["left"] + .5, g
    finally:
        p.close()


def test_general_density_and_telegram_unchanged(browser):
    plain, compact = render(browser, 390, False), render(browser, 390, True)
    try:
        assert plain.locator(".shop-item").evaluate("(e)=>getComputedStyle(e).display") == "flex"
        assert compact.locator(".shop-item").evaluate("(e)=>getComputedStyle(e).display") == "grid"
        for selector in ("#generic-card", "#generic-btn"):
            assert compact.locator(selector).evaluate("(e)=>parseFloat(getComputedStyle(e).paddingLeft)") < plain.locator(selector).evaluate("(e)=>parseFloat(getComputedStyle(e).paddingLeft)")
        assert compact.locator(".sh-shop-entry").bounding_box()["height"] < plain.locator(".sh-shop-entry").bounding_box()["height"]
        assert compact.evaluate("innerWidth") == plain.evaluate("innerWidth")
    finally:
        plain.close(); compact.close()

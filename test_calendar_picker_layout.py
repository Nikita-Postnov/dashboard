"""Offline checks for the common date/time picker, optionally in real Chromium."""
import argparse
from html.parser import HTMLParser
from pathlib import Path
import re
import shutil
import unittest

HTML = Path(__file__).with_name("miniapp.html").read_text(encoding="utf-8")


class Extract(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.tag = None
        self.capture = False
        self.styles = []
        self.script = []
    def handle_starttag(self, tag, attrs):
        if tag in ("style", "script"):
            self.tag = tag
            self.capture = tag == "style" or dict(attrs).get("id") == "np-task-date-wheel-script"
    def handle_endtag(self, tag):
        if tag == self.tag:
            self.tag = None
            self.capture = False
    def handle_data(self, data):
        if self.capture:
            (self.styles if self.tag == "style" else self.script).append(data)


parts = Extract()
parts.feed(HTML)
CSS = "\n".join(parts.styles)
JS = "".join(parts.script)


class PickerLayout(unittest.TestCase):
    def test_day_cells_override_shared_buttons(self):
        self.assertRegex(CSS, r"padding:\s*9px 16px")
        rule = re.search(r"#npcore-miniapp body #np-task-wheel \.np-calendar-grid > button\{([^}]+)\}", CSS)
        self.assertIsNotNone(rule)
        for prop in ("padding:0 !important", "white-space:nowrap !important",
                     "overflow-wrap:normal !important", "word-break:normal !important",
                     "height:38px", "min-height:38px", "line-height:1 !important"):
            self.assertIn(prop, rule[1])
        self.assertIn("repeat(7,minmax(0,1fr))", CSS)

    def test_navigation_and_confirmation(self):
        self.assertIn("grid-template-columns:36px minmax(0,1fr) minmax(0,1fr) 36px", CSS)
        self.assertIn("position:sticky;bottom:0;background:var(--bg)", CSS)
        self.assertIn("max-height:calc(100dvh - 24px)", CSS)
        self.assertIn("lists[0].focus({preventScroll:true})", JS)
        self.assertIn("heading.parentElement.scrollTop=0", JS)
        self.assertIn("field.dispatchEvent(new Event('change',{bubbles:true}))", JS)


def browser_check():
    from playwright.sync_api import sync_playwright
    exe = next((p for p in ("/usr/lib/chromium/chromium", shutil.which("chromium"),
                             shutil.which("chromium-browser"), shutil.which("google-chrome"))
                if p and Path(p).is_file()), None)
    if not exe:
        raise RuntimeError("Chromium is not installed")
    fixture = ('<!doctype html><html id="npcore-miniapp"><head><meta charset="utf-8">'
               '<meta name="viewport" content="width=device-width,initial-scale=1">'
               '<style>' + CSS + '</style></head><body>'
               '<input id="synthetic" type="datetime-local" required value="2026-08-15T19:37">'
               '<input id="time-only" type="time" value="00:59">'
               '<input id="date-only" type="date" value="2026-08-15">'
               '<input id="bounded" type="time" min="09:00" max="18:00" value="12:30">'
               '<input id="rem-datetime" type="hidden" value="2026-08-15T19:37">'
               '<button type="button" data-np-datetime-trigger="rem-datetime">Напоминание</button>'
               '<script>' + JS + '</script></body></html>')
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=exe, args=[
            "--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking"])
        try:
            for width, height in ((320, 640), (360, 720), (390, 844)):
                context = browser.new_context(viewport={"width": width, "height": height}, is_mobile=True, has_touch=True)
                context.route("**/*", lambda route: route.abort())
                try:
                    page = context.new_page()
                    page.set_content(fixture, wait_until="domcontentloaded", timeout=10000)
                    field = page.locator("#synthetic")
                    field.dispatch_event("click")
                    panel = page.locator("#np-task-wheel .np-wheel-panel")
                    panel.wait_for(state="visible", timeout=5000)
                    result = panel.evaluate("""el => {
                      const buttons=[...el.querySelectorAll('.np-calendar-grid button')];
                      const footer=el.querySelector('.np-wheel-actions');
                      const pr=el.getBoundingClientRect(), fr=footer.getBoundingClientRect();
                      return {count:buttons.length, top:el.scrollTop,
                        fits:pr.top>=0 && pr.bottom<=innerHeight+1 && pr.right<=innerWidth+1,
                        footer:fr.top>=pr.top && fr.bottom<=pr.bottom+1,
                        days:buttons.every(b=>{
                          const c=getComputedStyle(b), r=b.getBoundingClientRect();
                          const range=document.createRange();range.selectNodeContents(b);
                          const t=range.getBoundingClientRect();
                          return c.whiteSpace==='nowrap' && c.paddingLeft==='0px' &&
                            c.paddingRight==='0px' && r.height===38 &&
                            t.width<=r.width+1 && t.height<=r.height+1;
                        })};
                    }""")
                    assert result == {"count":31,"top":0,"fits":True,"footer":True,"days":True}, result
                    assert panel.get_by_role("textbox", name="Ввести часы").input_value() == "19"
                    assert panel.get_by_role("textbox", name="Ввести минуты").input_value() == "37"
                    panel.locator('button[data-day="27"]').click(timeout=5000)
                    panel.get_by_role("button", name="Выбрать", exact=True).click(timeout=5000)
                    assert field.input_value() == "2026-08-27T19:37"
                    assert page.locator("#np-task-wheel").is_hidden()
                    print(f"BROWSER_OK={width}x{height}", flush=True)
                finally:
                    context.close()
            context = browser.new_context(viewport={"width": 1280, "height": 800})
            context.route("**/*", lambda route: route.abort())
            try:
                page = context.new_page()
                page.set_content(fixture, wait_until="domcontentloaded")
                field = page.locator("#synthetic")
                panel = page.locator("#np-task-wheel")
                hours = panel.get_by_role("textbox", name="Ввести часы")
                minutes = panel.get_by_role("textbox", name="Ввести минуты")
                wheel = panel.get_by_role("listbox", name="Минуты")
                confirm = panel.get_by_role("button", name="Выбрать", exact=True)
                field.evaluate("""el => {
                    window.changes=[];
                    for(const type of ['input','change'])el.addEventListener(type,()=>window.changes.push(type));
                }""")
                field.dispatch_event("click")
                assert hours.input_value() == "19" and minutes.input_value() == "37"
                # Desktop opens in compact mode; explicitly expand the wheel
                # before testing physical mouse-wheel interaction.
                assert wheel.is_hidden()
                panel.get_by_role("button", name="Показать прокрутку").click()
                wheel.wait_for(state="visible", timeout=5000)
                wheel.hover(timeout=5000)
                page.mouse.wheel(0, 1440)
                page.wait_for_function("document.querySelector('[aria-label=\"Ввести минуты\"]').value === '38'")
                page.wait_for_timeout(120)
                page.mouse.wheel(0, -1800)
                page.wait_for_function("document.querySelector('[aria-label=\"Ввести минуты\"]').value === '37'")
                hours.fill("8")
                minutes.fill("05")
                confirm.click()
                assert field.input_value() == "2026-08-15T08:05"
                assert page.evaluate("window.changes") == ["input", "change"]
                field.dispatch_event("click")
                hours.fill("24")
                confirm.click()
                assert panel.is_visible() and hours.get_attribute("aria-invalid") == "true"
                assert field.input_value() == "2026-08-15T08:05"
                hours.fill("23")
                minutes.fill("60")
                confirm.click()
                assert panel.is_visible() and minutes.get_attribute("aria-invalid") == "true"
                minutes.fill("")
                confirm.click()
                assert panel.is_visible()
                minutes.fill("59")
                minutes.press("Enter")
                assert field.input_value() == "2026-08-15T23:59"
                field.dispatch_event("click")
                hours.fill("1")
                minutes.fill("2")
                minutes.press("Escape")
                assert field.input_value() == "2026-08-15T23:59" and panel.is_hidden()
                field.dispatch_event("click")
                assert hours.input_value() == "23" and minutes.input_value() == "59"
                panel.get_by_role("button", name="Отмена").click()
                time_only = page.locator("#time-only")
                time_only.dispatch_event("click")
                assert panel.locator(".np-task-calendar").is_hidden()
                assert hours.input_value() == "00" and minutes.input_value() == "59"
                minutes.press("ArrowUp")
                assert minutes.input_value() == "59"
                hours.press("ArrowDown")
                assert hours.input_value() == "00"
                hours.fill("09")
                minutes.fill("15")
                confirm.click()
                assert time_only.input_value() == "09:15"
                date_only = page.locator("#date-only")
                date_only.dispatch_event("click")
                assert panel.locator(".np-wheel-columns").is_hidden()
                panel.locator('button[data-day="27"]').click()
                confirm.click()
                assert date_only.input_value() == "2026-08-27"
                bounded = page.locator("#bounded")
                bounded.dispatch_event("click")
                hours.fill("20")
                confirm.click()
                assert panel.is_visible() and bounded.input_value() == "12:30"
                hours.fill("17")
                confirm.click()
                assert bounded.input_value() == "17:30"
                page.get_by_role("button", name="Напоминание", exact=True).click()
                hours.fill("11")
                minutes.fill("42")
                confirm.click()
                assert page.locator("#rem-datetime").input_value() == "2026-08-15T11:42"
                print("DESKTOP_PRECISE_TIME_OK", flush=True)
            finally:
                context.close()
        finally:
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", action="store_true")
    args = parser.parse_args()
    result = unittest.main(argv=[__file__], exit=False).result
    if not result.wasSuccessful():
        raise SystemExit(1)
    if args.browser:
        browser_check()

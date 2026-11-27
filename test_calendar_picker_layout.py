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
        self.assertIn("padding:9px 16px !important", CSS)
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
                             shutil.which("chromium-browser")) if p and Path(p).is_file()), None)
    if not exe:
        raise RuntimeError("Chromium is not installed")
    fixture = ('<!doctype html><html id="npcore-miniapp"><head><meta charset="utf-8">'
               '<meta name="viewport" content="width=device-width,initial-scale=1">'
               '<style>' + CSS + '</style></head><body>'
               '<input id="synthetic" type="datetime-local" required value="2026-08-15T19:37">'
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
                    panel.locator('button[data-day="27"]').click(timeout=5000)
                    panel.get_by_role("button", name="Выбрать", exact=True).click(timeout=5000)
                    assert field.input_value() == "2026-08-27T19:37"
                    assert page.locator("#np-task-wheel").is_hidden()
                    print(f"BROWSER_OK={width}x{height}", flush=True)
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

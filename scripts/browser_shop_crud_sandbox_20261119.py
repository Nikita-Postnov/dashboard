#!/usr/bin/env python3
"""Offline Chromium UI CRUD audit: actual MiniApp shop forms, synthetic API only.

No requests reach the VPS, Internet, bot, or production database. Every browser
request is either served from source files, routed to an in-memory test API, or
aborted. The test never calls a live MiniApp API. Use a disposable browser profile.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import traceback
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect

ORIGIN = "http://miniapp.qa.invalid"
SDK = r"""
(() => {
  // PrivateNetwork has no real NIC: simulate the browser's "online" flag,
  // while Playwright routes continue to intercept 100% of requests.
  Object.defineProperty(navigator, "onLine", {configurable:true,get(){return true;}});
  const zero = () => ({top:0,bottom:0,left:0,right:0});
  const button = {show(){},hide(){},enable(){},disable(){},onClick(){},offClick(){},
    setText(){},setParams(){},showProgress(){},hideProgress(){}};
  const webApp = {
    initData:"qa-owner",
    initDataUnsafe:{user:{id:507121583,first_name:"QA",language_code:"ru"}},
    version:"8.0",platform:"android",colorScheme:"light",themeParams:{},
    isExpanded:true,isFullscreen:false,isActive:true,
    viewportHeight:844,viewportStableHeight:844,
    safeAreaInset:zero(),contentSafeAreaInset:zero(),
    BackButton:{...button},MainButton:{...button},SecondaryButton:{...button},
    SettingsButton:{...button},HapticFeedback:{impactOccurred(){},notificationOccurred(){},selectionChanged(){}},
    ready(){},expand(){},close(){},enableClosingConfirmation(){},
    disableClosingConfirmation(){},setHeaderColor(){},setBackgroundColor(){},
    setBottomBarColor(){},onEvent(){},offEvent(){},openLink(){},openTelegramLink(){},
    showAlert(m,cb){if(cb)cb();},showConfirm(m,cb){if(cb)cb(false);},
    showPopup(p,cb){if(cb)cb("cancel");},requestFullscreen(){},
    CloudStorage:{getItem(k,cb){if(cb)cb(null,null);},setItem(k,v,cb){if(cb)cb(null,true);}},
  };
  window.Telegram={WebApp:webApp};
  window._tgInitData="qa-owner";
})();
"""

SCRIPTS = {
    "/miniapp/workspace.js": "miniapp_workspace.js",
    "/miniapp/records.js": "miniapp_records.js",
    "/miniapp/shared-images.js": "miniapp_shared_images.js",
    "/miniapp/today-shared-widget.js": "miniapp_today_shared_widget.js",
    "/miniapp/calculator.js": "miniapp_calculator.js",
    "/miniapp/voice-silence.js": "miniapp_voice_silence.js",
    "/miniapp/record-edit.js": "miniapp_record_edit.js",
    "/miniapp/resilience.js": "miniapp_resilience.js",
    "/miniapp/overview.js": "miniapp_overview.js",
    "/miniapp/productivity.js": "miniapp_productivity.js",
    "/miniapp/next.js": "miniapp_next.js",
}

class FakeShoppingAPI:
    def __init__(self):
        self.items = []
        self.next_id = 1
        self.calls = []
        self.denied = []
        self.receipts = {}

    def request(self, method, path, request):
        payload = None
        try:
            if request.post_data:
                payload = json.loads(request.post_data)
        except (ValueError, TypeError):
            return 400, {"ok": False, "error": "Invalid JSON"}
        transport = path
        token = None
        base = None
        if path in ("/api/workspace/create", "/api/workspace/update"):
            if method != "POST" or not isinstance(payload, dict):
                return 422, {"ok": False, "error": "Invalid workspace envelope"}
            token = payload.get("request_id")
            base = payload.get("base")
            method = (payload.get("method") if path.endswith("/update") else "POST")
            path = payload.get("path")
            payload = payload.get("body")
            if not isinstance(path, str) or not isinstance(payload, dict):
                return 422, {"ok": False, "error": "Invalid workspace target"}
            if path.startswith("/api/shop"):
                if not isinstance(token, str) or not re.fullmatch(r"[a-f0-9]{32}", token):
                    return 422, {"ok": False, "error": "Invalid idempotency key"}
                if token in self.receipts:
                    return 200, dict(self.receipts[token])
        if not (path == "/api/shop" or re.fullmatch(r"/api/shop/\d+", path or "")):
            self.denied.append(str(method) + " " + str(path))
            return 404, {"ok": False, "error": "This endpoint is not part of the isolated test"}
        self.calls.append({"method": method, "path": path, "payload": payload, "transport": transport})
        if transport == "/api/workspace/update" and re.fullmatch(r"/api/shop/\d+", path):
            item_id = int(path.split("/")[-1])
            original = next((x for x in self.items if x["id"] == item_id), None)
            if original is None:
                return 404, {"ok": False, "error": "not found"}
            if not isinstance(base, dict) or "text" not in base:
                return 422, {"ok": False, "error": "Missing update baseline"}
            if any(original.get(k) != v for k,v in base.items()):
                return 409, {"ok": False, "review": True, "error": "Conflict"}
        if path == "/api/shop" and method == "GET":
            active = [x for x in self.items if not x["done"]]
            done = [x for x in self.items if x["done"]]
            return 200, {"ok": True, "items": active+done,
                         "active": len(active), "done": len(done)}
        if path == "/api/shop" and method == "POST":
            value = str((payload or {}).get("text") or "").strip()
            if not value:
                return 200, {"ok": False, "error": "empty text"}
            identifier = self.next_id
            self.next_id += 1
            self.items.append({"id": identifier, "text": value, "done": False,
                               "user_id": 507121583})
            result = {"ok": True, "id": identifier}
            if token:
                self.receipts[token] = dict(result)
            return 200, result
        match = re.fullmatch(r"/api/shop/(\d+)", path)
        if match:
            identifier = int(match.group(1))
            item = next((x for x in self.items if x["id"] == identifier), None)
            if item is None:
                return 200, {"ok": False, "error": "not found"}
            if method == "PATCH":
                if payload and "text" in payload:
                    value = str(payload["text"]).strip()
                    if not value:
                        return 200, {"ok": False, "error": "empty text"}
                    item["text"] = value
                else:
                    item["done"] = not item["done"]
                result = {"ok": True, "done": item["done"]}
                if token:
                    self.receipts[token] = dict(result)
                return 200, result
            if method == "DELETE":
                self.items = [x for x in self.items if x["id"] != identifier]
                return 200, {"ok": True}
        return 405, {"ok": False, "error": "method not allowed"}

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    source = Path(args.source).resolve()
    out = Path(args.out).resolve()
    shots = out / "screenshots"
    shots.mkdir(parents=True, exist_ok=True)

    if not (source / "miniapp.html").is_file():
        raise RuntimeError("miniapp.html is not present in isolated source")
    for target in SCRIPTS.values():
        if not (source / target).is_file():
            raise RuntimeError("Required local JS module missing: "+target)

    fake = FakeShoppingAPI()
    browser_errors = []
    warnings = []
    phases = []
    result = {
        "scope": "Shopping tab, real browser form and JavaScript, simulated backend",
        "network": "fully intercepted; no live APIs or external websites",
        "phases": phases,
        "requests": fake.calls,
        "blocked_api": fake.denied,
        "missing_resources": [],
        "page_errors": browser_errors,
        "browser_navigator_online": None,
        "warnings": warnings,
        "browser_context": {"fake_workspace_preferences": True,
                            "fake_user_preferences": True},
        "passed": False,
    }

    def route_handler(route):
        req = route.request
        parsed = urlsplit(req.url)
        path = parsed.path
        if (parsed.scheme+"://"+parsed.netloc) != ORIGIN:
            route.abort()
            return
        if path == "/miniapp" and req.method == "GET":
            route.fulfill(status=200, body=(source / "miniapp.html").read_bytes(),
                          content_type="text/html; charset=utf-8")
            return
        if path == "/telegram-web-app.js":
            route.fulfill(status=200, body="/* synthetic SDK injected via init_script */",
                          content_type="application/javascript")
            return
        if path in SCRIPTS:
            route.fulfill(status=200, body=(source / SCRIPTS[path]).read_bytes(),
                          content_type="application/javascript; charset=utf-8")
            return
        if path == "/miniapp/version":
            route.fulfill(status=200, body=json.dumps({"v":"qa-snapshot"}),
                          content_type="application/json")
            return
        if path.startswith("/api/"):
            if path == "/api/workspace/preferences" and req.method == "GET":
                # The real workspace module expects a fully typed preferences
                # envelope. A generic {"ok": true} crashes applyToday().
                route.fulfill(status=200,
                              body=json.dumps({
                                  "ok": True,
                                  "today": {"order": [], "hidden": [], "compact": False},
                                  "version": "qa-isolated-snapshot",
                              }),
                              content_type="application/json",
                              headers={"Cache-Control": "no-store"})
                return
            if path == "/api/ui_prefs" and req.method == "GET":
                route.fulfill(status=200,
                              body=json.dumps({
                                  "ok": True, "tab_order": [], "details": {},
                                  "fx": {}, "vault": {}, "personal": {},
                              }),
                              content_type="application/json",
                              headers={"Cache-Control": "no-store"})
                return
            if path.startswith("/api/shop") or path in ("/api/workspace/create", "/api/workspace/update"):
                status, payload = fake.request(req.method, path, req)
                route.fulfill(status=status, body=json.dumps(payload, ensure_ascii=False),
                              content_type="application/json",
                              headers={"Cache-Control":"no-store"})
                return
            # All other app APIs are isolated: allow read-only empty responses
            # to keep unrelated UI sections from causing real requests.
            if req.method != "GET":
                fake.denied.append(req.method+" "+path)
                route.fulfill(status=403, body='{"ok":false,"error":"Blocked by sandbox"}',
                              content_type="application/json")
                return
            route.fulfill(status=200,
                          body='{"ok":true,"items":[],"pages":[],"lists":[],"invites":[],"tab_order":[],"details":{}}',
                          content_type="application/json")
            return
        if path.endswith((".js", ".css", ".svg", ".png", ".webp", ".ico", ".woff2")):
            if len(result["missing_resources"]) < 50:
                result["missing_resources"].append(path)
            route.fulfill(status=404, body="")
            return
        route.fulfill(status=404, body="")

    def checkpoint(page, label):
        filename = shots / (f"{len(phases)+1:02d}_{label}.png")
        page.screenshot(path=str(filename), full_page=False)
        phases.append({"phase":label,"status":"PASS","screenshot":str(filename)})

    def open_shop(page):
        expect(page.locator("#np-next-menu-button")).to_be_visible(timeout=12000)
        page.locator("#np-next-menu-button").click()
        expect(page.locator('.tab[data-tab="shop"]')).to_be_visible(timeout=6000)
        page.locator('.tab[data-tab="shop"]').click()
        expect(page.locator("#shop-in")).to_be_visible(timeout=12000)
        actual_tab = page.evaluate("document.body.dataset.npView || ''")
        assert actual_tab == "shop", "Expected shop tab, got "+repr(actual_tab)

    p = None
    try:
        p = sync_playwright().start()
        browser = p.chromium.launch(
            headless=True, executable_path="/usr/bin/chromium",
            args=["--no-sandbox","--disable-dev-shm-usage",
                  "--disable-background-networking", "--no-first-run",
                  "--host-resolver-rules=MAP * ~NOTFOUND"],
        )
        context = browser.new_context(
            viewport={"width":390,"height":844}, is_mobile=True,
            has_touch=True, device_scale_factor=1,
            locale="ru-RU", service_workers="block",
        )
        context.add_init_script(SDK)
        context.route("**/*", route_handler)
        page = context.new_page()
        page.on("pageerror", lambda error: browser_errors.append(str(error)[:1200]))
        page.set_default_timeout(10000)
        page.goto(ORIGIN+"/miniapp", wait_until="domcontentloaded", timeout=30000)
        open_shop(page)
        result["browser_navigator_online"] = page.evaluate("navigator.onLine")
        assert result["browser_navigator_online"] is True, "Test browser is in offline mode"
        checkpoint(page, "opened")

        page.locator("#shop-in").fill("QA тестовый товар")
        page.locator("#shop-list .shop-add button").click()
        expect(page.locator("#shop-1 .shop-text")).to_have_text("QA тестовый товар")
        assert fake.items == [{"id":1,"text":"QA тестовый товар","done":False,
                               "user_id":507121583}], fake.items
        checkpoint(page, "created")

        page.locator('#shop-1 button[title="Изменить покупку"]').click()
        expect(page.locator("#shop-edit-overlay")).to_have_class(re.compile("show"))
        page.locator("#shop-edit-text").fill("QA товар изменён")
        page.locator("#shop-edit-save").click()
        expect(page.locator("#shop-1 .shop-text")).to_have_text("QA товар изменён")
        assert fake.items[0]["text"] == "QA товар изменён"
        checkpoint(page, "edited")

        page.reload(wait_until="domcontentloaded", timeout=30000)
        open_shop(page)
        expect(page.locator("#shop-1 .shop-text")).to_have_text("QA товар изменён")
        checkpoint(page, "persisted_after_reload")

        page.locator("#shop-1 .shop-check").click()
        expect(page.locator("#shop-1")).to_have_class(re.compile("done"))
        assert fake.items[0]["done"] is True
        checkpoint(page, "marked_done")

        page.locator("#shop-1 button.del").click()
        expect(page.locator("#shop-1")).to_have_count(0)
        assert fake.items == [], fake.items
        checkpoint(page, "deleted")

        methods = [(x["method"], x["path"]) for x in fake.calls]
        assert ("POST","/api/shop") in methods, methods
        assert ("PATCH","/api/shop/1") in methods, methods
        assert ("DELETE","/api/shop/1") in methods, methods
        assert len([x for x in fake.calls if x["method"]=="PATCH"]) >= 2, methods
        assert any(x["transport"]=="/api/workspace/create" for x in fake.calls), fake.calls
        assert any(x["transport"]=="/api/workspace/update" for x in fake.calls), fake.calls
        if browser_errors:
            warnings.append("Browser JavaScript reported errors; inspect page_errors")
        result["passed"] = True
        context.close()
        browser.close()
    except Exception as exc:
        if "page" in locals() and not page.is_closed():
            try:
                page.screenshot(path=str(shots/"failure.png"), full_page=False, timeout=5000)
                result["failure_html"] = str(out/"failure.html")
                (out/"failure.html").write_text(page.content()[:1000000],encoding="utf-8")
                result["current_tab"] = page.evaluate("document.body.dataset.npView || ''")
            except Exception as snapshot_error:
                warnings.append("Could not capture failure state: "+str(snapshot_error)[:200])
        result["error"] = type(exc).__name__+": "+str(exc)
        result["traceback"] = traceback.format_exc(limit=8)
        print(result["traceback"],file=sys.stderr)
    finally:
        if p is not None:
            try:
                p.stop()
            except Exception:
                pass
        (out/"report.json").write_text(
            json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
        print("UI_SHOP="+("PASS" if result["passed"] else "FAIL"))
        print("PHASES="+str(len(phases)))
        print("API_CALLS="+str(len(fake.calls)))
        print("ONLINE_EMULATED="+str(result["browser_navigator_online"]))
        print("PAGE_ERRORS="+json.dumps(browser_errors[:4], ensure_ascii=False))
        print("WARNINGS="+json.dumps(warnings[:4], ensure_ascii=False))
        print("CURRENT_TAB="+str(result.get("current_tab", "")))
        print("SCREENSHOTS="+str(shots))
        print("REPORT="+str(out/"report.json"))
        if result.get("error"):
            print("ERROR="+result["error"])
    return 0 if result["passed"] else 1

if __name__ == "__main__":
    sys.exit(main())

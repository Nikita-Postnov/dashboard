#!/usr/bin/env python3
"""Chromium subscription UI audit with a fully intercepted in-memory backend.

Uses real source HTML and JS; no HTTP request reaches production or the Internet.
Run alongside browser_shop_crud_sandbox_20261119.py in an isolated source archive.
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

from browser_shop_crud_sandbox_20261119 import ORIGIN, SDK, SCRIPTS


class FakeSubscriptions:
    def __init__(self):
        self.items = []
        self.calls = []
        self.denied = []
        self.next_id = 1
        self.receipts = {}

    def handle(self, method, path, raw):
        try:
            body = json.loads(raw) if raw else {}
        except (ValueError, TypeError):
            return 400, {"ok": False, "error": "Invalid JSON"}
        transport = path
        if path == "/api/workspace/create":
            if method != "POST" or body.get("path") != "/api/subs":
                self.denied.append(method + " " + path)
                return 422, {"ok": False, "error": "Invalid workspace create"}
            token = body.get("request_id")
            if not isinstance(token, str) or not re.fullmatch(r"[a-f0-9]{32}", token):
                return 422, {"ok": False, "error": "Invalid request_id"}
            if token in self.receipts:
                return 200, dict(self.receipts[token])
            method, path, body = "POST", "/api/subs", body.get("body")
        else:
            token = None

        if not isinstance(body, dict):
            return 422, {"ok": False, "error": "Invalid body"}
        self.calls.append({"method": method, "path": path,
                           "transport": transport, "body": dict(body)})
        if path == "/api/subs" and method == "GET":
            active = [i for i in self.items if i["status"] == "active"]
            return 200, {"ok": True,
                         "items": self.items[:],
                         "active": len(active),
                         "next": None,
                         "upcoming_days": 30,
                         "upcoming_label": "0 ₽"}
        if path == "/api/subs" and method == "POST":
            name = str(body.get("name", "")).strip()
            try:
                amount = float(body.get("amount"))
            except (ValueError, TypeError):
                return 200, {"ok": False, "error": "Invalid amount"}
            if not name or amount <= 0:
                return 200, {"ok": False, "error": "Invalid subscription"}
            identifier = self.next_id
            self.next_id += 1
            item = {
                "id": identifier,
                "name": name,
                "amount": amount,
                "amount_label": f"{amount:g} ₽",
                "currency": body.get("currency", "RUB"),
                "period": body.get("period", "month"),
                "period_label": "каждый месяц",
                "anchor_day": int(body.get("anchor_day") or 15),
                "anchor_month": int(body.get("anchor_month") or 11),
                "remind_before": int(body.get("remind_before") or 2),
                "next_charge": body.get("next_charge") or "",
                "next_label": "15 декабря 2026",
                "days_left": 25,
                "status": "active",
            }
            self.items.append(item)
            result = {"ok": True, "id": identifier}
            if token:
                self.receipts[token] = dict(result)
            return 200, result

        found = re.fullmatch(r"/api/subs/(\d+)(/action)?", path)
        if not found:
            self.denied.append(method + " " + str(path))
            return 404, {"ok": False, "error": "Not part of isolated subscriptions API"}
        identifier = int(found.group(1))
        item = next((i for i in self.items if i["id"] == identifier), None)
        if item is None:
            return 404, {"ok": False, "error": "Not found"}

        if found.group(2) and method == "POST":
            action = body.get("action")
            if action == "pause":
                item["status"] = "paused"
            elif action == "resume":
                item["status"] = "active"
            elif action == "cancel":
                item["status"] = "cancelled"
            elif action == "paid":
                pass
            else:
                return 422, {"ok": False, "error": "Invalid action"}
            return 200, {"ok": True, "next_label": item["next_label"]}

        if not found.group(2) and method == "PATCH":
            for field in ("name", "amount", "remind_before", "next_charge"):
                if field in body:
                    item[field] = body[field]
            if "amount" in body:
                item["amount"] = float(body["amount"])
                item["amount_label"] = f"{item['amount']:g} ₽"
            return 200, {"ok": True}

        if not found.group(2) and method == "DELETE":
            self.items = [i for i in self.items if i["id"] != identifier]
            return 200, {"ok": True}
        return 405, {"ok": False, "error": "Method not allowed"}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--out", required=True)
    options = parser.parse_args()

    source = Path(options.source).resolve()
    out = Path(options.out).resolve()
    screenshots = out / "screenshots"
    screenshots.mkdir(parents=True, exist_ok=True)

    for name in ("miniapp.html", *SCRIPTS.values()):
        if not (source / name).is_file():
            raise RuntimeError("Source file missing: " + name)

    fake = FakeSubscriptions()
    phases = []
    errors = []
    warnings = []
    result = {
        "scope": "Subscriptions tab: create, update, reload, pause, resume, delete",
        "backend": "in-memory fixture, never a production request",
        "passed": False,
        "phases": phases,
        "requests": fake.calls,
        "blocked_requests": fake.denied,
        "page_errors": errors,
        "warnings": warnings,
        "online_emulated": None,
    }

    def handler(route):
        request = route.request
        u = urlsplit(request.url)
        path = u.path
        if u.scheme + "://" + u.netloc != ORIGIN:
            route.abort()
            return
        if path == "/miniapp" and request.method == "GET":
            route.fulfill(status=200, body=(source / "miniapp.html").read_bytes(),
                          content_type="text/html; charset=utf-8")
            return
        if path == "/telegram-web-app.js":
            route.fulfill(status=200, body="/* QA Telegram SDK injected */",
                          content_type="application/javascript")
            return
        if path in SCRIPTS:
            route.fulfill(status=200, body=(source / SCRIPTS[path]).read_bytes(),
                          content_type="application/javascript; charset=utf-8")
            return
        if path == "/miniapp/version":
            route.fulfill(status=200, body='{"v":"qa-isolated"}',
                          content_type="application/json")
            return
        if path.startswith("/api/"):
            if path == "/api/workspace/preferences" and request.method == "GET":
                payload = {"ok":True,"today":{"order":[],"hidden":[],"compact":False},
                           "version":"qa-isolated"}
                route.fulfill(status=200, body=json.dumps(payload),
                              content_type="application/json")
                return
            if path == "/api/ui_prefs" and request.method == "GET":
                payload = {"ok":True,"tab_order":[],"details":{},
                           "fx":{},"vault":{},"personal":{}}
                route.fulfill(status=200, body=json.dumps(payload),
                              content_type="application/json")
                return
            if path.startswith("/api/subs") or path == "/api/workspace/create":
                status, payload = fake.handle(request.method, path, request.post_data)
                route.fulfill(status=status,
                              body=json.dumps(payload, ensure_ascii=False),
                              content_type="application/json",
                              headers={"Cache-Control":"no-store"})
                return
            if request.method == "GET":
                route.fulfill(status=200,
                              body='{"ok":true,"items":[],"lists":[],"pages":[],"tab_order":[],"details":{}}',
                              content_type="application/json")
            else:
                fake.denied.append(request.method + " " + path)
                route.fulfill(status=403, body='{"ok":false,"error":"QA sandbox blocked"}',
                              content_type="application/json")
            return
        route.fulfill(status=404, body="")

    def checkpoint(page, name):
        image_path = screenshots / f"{len(phases)+1:02d}_{name}.png"
        page.screenshot(path=str(image_path), full_page=False)
        phases.append({"phase":name,"screenshot":str(image_path),"status":"PASS"})

    def open_subs(page):
        expect(page.locator("#np-next-menu-button")).to_be_visible(timeout=12000)
        page.locator("#np-next-menu-button").click()
        expect(page.locator('.tab[data-tab="subs"]')).to_be_visible(timeout=6000)
        page.locator('.tab[data-tab="subs"]').click()
        expect(page.locator("#subs-list .subs-sum button")).to_be_visible(timeout=12000)
        assert page.evaluate("document.body.dataset.npView") == "subs"

    def ensure_card_open(page, identifier=1):
        card = page.locator(f"#subs-{identifier}")
        expect(card).to_be_visible()
        if "open" not in (card.get_attribute("class") or "").split():
            card.locator(".subs-row").click()
        expect(card.locator(".subs-acts")).to_be_visible()

    browser_playwright = None
    try:
        browser_playwright = sync_playwright().start()
        chromium = browser_playwright.chromium.launch(
            headless=True,
            executable_path="/usr/bin/chromium",
            args=["--no-sandbox","--disable-dev-shm-usage",
                  "--disable-background-networking","--no-first-run",
                  "--host-resolver-rules=MAP * ~NOTFOUND"],
        )
        context = chromium.new_context(viewport={"width":390,"height":844},
                                       is_mobile=True, has_touch=True,
                                       device_scale_factor=1, locale="ru-RU",
                                       service_workers="block")
        context.add_init_script(SDK)
        context.route("**/*", handler)
        page = context.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)[:1200]))
        page.on("dialog", lambda dialog: dialog.accept())
        page.set_default_timeout(10000)
        page.goto(ORIGIN+"/miniapp",wait_until="domcontentloaded",timeout=30000)
        open_subs(page)
        result["online_emulated"] = page.evaluate("navigator.onLine")
        assert result["online_emulated"] is True
        checkpoint(page, "opened")

        page.locator("#subs-list .subs-sum button").click()
        expect(page.locator("#subs-overlay")).to_have_class(re.compile("show"))
        page.locator("#subs-f-name").fill("QA подписка")
        page.locator("#subs-f-amount").fill("399")
        page.locator("#subs-f-day").fill("15")
        page.locator("#subs-f-save").click()
        expect(page.locator("#subs-1 .subs-name")).to_have_text("QA подписка",timeout=12000)
        assert fake.items[0]["name"] == "QA подписка"
        checkpoint(page, "created")

        ensure_card_open(page)
        page.locator("#subs-1 .subs-acts").get_by_role("button",name="Изменить").click()
        expect(page.locator("#subs-overlay")).to_have_class(re.compile("show"))
        page.locator("#subs-f-name").fill("QA подписка изменена")
        page.locator("#subs-f-amount").fill("499")
        page.locator("#subs-f-save").click()
        expect(page.locator("#subs-1 .subs-name")).to_have_text("QA подписка изменена")
        assert fake.items[0]["name"] == "QA подписка изменена"
        assert fake.items[0]["amount"] == 499.0
        checkpoint(page, "edited")

        page.reload(wait_until="domcontentloaded",timeout=30000)
        open_subs(page)
        expect(page.locator("#subs-1 .subs-name")).to_have_text("QA подписка изменена")
        checkpoint(page, "persisted_after_reload")

        ensure_card_open(page)
        page.locator("#subs-1 .subs-acts").get_by_role("button",name="Пауза").click()
        expect(page.locator("#subs-1")).to_have_class(re.compile("paused"))
        assert fake.items[0]["status"] == "paused"
        checkpoint(page, "paused")

        ensure_card_open(page)
        page.locator("#subs-1 .subs-acts").get_by_role("button",name="Возобновить").click()
        expect(page.locator("#subs-1")).not_to_have_class(re.compile("paused"))
        assert fake.items[0]["status"] == "active"
        checkpoint(page, "resumed")

        ensure_card_open(page)
        page.locator("#subs-1 .subs-acts button").last.click()
        expect(page.locator("#subs-1")).to_have_count(0)
        assert fake.items == []
        checkpoint(page, "deleted")

        methods = [(x["transport"],x["method"],x["path"]) for x in fake.calls]
        assert ("/api/workspace/create","POST","/api/subs") in methods, methods
        assert ("/api/subs/1","PATCH","/api/subs/1") in methods, methods
        assert ("/api/subs/1","DELETE","/api/subs/1") in methods, methods
        actions = [x["body"].get("action") for x in fake.calls
                   if x["path"].endswith("/action")]
        assert "pause" in actions and "resume" in actions, actions
        if errors:
            warnings.append("Browser JavaScript errors occurred")
        result["passed"] = True
        context.close()
        chromium.close()
    except Exception as exc:
        if "page" in locals() and not page.is_closed():
            try:
                page.screenshot(path=str(screenshots/"failure.png"),
                                full_page=False,timeout=5000)
                (out/"failure.html").write_text(page.content()[:1000000],
                                                encoding="utf-8")
                result["current_tab"] = page.evaluate(
                    "document.body.dataset.npView || ''")
            except Exception as capture_exc:
                warnings.append("Capture failed: "+str(capture_exc)[:300])
        result["error"] = type(exc).__name__+": "+str(exc)
        result["traceback"] = traceback.format_exc(limit=8)
        print(result["traceback"],file=sys.stderr)
    finally:
        if browser_playwright is not None:
            try:
                browser_playwright.stop()
            except Exception:
                pass
        (out/"report.json").write_text(json.dumps(result,
            ensure_ascii=False,indent=2),encoding="utf-8")
        print("UI_SUBS="+("PASS" if result["passed"] else "FAIL"))
        print("PHASES="+str(len(phases)))
        print("API_CALLS="+str(len(fake.calls)))
        print("PAGE_ERRORS="+json.dumps(errors[:5],ensure_ascii=False))
        print("WARNINGS="+json.dumps(warnings[:5],ensure_ascii=False))
        print("REPORT="+str(out/"report.json"))
        if result.get("error"):
            print("ERROR="+result["error"])
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())

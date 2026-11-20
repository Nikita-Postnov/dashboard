#!/usr/bin/env python3
"""Offline Chromium form lifecycle: subscriptions, meters, colleagues.

Every browser request is intercepted by Playwright. Chromium runs in an OS
network namespace and all state is held in Python memory. This intentionally
tests UI integration, not production storage.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import traceback
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from browser_shop_crud_sandbox_20261119 import ORIGIN, SDK, SCRIPTS


class FakeAPI:
    def __init__(self):
        self.subs = []
        self.meters = []
        self.colleagues = []
        self.next_id = {"subs":1,"meters":1,"colleagues":1}
        self.calls = []
        self.denied = []
        self.receipts = {}
        self.kinds = [{"id":"cold","title":"Холодная вода","emoji":"💧","unit":"м³"}]

    def handle(self, request):
        path = urlsplit(request.url).path
        method = request.method
        body = {}
        if request.post_data:
            try:
                body = json.loads(request.post_data)
            except (ValueError,TypeError):
                return 400,{"ok":False,"error":"invalid JSON"}
        if not isinstance(body,dict):
            body = {}
        transport = path
        token = None
        if path == "/api/workspace/create" and method == "POST":
            token = body.get("request_id")
            target = body.get("path")
            data = body.get("body")
            if (target not in ("/api/subs", "/api/meters") or
                    not isinstance(data,dict) or
                    not isinstance(token,str) or
                    not re.fullmatch(r"[0-9a-f]{32}",token)):
                return 422,{"ok":False,"error":"Invalid synthetic workspace create envelope"}
            if token in self.receipts:
                return 200,dict(self.receipts[token])
            path = target
            body = data
        self.calls.append({"method":method,"path":path,"transport":transport,"body":body})
        if path == "/api/subs" and method=="GET":
            return 200,{"ok":True,"items":[dict(x) for x in self.subs],
                        "active":sum(x["status"]=="active" for x in self.subs),
                        "next":None,"upcoming_days":30,"upcoming_label":"0 ₽"}
        if path == "/api/subs" and method=="POST":
            if not body.get("name") or not body.get("amount"):
                return 422,{"ok":False,"error":"missing required fields"}
            identifier=self.next_id["subs"]
            self.next_id["subs"]+=1
            self.subs.append({
                "id":identifier,"name":body["name"],"amount":str(body["amount"]),
                "amount_label":str(body["amount"])+" ₽","currency":body.get("currency","RUB"),
                "period":body.get("period","month"),"period_label":"каждый месяц",
                "remind_before":int(body.get("remind_before") or 2),
                "days_left":30,"next_label":"20 декабря",
                "next_charge":"2026-12-20","status":"active",
                "anchor_day":body.get("anchor_day") or 20,
                "anchor_month":body.get("anchor_month") or 12,
            })
            result={"ok":True,"id":identifier}
            if token: self.receipts[token]=dict(result)
            return 200,result
        subscription=re.fullmatch(r"/api/subs/(\d+)(?:/(action))?",path)
        if subscription:
            item=next((x for x in self.subs if x["id"]==int(subscription[1])),None)
            if not item:
                return 404,{"ok":False,"error":"not found"}
            if method=="PATCH" and not subscription[2]:
                for field in ("name","amount","remind_before","next_charge"):
                    if field in body:
                        item[field]=body[field]
                item["amount_label"]=str(item["amount"])+" ₽"
                return 200,{"ok":True}
            if method=="POST" and subscription[2]=="action":
                action=body.get("action")
                if action not in ("pause","resume","paid","cancel"):
                    return 422,{"ok":False,"error":"invalid action"}
                item["status"]={"pause":"paused","resume":"active","paid":"active",
                                "cancel":"cancelled"}[action]
                return 200,{"ok":True,"next_label":item["next_label"]}
            if method=="DELETE" and not subscription[2]:
                self.subs=[x for x in self.subs if x["id"]!=item["id"]]
                return 200,{"ok":True}
        if path=="/api/meters" and method=="GET":
            return 200,{
                "ok":True,"meters":[dict(x) for x in self.meters],
                "kinds":self.kinds,"prefs":{"day":0,"hhmm":"10:00"},
                "due":False,"today":"2026-11-20","copy_text":"",
            }
        if path=="/api/meters" and method=="POST":
            if body.get("kind") not in [x["id"] for x in self.kinds]:
                return 422,{"ok":False,"error":"unknown kind"}
            identifier=self.next_id["meters"];self.next_id["meters"]+=1
            self.meters.append({
                "id":identifier,"name":body.get("name") or "Холодная вода",
                "kind":body["kind"],"emoji":"💧",
                "unit":body.get("unit") or "м³",
                "tariff":str(body.get("tariff") or "0"),
                "last":None,"history":[],"done_this_month":False,
            })
            result={"ok":True,"id":identifier}
            if token: self.receipts[token]=dict(result)
            return 200,result
        meter=re.fullmatch(r"/api/meters/(\d+)",path)
        if meter:
            item=next((x for x in self.meters if x["id"]==int(meter[1])),None)
            if not item:
                return 404,{"ok":False,"error":"missing meter"}
            if method=="PATCH":
                for field in ("name","unit","kind","tariff"):
                    if field in body:item[field]=body[field]
                return 200,{"ok":True}
            if method=="DELETE":
                self.meters=[x for x in self.meters if x["id"]!=item["id"]]
                return 200,{"ok":True}
        if path=="/api/meters/readings" and method=="POST":
            items=body.get("items",[])
            if not items:
                return 422,{"ok":False,"error":"no readings"}
            for value in items:
                meter=next((x for x in self.meters if x["id"]==value.get("meter_id")),None)
                if not meter:
                    return 422,{"ok":False,"error":"meter not found"}
                v=str(value.get("value",""))
                meter["last"]={"day":body.get("day","2026-11-20"),
                               "value_label":v}
                meter["history"].append({"id":1,"day":body.get("day","2026-11-20"),
                                         "value_label":v,"usage_label":""})
                meter["done_this_month"]=True
            return 200,{"ok":True}
        if path=="/api/colleagues" and method=="GET":
            return 200,{"ok":True,"items":[dict(x) for x in self.colleagues]}
        if path=="/api/colleagues" and method=="POST":
            if not body.get("name") or not re.fullmatch(r"[0-9a-f]{32}",str(body.get("request_id",""))):
                return 422,{"ok":False,"error":"name and request_id are required"}
            identifier=self.next_id["colleagues"];self.next_id["colleagues"]+=1
            self.colleagues.append({
                "id":identifier,"version":1,
                **{k:str(body.get(k,"")) for k in ("name","position","contact","notes")}
            })
            return 200,{"ok":True,"id":identifier}
        colleague=re.fullmatch(r"/api/colleagues/(\d+)",path)
        if colleague:
            item=next((x for x in self.colleagues if x["id"]==int(colleague[1])),None)
            if not item:
                return 404,{"ok":False,"error":"unknown colleague"}
            if method=="PUT":
                if body.get("version")!=item["version"]:
                    return 409,{"ok":False,"conflict":True,"error":"version conflict"}
                for field in ("name","position","contact","notes"):
                    if field in body:item[field]=str(body[field])
                item["version"]+=1
                return 200,{"ok":True,"version":item["version"]}
            if method=="DELETE":
                self.colleagues=[x for x in self.colleagues if x["id"]!=item["id"]]
                return 200,{"ok":True}
        self.denied.append(method+" "+path)
        return 403,{"ok":False,"error":"Request blocked by isolated test"}


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--source",required=True)
    parser.add_argument("--out",required=True)
    args=parser.parse_args()
    source=Path(args.source).resolve()
    out=Path(args.out).resolve()
    shots=out/"screenshots";shots.mkdir(parents=True,exist_ok=True)
    for name in ("miniapp.html",*SCRIPTS.values()):
        assert (source/name).is_file(),f"Isolated source missing: {name}"

    api=FakeAPI()
    phases=[]
    browser_errors=[]
    missing=[]
    report={
        "passed":False,"phases":phases,"requests":api.calls,
        "denied":api.denied,"page_errors":browser_errors,
        "missing_resources":missing,
        "network":"PrivateNetwork and fully intercepted Playwright HTTP",
        "scope":"Subs, meters, colleagues UI forms with synthetic backends",
    }

    def route_handler(route):
        request=route.request
        parsed=urlsplit(request.url)
        path=parsed.path
        if parsed.scheme+"://"+parsed.netloc != ORIGIN:
            route.abort();return
        if path=="/miniapp" and request.method=="GET":
            route.fulfill(status=200,body=(source/"miniapp.html").read_bytes(),
                          content_type="text/html; charset=utf-8");return
        if path=="/telegram-web-app.js":
            route.fulfill(status=200,body="/* SDK installed via init_script */",
                          content_type="application/javascript");return
        if path in SCRIPTS:
            route.fulfill(status=200,body=(source/SCRIPTS[path]).read_bytes(),
                          content_type="application/javascript");return
        if path=="/miniapp/version":
            route.fulfill(status=200,body='{"v":"qa-snapshot"}',
                          content_type="application/json");return
        if path.startswith("/api/"):
            if path=="/api/workspace/preferences":
                payload={"ok":True,"today":{"order":[],"hidden":[],"compact":False},
                         "version":"qa-snapshot"}
                route.fulfill(status=200,body=json.dumps(payload),
                              content_type="application/json");return
            if path=="/api/ui_prefs":
                payload={"ok":True,"tab_order":[],"details":{},"personal":{},"fx":{},"vault":{}}
                route.fulfill(status=200,body=json.dumps(payload),
                              content_type="application/json");return
            if path=="/api/workspace/create" or path=="/api/subs" or path.startswith("/api/subs/") or path=="/api/meters" or path.startswith("/api/meters/") or path=="/api/colleagues" or path.startswith("/api/colleagues/"):
                code,payload=api.handle(request)
                route.fulfill(status=code,body=json.dumps(payload,ensure_ascii=False),
                              content_type="application/json",
                              headers={"Cache-Control":"no-store"});return
            if request.method!="GET":
                api.denied.append(request.method+" "+path)
                route.fulfill(status=403,
                              body='{"ok":false,"error":"Sandbox denied this mutation"}',
                              content_type="application/json");return
            route.fulfill(status=200,
                          body='{"ok":true,"items":[],"notes":[],"todos":[],"lists":[],"pages":[],"details":{}}',
                          content_type="application/json");return
        if len(missing)<60:missing.append(path)
        route.fulfill(status=404,body="")

    def shot(page,tab,stage):
        filename=shots/f"{len(phases)+1:02d}_{tab}_{stage}.png"
        page.screenshot(path=str(filename),full_page=False,timeout=7000)
        phases.append({"tab":tab,"step":stage,"screenshot":str(filename)})

    def go(page,tab):
        expect(page.locator("#np-next-menu-button")).to_be_visible(timeout=13000)
        page.locator("#np-next-menu-button").click()
        entry=page.locator(f'.tab[data-tab="{tab}"]')
        expect(entry).to_be_visible(timeout=8000)
        entry.click()
        assert page.evaluate("document.body.dataset.npView")==tab

    def ensure_subs_open(page):
        element=page.locator("#subs-1")
        expect(element).to_be_visible()
        if "open" not in (element.get_attribute("class") or "").split():
            element.locator(".subs-row").click()
        expect(element).to_have_class(re.compile(r"\\bopen\\b"))

    def subs(page):
        go(page,"subs")
        expect(page.locator("#subs-list .subs-sum")).to_be_visible(timeout=11000)
        shot(page,"subs","opened")
        page.locator("#subs-list .subs-sum button").click()
        expect(page.locator("#subs-overlay")).to_have_class(re.compile("show"))
        page.locator("#subs-f-name").fill("QA Подписка")
        page.locator("#subs-f-amount").fill("299")
        page.locator("#subs-f-save").click()
        expect(page.locator("#subs-1 .subs-name")).to_have_text("QA Подписка")
        assert api.subs[0]["amount"]=="299"
        shot(page,"subs","created")
        ensure_subs_open(page)
        page.locator("#subs-1 button:has-text('Изменить')").click()
        expect(page.locator("#subs-overlay")).to_have_class(re.compile("show"))
        page.locator("#subs-f-name").fill("QA Подписка изменена")
        page.locator("#subs-f-amount").fill("399")
        page.locator("#subs-f-save").click()
        expect(page.locator("#subs-1 .subs-name")).to_have_text("QA Подписка изменена")
        assert api.subs[0]["amount"]=="399"
        shot(page,"subs","edited")
        page.reload(wait_until="domcontentloaded")
        go(page,"subs")
        expect(page.locator("#subs-1 .subs-name")).to_have_text("QA Подписка изменена")
        shot(page,"subs","persisted_after_reload")
        ensure_subs_open(page)
        page.locator("#subs-1 button:has-text('Пауза')").click()
        expect(page.locator("#subs-1")).to_have_class(re.compile("paused"))
        assert api.subs[0]["status"]=="paused"
        shot(page,"subs","paused")
        ensure_subs_open(page)
        page.locator("#subs-1 button:has-text('🗑')").click()
        expect(page.locator("#subs-1")).to_have_count(0)
        assert not api.subs
        shot(page,"subs","deleted")

    def meters(page):
        go(page,"meters")
        expect(page.locator("#meters-list .mtr-empty")).to_be_visible(timeout=11000)
        shot(page,"meters","opened")
        page.locator("#meters-list button:has-text('Другой')").click()
        expect(page.locator("#mtr-add-overlay")).to_have_class(re.compile("show"))
        page.locator("#mtr-a-name").fill("QA Счётчик")
        page.locator("#mtr-a-init").fill("0")
        page.locator("#mtr-add-overlay button:has-text('Сохранить')").click()
        expect(page.locator("#mtr-1 .mtr-h")).to_contain_text("QA Счётчик")
        assert api.meters[0]["name"]=="QA Счётчик"
        shot(page,"meters","created")
        page.locator("#mtr-1 .mtr-h").click()
        page.locator("#mtr-1 button:has-text('Изменить')").click()
        expect(page.locator("#mtr-add-overlay")).to_have_class(re.compile("show"))
        page.locator("#mtr-a-name").fill("QA Счётчик изменён")
        page.locator("#mtr-add-overlay button:has-text('Сохранить')").click()
        expect(page.locator("#mtr-1 .mtr-h")).to_contain_text("QA Счётчик изменён")
        shot(page,"meters","edited")
        page.locator("#meters-list button:has-text('Внести показания')").click()
        expect(page.locator("#mtr-overlay")).to_have_class(re.compile("show"))
        page.locator("#mtr-r-1").fill("18")
        page.locator("#mtr-overlay button:has-text('Сохранить')").click()
        expect(page.locator("#mtr-1 .mtr-h")).to_contain_text("18")
        assert api.meters[0]["last"]["value_label"]=="18"
        shot(page,"meters","reading_saved")
        page.reload(wait_until="domcontentloaded")
        go(page,"meters")
        expect(page.locator("#mtr-1 .mtr-h")).to_contain_text("QA Счётчик изменён")
        shot(page,"meters","persisted_after_reload")
        page.locator("#mtr-1 .mtr-h").click()
        page.locator("#mtr-1 button:has-text('Удалить счётчик')").click()
        expect(page.locator("#mtr-1")).to_have_count(0)
        assert not api.meters
        shot(page,"meters","deleted")

    def colleagues(page):
        go(page,"colleagues")
        expect(page.locator("#colleagues-list button:has-text('Добавить коллегу')")).to_be_visible(timeout=11000)
        shot(page,"colleagues","opened")
        page.locator("#colleagues-list button:has-text('Добавить коллегу')").click()
        expect(page.locator("#colleagues-sheet")).to_be_visible()
        page.locator("#colleague-name").fill("QA Коллега")
        page.locator("#colleague-position").fill("Тестировщик")
        page.locator('#colleagues-sheet button:has-text("Сохранить")').click()
        expect(page.locator("#colleagues-list .workspace-card")).to_contain_text("QA Коллега")
        assert api.colleagues[0]["name"]=="QA Коллега"
        shot(page,"colleagues","created")
        page.locator("#colleagues-list .workspace-card button:has-text('Изменить')").click()
        expect(page.locator("#colleagues-sheet")).to_be_visible()
        page.locator("#colleague-position").fill("QA-инженер")
        page.locator('#colleagues-sheet button:has-text("Сохранить")').click()
        expect(page.locator("#colleagues-list .workspace-card")).to_contain_text("QA-инженер")
        assert api.colleagues[0]["version"]==2
        shot(page,"colleagues","edited")
        page.reload(wait_until="domcontentloaded")
        go(page,"colleagues")
        expect(page.locator("#colleagues-list .workspace-card")).to_contain_text("QA-инженер")
        shot(page,"colleagues","persisted_after_reload")
        page.locator("#colleagues-search").fill("несуществующее имя")
        expect(page.locator("#colleagues-list .workspace-card")).to_be_hidden()
        page.locator("#colleagues-search").fill("QA Коллега")
        expect(page.locator("#colleagues-list .workspace-card")).to_be_visible()
        shot(page,"colleagues","search")
        page.locator("#colleagues-list .workspace-card button:has-text('Удалить')").click()
        expect(page.locator("#colleagues-list .workspace-card")).to_have_count(0)
        assert not api.colleagues
        shot(page,"colleagues","deleted")

    pw=None
    try:
        pw=sync_playwright().start()
        browser=pw.chromium.launch(
            headless=True,executable_path="/usr/bin/chromium",
            args=["--no-sandbox","--disable-dev-shm-usage",
                  "--disable-background-networking","--no-first-run",
                  "--host-resolver-rules=MAP * ~NOTFOUND"])
        context=browser.new_context(
            viewport={"width":390,"height":844},is_mobile=True,has_touch=True,
            locale="ru-RU",service_workers="block")
        context.add_init_script(SDK)
        context.route("**/*",route_handler)
        page=context.new_page()
        page.set_default_timeout(11000)
        page.on("pageerror",lambda e:browser_errors.append(str(e)[:1500]))
        page.on("dialog",lambda d:d.accept())
        page.goto(ORIGIN+"/miniapp",wait_until="domcontentloaded",timeout=30000)
        assert page.evaluate("navigator.onLine") is True,"Online simulation not active"
        subs(page)
        meters(page)
        colleagues(page)
        assert len(phases)==18,phases
        for prefix in ("/api/subs","/api/meters","/api/colleagues"):
            calls=[x for x in api.calls if x["path"]==prefix or x["path"].startswith(prefix+"/")]
            create_transport = ("/api/workspace/create" if prefix != "/api/colleagues"
                                else "/api/colleagues")
            assert any(x["method"]=="POST" and x["path"]==prefix and
                       x["transport"]==create_transport for x in calls),(prefix,calls)
            assert any(x["method"] in ("PATCH","PUT") for x in calls),(prefix,calls)
            assert any(x["method"]=="DELETE" for x in calls),(prefix,calls)
        assert any(x["path"]=="/api/meters/readings" and x["method"]=="POST" for x in api.calls)
        assert not browser_errors,browser_errors
        report["passed"]=True
        context.close();browser.close()
    except Exception as error:
        report["error"]=type(error).__name__+": "+str(error)
        report["traceback"]=traceback.format_exc(limit=8)
        if "page" in locals() and not page.is_closed():
            try:
                page.screenshot(path=str(shots/"failure.png"),full_page=False,timeout=6000)
                (out/"failure.html").write_text(page.content()[:1000000],encoding="utf-8")
            except Exception as snapshot_error:
                report["snapshot_error"]=str(snapshot_error)
        print(report["traceback"],file=sys.stderr)
    finally:
        if pw is not None:
            try:pw.stop()
            except Exception:pass
        (out/"report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2),
                                      encoding="utf-8")
        print("UI_SUBS_METERS_COLLEAGUES="+("PASS" if report["passed"] else "FAIL"))
        print("PHASES="+str(len(phases)))
        print("API_CALLS="+str(len(api.calls)))
        print("PAGE_ERRORS="+json.dumps(browser_errors[:4],ensure_ascii=False))
        print("SCREENSHOTS="+str(shots))
        if report.get("error"):print("ERROR="+report["error"])
    return 0 if report["passed"] else 1

if __name__=="__main__":
    raise SystemExit(main())

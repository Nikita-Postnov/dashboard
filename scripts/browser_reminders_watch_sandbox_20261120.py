#!/usr/bin/env python3
"""Offline real-Chromium CRUD: Reminders and Web Watch.

Uses original HTML/JS, synthetic JSON responses and fully blocked external
network. Confirms UI behavior only; does not trigger real Telegram reminders,
monitor external websites, or use production storage.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
import traceback
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from browser_shop_crud_sandbox_20261119 import ORIGIN, SDK, SCRIPTS


class FakeAPI:
    def __init__(self):
        self.reminders=[]
        self.watches=[]
        self.next_ids={"reminders":1,"watch":1}
        self.calls=[]
        self.denied=[]
        self.receipts={}
        self.intervals=[{"value":15,"label":"15 минут"},
                        {"value":30,"label":"30 минут"},
                        {"value":60,"label":"1 час"}]

    def response(self,request):
        method=request.method
        path=urlsplit(request.url).path
        body={}
        if request.post_data:
            try:body=json.loads(request.post_data)
            except (ValueError,TypeError):
                return 400,{"ok":False,"error":"Invalid JSON"}
        transport=path
        token=None
        base=None
        if path in ("/api/workspace/create","/api/workspace/update") and method=="POST":
            if not isinstance(body,dict):
                return 422,{"ok":False,"error":"Invalid workspace envelope"}
            token=body.get("request_id")
            if not isinstance(token,str) or not re.fullmatch(r"[a-f0-9]{32}",token):
                return 422,{"ok":False,"error":"Bad idempotency key"}
            if token in self.receipts:
                return 200,dict(self.receipts[token])
            base=body.get("base")
            path=body.get("path")
            method=body.get("method","POST")
            body=body.get("body")
        if not isinstance(body,dict):body={}
        self.calls.append({"method":method,"path":path,"transport":transport,
                           "body":body})

        def result(code,payload):
            if token and code<300 and payload.get("ok") is True:
                self.receipts[token]=dict(payload)
            return code,payload

        if path=="/api/reminders" and method=="GET":
            return 200,{"ok":True,"items":[dict(x) for x in self.reminders]}

        if path=="/api/reminders" and method=="POST":
            value=str(body.get("text") or "").strip()
            dt=str(body.get("datetime") or "")
            if not value or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d",dt):
                return 422,{"ok":False,"error":"Missing reminder fields"}
            rid=self.next_ids["reminders"]
            self.next_ids["reminders"]+=1
            self.reminders.append({
                "id":rid,"text":value,"kind":"once","status":"active",
                "tpl":False,"next_run_utc_ts":int(time.time())+86400*7,
                "datetime_local":dt,"next_runs":[],"attachments":[],
                "geo_lat":None,"geo_lon":None,"geo_radius_m":None,
                "geo_place_name":None,
            })
            return result(200,{"ok":True,"id":rid})

        rem=re.fullmatch(r"/api/reminders/(\d+)(?:/(pause|resume))?",str(path))
        if rem:
            record=next((x for x in self.reminders if x["id"]==int(rem[1])),None)
            if record is None:
                return 404,{"ok":False,"error":"Unknown synthetic reminder"}
            if method=="PATCH" and not rem[2]:
                if not str(body.get("text") or "").strip():
                    return 422,{"ok":False,"error":"Missing reminder text"}
                if base is not None and not isinstance(base,dict):
                    return 422,{"ok":False,"error":"Invalid baseline"}
                record["text"]=str(body["text"]).strip()
                record["datetime_local"]=str(body.get("datetime") or record["datetime_local"])
                for k in ("geo_lat","geo_lon","geo_radius_m","geo_place_name"):
                    if k in body:record[k]=body[k]
                return result(200,{"ok":True})
            if method=="POST" and rem[2] in ("pause","resume"):
                record["status"]="paused" if rem[2]=="pause" else "active"
                return 200,{"ok":True}
            if method=="DELETE" and not rem[2]:
                self.reminders=[x for x in self.reminders if x["id"]!=record["id"]]
                return 200,{"ok":True}

        if path=="/api/watch" and method=="GET":
            return 200,{
                "ok":True,"items":[dict(x) for x in self.watches],
                "intervals":self.intervals,"default_interval":30,
                "browser_supported":False,
            }

        if path=="/api/watch" and method=="POST":
            url=str(body.get("url") or "").strip()
            if not url.startswith(("https://","http://")):
                return 422,{"ok":False,"error":"Invalid URL"}
            rid=self.next_ids["watch"]
            self.next_ids["watch"]+=1
            host=urlsplit(url).hostname or ""
            interval=int(body.get("interval") or 30)
            item={"id":rid,"url":url,"host":host,"title":"QA веб-страница",
                  "mode":"page","status":"active","interval_min":interval,
                  "interval_label":f"каждые {interval} мин","checked":"не проверено",
                  "changed":"","last_error":"","last_value":"","history":[],
                  "op":None,"provider":"http"}
            self.watches.append(item)
            return result(200,{"ok":True,"id":rid,"item":dict(item),
                               "note":"Слежение создано в изолированном API"})

        watch=re.fullmatch(r"/api/watch/(\d+)(?:/(check))?",str(path))
        if watch:
            row=next((x for x in self.watches if x["id"]==int(watch[1])),None)
            if row is None:
                return 404,{"ok":False,"error":"Unknown synthetic watcher"}
            if method=="PATCH" and not watch[2]:
                if "status" in body:
                    if body["status"] not in ("active","paused"):
                        return 422,{"ok":False,"error":"Invalid status"}
                    row["status"]=body["status"]
                if "interval" in body:
                    value=int(body["interval"])
                    if value not in (15,30,60):
                        return 422,{"ok":False,"error":"Invalid interval"}
                    row["interval_min"]=value
                    row["interval_label"]=f"каждые {value} мин"
                if "cond" in body:row["cond"]=str(body["cond"])
                return 200,{"ok":True}
            if method=="POST" and watch[2]=="check":
                row["checked"]="только что (имитация)"
                return 200,{"ok":True,"changed":False,"value":""}
            if method=="DELETE" and not watch[2]:
                self.watches=[x for x in self.watches if x["id"]!=row["id"]]
                return 200,{"ok":True}

        self.denied.append(method+" "+str(path))
        return 403,{"ok":False,"error":"Not allowed by the synthetic backend"}


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--source",required=True)
    ap.add_argument("--out",required=True)
    args=ap.parse_args()
    source=Path(args.source).resolve()
    out=Path(args.out).resolve()
    shots=out/"screenshots"
    shots.mkdir(parents=True,exist_ok=True)
    for f in ("miniapp.html",*SCRIPTS.values()):
        assert (source/f).is_file(),"Isolated source missing: "+f

    api=FakeAPI()
    phases=[]
    js_errors=[]
    missing=[]
    report={"passed":False,"phases":phases,"requests":api.calls,
            "blocked":api.denied,"page_errors":js_errors,
            "missing_resources":missing,
            "scope":"Reminder and watcher UI CRUD, simulated backend",
            "network":"PrivateNetwork and all HTTP intercepted; no outgoing checks"}

    def fulfill(route):
        req=route.request
        parsed=urlsplit(req.url);path=parsed.path
        if parsed.scheme+"://"+parsed.netloc!=ORIGIN:
            route.abort();return
        if path=="/miniapp" and req.method=="GET":
            route.fulfill(status=200,body=(source/"miniapp.html").read_bytes(),
                          content_type="text/html; charset=utf-8");return
        if path=="/telegram-web-app.js":
            route.fulfill(status=200,body="/* synthetic Telegram */",
                          content_type="application/javascript");return
        if path in SCRIPTS:
            route.fulfill(status=200,body=(source/SCRIPTS[path]).read_bytes(),
                          content_type="application/javascript");return
        if path=="/miniapp/version":
            route.fulfill(status=200,body='{"v":"qa-snapshot"}',
                          content_type="application/json");return
        if path.startswith("/api/"):
            if path=="/api/workspace/preferences":
                route.fulfill(status=200,body=json.dumps(
                    {"ok":True,"today":{"order":[],"hidden":[],"compact":False},
                     "version":"qa-snapshot"}),content_type="application/json")
                return
            if path=="/api/ui_prefs":
                route.fulfill(status=200,body=json.dumps(
                    {"ok":True,"tab_order":[],"details":{},"personal":{},"fx":{},"vault":{}}),
                    content_type="application/json")
                return
            if (path in ("/api/workspace/create","/api/workspace/update") or
                path=="/api/reminders" or path.startswith("/api/reminders/") or
                path=="/api/watch" or path.startswith("/api/watch/")):
                status,body=api.response(req)
                route.fulfill(status=status,body=json.dumps(body,ensure_ascii=False),
                              content_type="application/json",
                              headers={"Cache-Control":"no-store"});return
            if req.method!="GET":
                api.denied.append(req.method+" "+path)
                route.fulfill(status=403,
                              body='{"ok":false,"error":"Isolated test denied mutation"}',
                              content_type="application/json");return
            route.fulfill(status=200,body='{"ok":true,"items":[],"notes":[],"todos":[],"lists":[],"details":{}}',
                          content_type="application/json");return
        if len(missing)<60:missing.append(path)
        route.fulfill(status=404,body="")

    def shot(page,tab,step):
        file=shots/f"{len(phases)+1:02d}_{tab}_{step}.png"
        page.screenshot(path=str(file),full_page=False,timeout=7000)
        phases.append({"tab":tab,"step":step,"screenshot":str(file)})

    def go(page,tab):
        expect(page.locator("#np-next-menu-button")).to_be_visible(timeout=12000)
        page.locator("#np-next-menu-button").click()
        button=page.locator(f'.tab[data-tab="{tab}"]')
        expect(button).to_be_visible(timeout=9000)
        button.click()
        assert page.evaluate("document.body.dataset.npView")==tab

    def reminder_flow(page):
        go(page,"reminders")
        expect(page.locator("#reminders-list")).to_contain_text("Напоминаний нет",timeout=12000)
        expect(page.locator("#fab")).to_be_visible()
        shot(page,"reminders","opened")
        page.locator("#fab").click()
        expect(page.locator("#modal-overlay")).to_have_class(re.compile("show"))
        page.locator("#rem-text").fill("QA напоминание")
        page.locator('#rem-date-shortcuts [data-rem-day-offset="7"]').click()
        page.locator("#modal-save").click()
        expect(page.locator("#rem-1")).to_contain_text("QA напоминание",timeout=14000)
        assert api.reminders[0]["text"]=="QA напоминание"
        shot(page,"reminders","created")
        page.locator('#rem-1 button[title="Изменить"]').click()
        expect(page.locator("#modal-overlay")).to_have_class(re.compile("show"))
        page.locator("#rem-text").fill("QA напоминание изменено")
        page.locator("#modal-save").click()
        expect(page.locator("#rem-1")).to_contain_text("QA напоминание изменено",timeout=14000)
        assert api.reminders[0]["text"]=="QA напоминание изменено"
        shot(page,"reminders","edited")
        page.locator('#rem-1 button[title="Пауза"]').click()
        expect(page.locator("#rem-1")).to_contain_text("на паузе",timeout=14000)
        assert api.reminders[0]["status"]=="paused"
        shot(page,"reminders","paused")
        page.locator('#rem-1 button[title="Возобновить"]').click()
        expect(page.locator("#rem-1")).to_contain_text("активно",timeout=14000)
        assert api.reminders[0]["status"]=="active"
        shot(page,"reminders","resumed")
        page.reload(wait_until="domcontentloaded",timeout=30000)
        go(page,"reminders")
        expect(page.locator("#rem-1")).to_contain_text("QA напоминание изменено")
        shot(page,"reminders","persisted_after_reload")
        page.locator('#rem-1 button[title="Удалить"]').click()
        expect(page.locator("#rem-1")).to_have_count(0,timeout=14000)
        assert not api.reminders
        shot(page,"reminders","deleted")

    def watch_flow(page):
        go(page,"watch")
        expect(page.locator("#wt-url")).to_be_visible(timeout=13000)
        shot(page,"watch","opened")
        page.locator("#wt-url").fill("https://example.org/qa-page")
        page.locator("#wt-int").select_option("30")
        page.locator("#wt-add").click()
        expect(page.locator("#wt-1")).to_contain_text("QA веб-страница",timeout=14000)
        assert api.watches[0]["url"]=="https://example.org/qa-page"
        shot(page,"watch","created")
        expect(page.locator("#wt-1")).to_have_class(re.compile(r"\\bopen\\b"),timeout=14000)
        page.locator("#wt-1 .wt-acts button:has-text('Пауза')").click()
        expect(page.locator("#wt-1")).to_have_class(re.compile(r"\bpaused\b"),timeout=14000)
        assert api.watches[0]["status"]=="paused"
        shot(page,"watch","paused")
        page.locator("#wt-1 .wt-acts button:has-text('Возобновить')").click()
        expect(page.locator("#wt-1")).not_to_have_class(re.compile(r"\bpaused\b"),timeout=14000)
        assert api.watches[0]["status"]=="active"
        shot(page,"watch","resumed")
        page.locator("#wt-1 select").select_option("15")
        expect(page.locator("#wt-1 select")).to_have_value("15",timeout=14000)
        assert api.watches[0]["interval_min"]==15
        shot(page,"watch","interval_updated")
        page.locator("#wt-1 .wt-acts button:has-text('Проверить')").click()
        assert any(x["path"]=="/api/watch/1/check" and x["method"]=="POST"
                   for x in api.calls)
        shot(page,"watch","manual_check_simulated")
        page.reload(wait_until="domcontentloaded",timeout=30000)
        go(page,"watch")
        expect(page.locator("#wt-1")).to_contain_text("QA веб-страница")
        expect(page.locator("#wt-1 select")).to_have_value("15")
        shot(page,"watch","persisted_after_reload")
        if "open" not in (page.locator("#wt-1").get_attribute("class") or "").split():
            page.locator("#wt-1 .wt-top").click()
        expect(page.locator("#wt-1")).to_have_class(re.compile(r"\\bopen\\b"),timeout=14000)
        page.locator("#wt-1 .wt-acts button:has-text('🗑')").click()
        expect(page.locator("#wt-1")).to_have_count(0,timeout=14000)
        assert not api.watches
        shot(page,"watch","deleted")

    pw=None
    try:
        pw=sync_playwright().start()
        browser=pw.chromium.launch(headless=True,
          executable_path="/usr/bin/chromium",
          args=["--no-sandbox","--disable-dev-shm-usage",
                "--disable-background-networking","--no-first-run",
                "--host-resolver-rules=MAP * ~NOTFOUND"])
        context=browser.new_context(viewport={"width":390,"height":844},
          is_mobile=True,has_touch=True,locale="ru-RU",service_workers="block")
        context.add_init_script(SDK)
        context.route("**/*",fulfill)
        page=context.new_page()
        page.set_default_timeout(11000)
        page.on("pageerror",lambda err:js_errors.append(str(err)[:1500]))
        page.on("dialog",lambda dlg:dlg.accept())
        page.goto(ORIGIN+"/miniapp",wait_until="domcontentloaded",timeout=30000)
        assert page.evaluate("navigator.onLine") is True
        reminder_flow(page)
        watch_flow(page)
        assert len(phases)==15,phases
        for base in ("/api/reminders","/api/watch"):
            calls=[x for x in api.calls if str(x["path"]).startswith(base)]
            assert any(x["method"]=="POST" and x["path"]==base and
                       x["transport"]=="/api/workspace/create" for x in calls),calls
            assert any(x["method"]=="GET" and x["path"]==base for x in calls),calls
            assert any(x["method"]=="DELETE" and x["path"]==base+"/1" for x in calls),calls
        assert any(x["method"]=="PATCH" and x["path"]=="/api/reminders/1"
                   for x in api.calls),api.calls
        assert any(x["method"]=="PATCH" and x["path"]=="/api/watch/1"
                   for x in api.calls),api.calls
        assert not js_errors,js_errors
        report["passed"]=True
        context.close();browser.close()
    except Exception as exc:
        report["error"]=type(exc).__name__+": "+str(exc)
        report["traceback"]=traceback.format_exc(limit=8)
        if "page" in locals() and not page.is_closed():
            try:
                page.screenshot(path=str(shots/"failure.png"),full_page=False,timeout=7000)
                (out/"failure.html").write_text(page.content()[:1000000],encoding="utf-8")
            except Exception as err:
                report["snapshot_error"]=str(err)[:500]
        print(report["traceback"],file=sys.stderr)
    finally:
        if pw is not None:
            try:pw.stop()
            except Exception:pass
        (out/"report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2),
                                       encoding="utf-8")
        print("UI_REMINDERS_WATCH="+("PASS" if report["passed"] else "FAIL"))
        print("PHASES="+str(len(phases)))
        print("API_CALLS="+str(len(api.calls)))
        print("PAGE_ERRORS="+json.dumps(js_errors[:3],ensure_ascii=False))
        print("SCREENSHOTS="+str(shots))
        if report.get("error"):print("ERROR="+report["error"])
    return 0 if report["passed"] else 1

if __name__=="__main__":
    raise SystemExit(main())

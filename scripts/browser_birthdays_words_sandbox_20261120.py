#!/usr/bin/env python3
"""Offline Chromium CRUD: Birthdays and custom Dictionary definitions.

All responses are synthetic. PrivateNetwork + Playwright route interception
ensures this does not reach the real MiniApp backend or any external service.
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


class FakeRecords:
    def __init__(self):
        self.birthdays=[]
        self.words=[]
        self.requests=[]
        self.denied=[]
        self.receipts={}
        self.next_birthday=1

    def request(self, request):
        method=request.method
        path=urlsplit(request.url).path
        body=None
        if request.post_data:
            try: body=json.loads(request.post_data)
            except (TypeError,ValueError): return 400,{"ok":False,"error":"Invalid JSON"}
        transport=path
        token=None
        base=None
        if path in ("/api/workspace/create","/api/workspace/update"):
            if method!="POST" or not isinstance(body,dict):
                return 422,{"ok":False,"error":"Invalid workspace envelope"}
            token=body.get("request_id")
            if not isinstance(token,str) or not re.fullmatch(r"[a-f0-9]{32}",token):
                return 422,{"ok":False,"error":"Invalid idempotency token"}
            if token in self.receipts:
                return 200,dict(self.receipts[token])
            base=body.get("base")
            path=body.get("path")
            method=body.get("method","POST")
            body=body.get("body")
        if not isinstance(body,dict):
            body={}
        self.requests.append({"method":method,"path":path,"transport":transport,
                              "body":body})
        if path=="/api/birthdays" and method=="GET":
            return 200,[dict(b) for b in self.birthdays]
        if path=="/api/birthdays" and method=="POST":
            if not body.get("name") or not (1<=int(body.get("day") or 0)<=31):
                return 422,{"ok":False,"error":"Bad birthday"}
            idx=self.next_birthday;self.next_birthday+=1
            self.birthdays.append({"idx":idx,"name":str(body["name"]),
                                   "day":int(body["day"]),"month":int(body["month"]),
                                   "birth_year":body.get("birth_year"),
                                   "gifts":list(body.get("gifts") or [])})
            reply={"ok":True,"idx":idx}
            if token:self.receipts[token]=dict(reply)
            return 200,reply
        match=re.fullmatch(r"/api/birthdays/(\d+)",str(path))
        if match:
            record=next((b for b in self.birthdays if b["idx"]==int(match[1])),None)
            if record is None:return 404,{"ok":False,"error":"Unknown birthday"}
            if method=="PUT":
                if not body.get("name"):return 422,{"ok":False,"error":"Missing name"}
                if base is not None and not isinstance(base,dict):
                    return 422,{"ok":False,"error":"Invalid edit baseline"}
                for key in ("name","day","month","birth_year","gifts"):
                    if key in body:record[key]=body[key]
                reply={"ok":True}
                if token:self.receipts[token]=dict(reply)
                return 200,reply
            if method=="DELETE":
                self.birthdays=[b for b in self.birthdays if b["idx"]!=record["idx"]]
                return 200,{"ok":True}
        if path=="/api/words" and method=="GET":
            return 200,{"ok":True,"items":[dict(w) for w in self.words]}
        if path in ("/api/words","/api/words/edit") and method=="POST":
            word=str(body.get("word") or "").strip()
            definition=str(body.get("definition") or "").strip()
            if not word or not definition:
                return 422,{"ok":False,"error":"Word and definition required"}
            record=next((w for w in self.words if w["word"]==word),None)
            if path.endswith("/edit"):
                if record is None:return 404,{"ok":False,"error":"Unknown word"}
                record.update({"definition":definition,
                               "example":body.get("example") or "",
                               "synonyms":[s.strip() for s in
                                           str(body.get("synonyms") or "").split(",")
                                           if s.strip()]})
            else:
                if record:return 409,{"ok":False,"exists":True,"item":record}
                record={"word":word,"definition":definition,
                        "example":body.get("example") or "",
                        "synonyms":[s.strip() for s in
                                    str(body.get("synonyms") or "").split(",")
                                    if s.strip()],
                        "own":True,"added":"2026-11-20"}
                self.words.append(record)
            reply={"ok":True,"item":dict(record)}
            if token:self.receipts[token]=dict(reply)
            return 200,reply
        if path=="/api/words/delete" and method=="POST":
            word=str(body.get("word") or "")
            if not any(w["word"]==word for w in self.words):
                return 404,{"ok":False,"error":"Missing word"}
            self.words=[w for w in self.words if w["word"]!=word]
            return 200,{"ok":True}
        self.denied.append(method+" "+str(path))
        return 403,{"ok":False,"error":"This operation is blocked in sandbox"}


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--source",required=True)
    parser.add_argument("--out",required=True)
    args=parser.parse_args()
    source=Path(args.source).resolve()
    out=Path(args.out).resolve()
    shots=out/"screenshots"
    shots.mkdir(parents=True,exist_ok=True)
    for name in ("miniapp.html",*SCRIPTS.values()):
        assert (source/name).is_file(),"Source not available: "+name

    api=FakeRecords()
    phases=[]
    js_errors=[]
    missing=[]
    report={"passed":False,"phases":phases,"requests":api.requests,
            "blocked_requests":api.denied,"page_errors":js_errors,
            "missing_resources":missing,"network":"fully intercepted, OS private",
            "scope":"Birthday and Dictionary real UI with fake API"}

    def handle(route):
        req=route.request
        parsed=urlsplit(req.url)
        path=parsed.path
        if parsed.scheme+"://"+parsed.netloc!=ORIGIN:
            route.abort();return
        if path=="/miniapp" and req.method=="GET":
            route.fulfill(status=200,body=(source/"miniapp.html").read_bytes(),
                          content_type="text/html; charset=utf-8")
            return
        if path=="/telegram-web-app.js":
            route.fulfill(status=200,body="/* mocked by SDK init script */",
                          content_type="application/javascript")
            return
        if path in SCRIPTS:
            route.fulfill(status=200,body=(source/SCRIPTS[path]).read_bytes(),
                          content_type="application/javascript")
            return
        if path=="/miniapp/version":
            route.fulfill(status=200,body='{"v":"qa-snapshot"}',
                          content_type="application/json")
            return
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
                    path=="/api/birthdays" or path.startswith("/api/birthdays/") or
                    path=="/api/words" or path.startswith("/api/words/")):
                status,payload=api.request(req)
                route.fulfill(status=status,body=json.dumps(payload,ensure_ascii=False),
                              content_type="application/json",
                              headers={"Cache-Control":"no-store"})
                return
            if req.method!="GET":
                api.denied.append(req.method+" "+path)
                route.fulfill(status=403,body='{"ok":false,"error":"Sandbox blocked write"}',
                              content_type="application/json")
                return
            route.fulfill(status=200,
                          body='{"ok":true,"items":[],"notes":[],"todos":[],"lists":[],"details":{}}',
                          content_type="application/json")
            return
        if len(missing)<60:missing.append(path)
        route.fulfill(status=404,body="")

    def capture(page,tab,stage):
        p=shots/f"{len(phases)+1:02d}_{tab}_{stage}.png"
        page.screenshot(path=str(p),full_page=False,timeout=7000)
        phases.append({"tab":tab,"step":stage,"screenshot":str(p)})

    def go(page,tab):
        expect(page.locator("#np-next-menu-button")).to_be_visible(timeout=13000)
        page.locator("#np-next-menu-button").click()
        entry=page.locator(f'.tab[data-tab="{tab}"]')
        expect(entry).to_be_visible(timeout=8000)
        entry.click()
        assert page.evaluate("document.body.dataset.npView")==tab

    def birthdays(page):
        go(page,"birthdays")
        expect(page.locator("#birthdays-list button:has-text('Добавить день рождения')")).to_be_visible(timeout=10000)
        capture(page,"birthdays","opened")

        page.locator("#birthdays-list button:has-text('Добавить день рождения')").click()
        expect(page.locator("#bday-overlay")).to_have_class(re.compile("show"))
        page.locator("#bday-name").fill("QA День рождения")
        page.locator("#bday-day").fill("12")
        page.locator("#bday-month").select_option("12")
        page.locator("#bday-year").fill("2000")
        page.locator("#bday-gifts").fill("QA подарок")
        page.locator("#bday-overlay button:has-text('Сохранить')").click()
        expect(page.locator("#birthdays-list .bday-name")).to_have_text("QA День рождения")
        assert api.birthdays[0]["gifts"]==["QA подарок"]
        capture(page,"birthdays","created")

        page.locator("#birthdays-list .bday-row").click()
        expect(page.locator("#bday-overlay")).to_have_class(re.compile("show"))
        page.locator("#bday-name").fill("QA День рождения обновлён")
        page.locator("#bday-gifts").fill("QA подарок изменён")
        page.locator("#bday-overlay button:has-text('Сохранить')").click()
        expect(page.locator("#birthdays-list .bday-name")).to_have_text("QA День рождения обновлён")
        assert api.birthdays[0]["gifts"]==["QA подарок изменён"]
        capture(page,"birthdays","edited")

        page.reload(wait_until="domcontentloaded",timeout=30000)
        go(page,"birthdays")
        expect(page.locator("#birthdays-list .bday-name")).to_have_text("QA День рождения обновлён")
        capture(page,"birthdays","persisted_after_reload")

        page.locator('#birthdays-list button[title="Удалить"]').click()
        expect(page.locator("#birthdays-list .bday-row")).to_have_count(0)
        assert not api.birthdays
        capture(page,"birthdays","deleted")

    def words(page):
        go(page,"words")
        expect(page.locator("#wd-in")).to_be_visible(timeout=10000)
        capture(page,"words","opened")
        page.locator("#words-list .wd-own-btn").click()
        expect(page.locator("#wd-ed-ov")).to_have_class(re.compile("show"))
        page.locator("#wd-ed-w").fill("QAтермин")
        page.locator("#wd-ed-d").fill("QA тестовое определение")
        page.locator("#wd-ed-e").fill("QA пример")
        page.locator("#wd-ed-save").click()
        expect(page.locator('.wd-card[data-w="QAтермин"]')).to_be_visible(timeout=12000)
        assert api.words[0]["definition"]=="QA тестовое определение"
        capture(page,"words","created")

        page.locator('.wd-card[data-w="QAтермин"] button[title="Своими словами"]').click()
        expect(page.locator("#wd-ed-ov")).to_have_class(re.compile("show"))
        page.locator("#wd-ed-d").fill("QA обновлённое определение")
        page.locator("#wd-ed-save").click()
        expect(page.locator('.wd-card[data-w="QAтермин"]')).to_contain_text("QA обновлённое определение")
        assert api.words[0]["definition"]=="QA обновлённое определение"
        capture(page,"words","edited")

        page.reload(wait_until="domcontentloaded",timeout=30000)
        go(page,"words")
        expect(page.locator('.wd-card[data-w="QAтермин"]')).to_contain_text("QA обновлённое определение")
        capture(page,"words","persisted_after_reload")

        page.locator("#words-list button:has-text('Проверить себя')").click()
        expect(page.locator("#wd-quiz")).to_contain_text("QAтермин")
        page.locator("#wd-quiz button:has-text('Показать')").click()
        expect(page.locator("#wd-quiz")).to_contain_text("QA обновлённое определение")
        capture(page,"words","quiz")

        page.locator('.wd-card[data-w="QAтермин"]').click()
        page.locator('.wd-card[data-w="QAтермин"] .wd-acts button:has-text("🗑")').click()
        expect(page.locator('.wd-card[data-w="QAтермин"]')).to_have_count(0)
        assert not api.words
        capture(page,"words","deleted")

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
        context.route("**/*",handle)
        page=context.new_page()
        page.set_default_timeout(11000)
        page.on("pageerror",lambda error:js_errors.append(str(error)[:1500]))
        page.on("dialog",lambda dialog:dialog.accept())
        page.goto(ORIGIN+"/miniapp",wait_until="domcontentloaded",timeout=30000)
        assert page.evaluate("navigator.onLine") is True
        birthdays(page)
        words(page)
        assert len(phases)==11,phases
        for base in ("/api/birthdays","/api/words"):
            calls=[r for r in api.requests if str(r["path"]).startswith(base)]
            assert any(x["method"]=="POST" and x["path"]==base and
                       x["transport"]=="/api/workspace/create" for x in calls),calls
            assert any(x["method"]=="GET" and x["path"]==base for x in calls),calls
        assert any(x["method"]=="PUT" and str(x["path"]).startswith("/api/birthdays/")
                   for x in api.requests),api.requests
        assert any(x["path"]=="/api/words/edit" and x["method"]=="POST"
                   for x in api.requests),api.requests
        assert any(x["method"]=="DELETE" and str(x["path"]).startswith("/api/birthdays/")
                   for x in api.requests),api.requests
        assert any(x["path"]=="/api/words/delete" and x["method"]=="POST"
                   for x in api.requests),api.requests
        assert not js_errors,js_errors
        report["passed"]=True
        context.close()
        browser.close()
    except Exception as error:
        report["error"]=type(error).__name__+": "+str(error)
        report["traceback"]=traceback.format_exc(limit=8)
        if "page" in locals() and not page.is_closed():
            try:
                page.screenshot(path=str(shots/"failure.png"),full_page=False,timeout=6000)
                (out/"failure.html").write_text(page.content()[:1000000],encoding="utf-8")
                report["current_tab"]=page.evaluate("document.body.dataset.npView || ''")
            except Exception as snapshot_error:
                report["snapshot_error"]=str(snapshot_error)[:500]
        print(report["traceback"],file=sys.stderr)
    finally:
        if pw is not None:
            try:pw.stop()
            except Exception:pass
        (out/"report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2),
                                      encoding="utf-8")
        print("UI_BIRTHDAYS_WORDS="+("PASS" if report["passed"] else "FAIL"))
        print("PHASES="+str(len(phases)))
        print("API_CALLS="+str(len(api.requests)))
        print("PAGE_ERRORS="+json.dumps(js_errors[:3],ensure_ascii=False))
        print("SCREENSHOTS="+str(shots))
        if report.get("error"):print("ERROR="+report["error"])
    return 0 if report["passed"] else 1

if __name__=="__main__":
    raise SystemExit(main())

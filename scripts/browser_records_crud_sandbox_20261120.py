#!/usr/bin/env python3
"""Real Chromium Notes + Tasks form CRUD, fully isolated in-memory backend.

Uses original MiniApp HTML/JS and clicks actual UI. No live HTTP endpoints:
PrivateNetwork, host DNS blocked and every Playwright route intercepted.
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

class RecordStore:
    def __init__(self):
        self.records = {"notes": [], "todos": []}
        self.next_ids = {"notes": 1, "todos": 1}
        self.receipts = {}
        self.calls = []
        self.blocked = []

    def respond(self, request):
        method = request.method
        path = urlsplit(request.url).path
        body = None
        if request.post_data:
            try:
                body = json.loads(request.post_data)
            except (ValueError, TypeError):
                return 400, {"ok": False, "error": "Bad JSON"}
        original_path = path
        envelope = path in ("/api/workspace/create", "/api/workspace/update")
        token = None
        base = None
        if envelope:
            if method != "POST" or not isinstance(body, dict):
                return 422, {"ok": False, "error": "Malformed workspace request"}
            token = body.get("request_id")
            base = body.get("base")
            method = body.get("method", "POST")
            path = body.get("path")
            body = body.get("body")
            if not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{32}", token):
                return 422, {"ok": False, "error": "Invalid idempotency token"}
            if token in self.receipts:
                return 200, dict(self.receipts[token])
        self.calls.append({"method":method, "path":path, "transport":original_path,
                           "body":body})
        if path == "/api/notes/sort" and method == "GET":
            return 200, {"ok":True,"sort":"new"}
        if path == "/api/todos/lists" and method == "GET":
            return 200, ["default"]
        if path == "/api/reminders" and method == "GET":
            return 200, {"ok":True,"items":[]}
        if path in ("/api/notes", "/api/todos") and method == "GET":
            kind = path.rsplit("/",1)[-1]
            return 200, {"ok":True,kind:[dict(row) for row in self.records[kind]]}

        match = re.fullmatch(r"/api/(notes|todos|note|todo)(?:/([1-9][0-9]*))?", str(path))
        if not match:
            self.blocked.append(str(method)+" "+str(path))
            return 403, {"ok":False,"error":"Not in the isolated record test"}

        kind = "notes" if match[1] in ("note","notes") else "todos"
        record_id = int(match[2]) if match[2] else None
        if not isinstance(body, dict) and method in ("PUT","POST"):
            return 422, {"ok":False,"error":"Missing record body"}
        if method == "POST" and record_id is None and match[1] == kind:
            record_id = self.next_ids[kind]
            self.next_ids[kind] += 1
            text = str(body.get("text") or "").strip()
            if not text:
                return 422, {"ok":False,"error":"Empty record"}
            row = {
                "id": record_id,
                "text": text,
                "created_at": "2026-11-20T12:00:00",
                "source":"qa",
            }
            if kind == "notes":
                row.update({"tags": list(body.get("tags") or []), "pinned":False})
            else:
                row.update({"list":body.get("list") or "default",
                            "done":False, "priority":body.get("priority") or "normal",
                            "deadline_at":body.get("deadline_at"),
                            "subtasks":body.get("subtasks") or []})
            self.records[kind].append(row)
            reply = {"ok":True, "id":record_id}
            if token:
                self.receipts[token] = dict(reply)
            return 200, reply
        row = next((item for item in self.records[kind] if item["id"] == record_id), None)
        if row is None:
            return 404, {"ok":False,"error":"Unknown synthetic record"}
        if method == "PUT" and match[1] == kind:
            if envelope:
                if not isinstance(base,dict) or "text" not in base:
                    return 422, {"ok":False,"error":"Missing baseline"}
                defaults = {"tags":[],"subtasks":[],"priority":"normal",
                            "done":False, "deadline_at":None}
                if any(row.get(k,defaults.get(k)) != val for k,val in base.items()):
                    return 409, {"ok":False,"review":True,"error":"Stale baseline"}
            if not str(body.get("text") or "").strip():
                return 422, {"ok":False,"error":"Empty edit"}
            row["text"] = body["text"].strip()
            if kind == "notes":
                row["tags"] = list(body.get("tags") or [])
            else:
                row["list"] = body.get("list") or row["list"]
                for field in ("priority","deadline_at","subtasks","done"):
                    if field in body: row[field] = body[field]
            row["edited_at"] = "2026-11-20T12:15:00"
            reply = {"ok":True}
            if token: self.receipts[token] = dict(reply)
            return 200, reply
        if method == "DELETE" and match[1] in ("note","todo"):
            self.records[kind] = [item for item in self.records[kind] if item["id"]!=record_id]
            return 200, {"ok":True}
        return 405, {"ok":False,"error":"Unsupported test operation"}

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--source",required=True)
    p.add_argument("--out",required=True)
    args = p.parse_args()
    source=Path(args.source).resolve()
    out=Path(args.out).resolve()
    shots=out/"screenshots"
    shots.mkdir(parents=True,exist_ok=True)
    for name in ("miniapp.html",*SCRIPTS.values()):
        if not (source/name).is_file():
            raise RuntimeError("Missing isolated source: "+name)

    store=RecordStore()
    phases=[]
    page_errors=[]
    missing=[]
    errors=[]
    report={"passed":False,"phases":phases,"requests":store.calls,
            "denied":store.blocked,"page_errors":page_errors,
            "missing_resources":missing,
            "scope":"Notes and Tasks browser CRUD with synthetic backend",
            "network":"All HTTP intercepted; OS private-network isolation",
            "error":None}

    def fulfill(route):
        req=route.request
        parsed=urlsplit(req.url)
        path=parsed.path
        if parsed.scheme+"://"+parsed.netloc != ORIGIN:
            route.abort()
            return
        if path=="/miniapp" and req.method=="GET":
            route.fulfill(status=200,body=(source/"miniapp.html").read_bytes(),
                          content_type="text/html; charset=utf-8")
            return
        if path=="/telegram-web-app.js":
            route.fulfill(status=200,body="/* Synthetic SDK */",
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
                payload={"ok":True,"today":{"order":[],"hidden":[],"compact":False},
                         "version":"qa-snapshot"}
                route.fulfill(status=200,body=json.dumps(payload),
                              content_type="application/json")
                return
            if path=="/api/ui_prefs":
                route.fulfill(status=200,body=json.dumps({
                    "ok":True,"tab_order":[],"details":{},"personal":{},"fx":{},"vault":{}
                }),content_type="application/json")
                return
            if path in ("/api/workspace/create","/api/workspace/update") or re.match(
                r"^/api/(?:notes|todos|note|todo|reminders)(?:/|$)",path
            ):
                status,payload=store.respond(req)
                route.fulfill(status=status,body=json.dumps(payload,ensure_ascii=False),
                              content_type="application/json",
                              headers={"Cache-Control":"no-store"})
                return
            if req.method != "GET":
                store.blocked.append(req.method+" "+path)
                route.fulfill(status=403,body='{"ok":false,"error":"Denied by sandbox"}',
                              content_type="application/json")
                return
            route.fulfill(status=200,body='{"ok":true,"items":[],"notes":[],"todos":[],"lists":[],"details":{},"pages":[]}',
                          content_type="application/json")
            return
        if len(missing)<60: missing.append(path)
        route.fulfill(status=404,body="")

    def capture(page,kind,phase):
        filename=shots/f"{len(phases)+1:02d}_{kind}_{phase}.png"
        page.screenshot(path=str(filename),full_page=False,timeout=7000)
        phases.append({"tab":kind,"step":phase,"screenshot":str(filename)})

    def go_to(page,tab):
        expect(page.locator("#np-next-menu-button")).to_be_visible(timeout=13000)
        page.locator("#np-next-menu-button").click()
        entry=page.locator(f'.tab[data-tab="{tab}"]')
        expect(entry).to_be_visible(timeout=8000)
        entry.click()
        expect(page.locator("#"+tab+"-list")).to_be_visible(timeout=10000)
        assert page.evaluate("document.body.dataset.npView")==tab

    def cycle(page,kind):
        tab,mode,group=("notes","note","notes") if kind=="notes" else ("todos","todo","todos")
        text=f"QA проверка {kind} — создать"
        updated=f"QA проверка {kind} — изменить"
        go_to(page,tab)
        expect(page.locator("#fab")).to_be_visible(timeout=12000)
        capture(page,kind,"opened")
        page.locator("#fab").click()
        expect(page.locator("#qc-overlay")).to_have_class(re.compile("show"))
        page.locator("#qc-text").fill(text)
        if kind=="notes":
            page.locator("#qc-tags").fill("qa, test")
        else:
            expect(page.locator("#qc-list")).to_have_value("default")
        page.locator("#qc-save").click()
        expect(page.locator(f"#{mode}-1")).to_be_visible(timeout=13000)
        assert store.records[group][0]["text"]==text,store.records
        capture(page,kind,"created")

        page.locator(f'#{mode}-1 button[title="Изменить"]').click()
        expect(page.locator("#qc-overlay")).to_have_class(re.compile("show"))
        page.locator("#qc-text").fill(updated)
        if kind=="notes":
            page.locator("#qc-tags").fill("qa, changed")
        page.locator("#qc-save").click()
        expect(page.locator(f"#{mode}-1")).to_contain_text(updated,timeout=13000)
        assert store.records[group][0]["text"]==updated,store.records
        capture(page,kind,"edited")

        page.reload(wait_until="domcontentloaded",timeout=30000)
        go_to(page,tab)
        expect(page.locator(f"#{mode}-1")).to_contain_text(updated,timeout=13000)
        capture(page,kind,"persisted_after_reload")
        page.locator(f'#{mode}-1 button[title="Удалить"]').click()
        expect(page.locator(f"#{mode}-1")).to_have_count(0,timeout=13000)
        assert not store.records[group],store.records
        capture(page,kind,"deleted")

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
        context.route("**/*",fulfill)
        page=context.new_page()
        page.set_default_timeout(11000)
        page.on("pageerror",lambda error:page_errors.append(str(error)[:1600]))
        page.on("dialog",lambda dialog:dialog.accept())
        page.goto(ORIGIN+"/miniapp",wait_until="domcontentloaded",timeout=30000)
        assert page.evaluate("navigator.onLine") is True,"Synthetic online status absent"
        cycle(page,"notes")
        cycle(page,"todos")
        for kind,path,prefix in (("notes","/api/notes","/api/note/"),
                                  ("todos","/api/todos","/api/todo/")):
            calls=[r for r in store.calls if r["path"]==path or
                   str(r["path"]).startswith(prefix) or
                   str(r["path"]).startswith(path+"/")]
            assert any(r["method"]=="POST" and r["path"]==path and
                       r["transport"]=="/api/workspace/create" for r in calls),calls
            expected_update_transports = (
                {"/api/notes/1", "/api/workspace/update"} if kind=="notes"
                else {"/api/workspace/update"}
            )
            assert any(r["method"]=="PUT" and r["path"]==path+"/1" and
                       r["transport"] in expected_update_transports and
                       r["body"]["text"]==f"QA проверка {kind} — изменить"
                       for r in calls),calls
            assert any(r["method"]=="DELETE" and r["path"]==prefix+"1" for r in calls),calls
        assert len(phases)==10,phases
        if page_errors:
            report["warning"]="Page errors occurred in mocked, unrelated tabs"
        report["passed"]=True
        context.close()
        browser.close()
    except Exception as exc:
        report["error"]=type(exc).__name__+": "+str(exc)
        report["traceback"]=traceback.format_exc(limit=8)
        if "page" in locals() and not page.is_closed():
            try:
                page.screenshot(path=str(shots/"failure.png"),full_page=False,timeout=7000)
                (out/"failure.html").write_text(page.content()[:1000000],encoding="utf-8")
                report["current_tab"]=page.evaluate("document.body.dataset.npView || ''")
            except Exception as snapshot_error:
                report["snapshot_error"]=str(snapshot_error)[:400]
        print(report["traceback"],file=sys.stderr)
    finally:
        if pw is not None:
            try: pw.stop()
            except Exception: pass
        (out/"report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2),
                                      encoding="utf-8")
        print("UI_NOTES_TODOS="+("PASS" if report["passed"] else "FAIL"))
        print("PHASES="+str(len(phases)))
        print("API_CALLS="+str(len(store.calls)))
        print("PAGE_ERRORS="+json.dumps(page_errors[:3],ensure_ascii=False))
        print("SCREENSHOTS="+str(shots))
        print("REPORT="+str(out/"report.json"))
        if report["error"]: print("ERROR="+report["error"])
    return 0 if report["passed"] else 1

if __name__=="__main__":
    sys.exit(main())

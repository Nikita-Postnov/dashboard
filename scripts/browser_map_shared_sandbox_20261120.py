#!/usr/bin/env python3
"""Map saved places + Shared lists UI; isolated Chromium, no external HTTP.

No live map tiles or bot invitations are contacted. The synthetic Shared API
represents owner + pending participant; this is not multi-device E2E.
"""
from __future__ import annotations
import argparse
import json
import re
import sys
import traceback
from pathlib import Path
from urllib.parse import urlsplit,unquote

from playwright.sync_api import expect,sync_playwright
from browser_shop_crud_sandbox_20261119 import ORIGIN,SDK,SCRIPTS


class Store:
    def __init__(self):
        self.places=[]
        self.lists=[]
        self.list_ids=1
        self.item_ids=1
        self.receipts={}
        self.requests=[]
        self.denied=[]

    def get_list(self,id):
        return next((x for x in self.lists if x["id"]==id),None)

    def overview(self):
        return {"ok":True,"lists":[{
            "id":x["id"],"title":x["title"],"kind":x["kind"],
            "total":len(x["items"]),
            "open":sum(not i["done"] for i in x["items"]),
            "muted":False,"members":[dict(m) for m in x["members"]]
        } for x in self.lists],"invites":[]}

    def detail(self,li):
        return {"ok":True,"id":li["id"],"title":li["title"],
                "kind":li["kind"],"rev":li["rev"],
                "role":"owner","items":[dict(i) for i in li["items"]],
                "groups":[],"members":[dict(m) for m in li["members"]],
                "muted":False,"personal_reminder_summary":[]}

    def response(self,request):
        method=request.method
        path=urlsplit(request.url).path
        transport=path
        body={}
        if request.post_data:
            try:body=json.loads(request.post_data)
            except (TypeError,ValueError):return 400,{"ok":False,"error":"Invalid JSON"}
        if not isinstance(body,dict):body={}
        token=None
        if path in ("/api/workspace/create","/api/workspace/update") and method=="POST":
            token=body.get("request_id")
            target=body.get("path")
            verb=body.get("method","POST")
            payload=body.get("body")
            if not isinstance(token,str) or not re.fullmatch(r"[0-9a-f]{32}",token):
                return 422,{"ok":False,"error":"Invalid idempotency key"}
            if token in self.receipts:return 200,dict(self.receipts[token])
            if not isinstance(target,str) or not isinstance(payload,dict):
                return 422,{"ok":False,"error":"Malformed workspace operation"}
            method=verb
            path=target
            body=payload
        self.requests.append({"method":method,"path":path,"transport":transport,"body":body})
        def result(code,data):
            if token and 200<=code<300 and data.get("ok"):
                self.receipts[token]=dict(data)
            return code,data

        # Map place list, mock geocoding; NO Leaflet network.
        if path=="/api/map/search" and method=="GET":
            return 200,{"items":[{"lat":59.9,"lon":30.3,
                                  "label":"QA адрес, Тестовая улица"}]}
        if path=="/api/map/places":
            if method=="GET":
                return 200,{"ok":True,"items":[dict(x) for x in self.places]}
            if method=="POST":
                name=str(body.get("name") or "").strip()
                if not name or len(name)>60:
                    return 422,{"ok":False,"error":"Invalid place"}
                try:lat=float(body["lat"]);lon=float(body["lon"])
                except (ValueError,TypeError,KeyError):
                    return 422,{"ok":False,"error":"Invalid coordinates"}
                if abs(lat)>90 or abs(lon)>180:
                    return 422,{"ok":False,"error":"Coordinates out of range"}
                if any(x["name"]==name for x in self.places):
                    return 409,{"ok":False,"error":"Duplicate"}
                self.places.append({"name":name,"lat":lat,"lon":lon,
                                    "label":str(body.get("label") or "")})
                return result(200,{"ok":True})
        if path=="/api/map/places/edit" and method=="PATCH":
            old=str(body.get("old_name",""))
            row=next((x for x in self.places if x["name"]==old),None)
            if not row:return 404,{"ok":False,"error":"Unknown place"}
            for src,key in (("new_name","name"),("label","label"),("lat","lat"),("lon","lon")):
                if src in body:row[key]=body[src]
            return 200,{"ok":True}
        if path.startswith("/api/map/places/") and method=="DELETE":
            name=unquote(path[len("/api/map/places/"):])
            before=len(self.places)
            self.places=[x for x in self.places if x["name"]!=name]
            return (200,{"ok":True}) if len(self.places)<before else (404,{"ok":False})

        # Shared list overview and creation.
        if path=="/api/shared":
            if method=="GET":return 200,self.overview()
            if method=="POST":
                title=str(body.get("title","")).strip()
                kind=body.get("kind","shop")
                if not title or kind not in ("shop","todo"):
                    return 422,{"ok":False,"error":"Invalid list"}
                lid=self.list_ids;self.list_ids+=1
                li={"id":lid,"title":title,"kind":kind,"rev":1,"items":[],
                    "members":[{"uid":507121583,"name":"QA владелец",
                                "me":True,"role":"owner","status":"active"}]}
                self.lists.append(li)
                return result(200,{"ok":True,"id":lid})
        m=re.fullmatch(r"/api/shared/(\d+)",path)
        if m:
            li=self.get_list(int(m[1]))
            if not li:return 404,{"ok":False,"error":"Unknown list"}
            if method=="GET":return 200,self.detail(li)
            if method=="DELETE":
                self.lists=[x for x in self.lists if x["id"]!=li["id"]]
                return 200,{"ok":True}
        m=re.fullmatch(r"/api/shared/(\d+)/invitable",path)
        if m and method=="GET":
            li=self.get_list(int(m[1]))
            if not li:return 404,{"ok":False}
            invited={x["uid"] for x in li["members"]}
            items=([{"uid":900222,"name":"QA участник"}]
                   if 900222 not in invited else [])
            return 200,{"ok":True,"items":items}
        m=re.fullmatch(r"/api/shared/(\d+)/invite",path)
        if m and method=="POST":
            li=self.get_list(int(m[1]))
            if not li:return 404,{"ok":False}
            if body.get("uid")!=900222:return 422,{"ok":False}
            if not any(mem["uid"]==900222 for mem in li["members"]):
                li["members"].append({"uid":900222,"name":"QA участник",
                                      "me":False,"role":"member","status":"invited"})
            li["rev"]+=1
            return 200,{"ok":True}
        m=re.fullmatch(r"/api/shared/(\d+)/items",path)
        if m and method=="POST":
            li=self.get_list(int(m[1]))
            if not li:return 404,{"ok":False}
            text=str(body.get("text") or "").strip()
            if not text:return 422,{"ok":False}
            iid=self.item_ids;self.item_ids+=1
            quantity=str(body.get("quantity") or "1")
            unit=str(body.get("unit") or "шт")
            li["items"].append({"id":iid,"text":text,"done":False,
                "added_by":"QA владелец","done_by":"","group_id":None,
                "quantity":quantity,"unit":unit})
            li["rev"]+=1
            return result(200,{"ok":True,"ids":[iid]})
        m=re.fullmatch(r"/api/shared/items/(\d+)",path)
        if m:
            found=None
            for li in self.lists:
                for item in li["items"]:
                    if item["id"]==int(m[1]):found=(li,item);break
            if found is None:return 404,{"ok":False,"error":"Missing item"}
            li,item=found
            if method=="PATCH":
                changed=False
                if "text" in body:
                    val=str(body["text"]).strip()
                    if not val:return 422,{"ok":False}
                    changed=changed or item["text"]!=val
                    item["text"]=val
                if "done" in body:
                    changed=changed or item["done"]!=bool(body["done"])
                    item["done"]=bool(body["done"])
                    item["done_by"]="QA владелец" if item["done"] else ""
                li["rev"]+=1
                return result(200,{"ok":True,"changed":False})
            if method=="DELETE":
                li["items"]=[x for x in li["items"] if x["id"]!=item["id"]]
                li["rev"]+=1
                return 200,{"ok":True}
        m=re.fullmatch(r"/api/records/shared_item/(\d+)/links",path)
        if m and method=="GET":
            return 200,{"ok":True,"items":[]}

        self.denied.append(method+" "+str(path))
        return 403,{"ok":False,"error":"Synthetic API denied"}

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--source",required=True)
    parser.add_argument("--out",required=True)
    args=parser.parse_args()
    source=Path(args.source).resolve()
    out=Path(args.out).resolve()
    shots=out/"screenshots";shots.mkdir(parents=True,exist_ok=True)
    for name in ("miniapp.html",*SCRIPTS.values()):
        assert (source/name).is_file(),"Source not available: "+name

    api=Store()
    phases=[]
    errors=[]
    missing=[]
    report={"passed":False,"phases":phases,"requests":api.requests,
            "denied":api.denied,"page_errors":errors,"missing_resources":missing,
            "network":"private OS network; every browser HTTP route intercepted",
            "map_scope":"Saved-place CRUD + mocked geocoding; no map tiles/Leaflet verification",
            "shared_scope":"Owner CRUD + simulated pending invitation; no second authenticated client"}
    def fulfill(route):
        req=route.request
        parsed=urlsplit(req.url);path=parsed.path
        if parsed.scheme+"://"+parsed.netloc!=ORIGIN:
            route.abort();return
        if path=="/miniapp" and req.method=="GET":
            route.fulfill(status=200,body=(source/"miniapp.html").read_bytes(),
                          content_type="text/html; charset=utf-8");return
        if path=="/telegram-web-app.js":
            route.fulfill(status=200,body="/* SDK via init script */",
                          content_type="application/javascript");return
        if path in SCRIPTS:
            route.fulfill(status=200,body=(source/SCRIPTS[path]).read_bytes(),
                          content_type="application/javascript");return
        if path=="/miniapp/version":
            route.fulfill(status=200,body='{"v":"qa"}',
                          content_type="application/json");return
        if path.startswith("/api/"):
            if path=="/api/workspace/preferences":
                body={"ok":True,"today":{"order":[],"hidden":[],"compact":False},
                      "version":"qa"}
                route.fulfill(status=200,body=json.dumps(body),
                              content_type="application/json");return
            if path=="/api/ui_prefs":
                body={"ok":True,"tab_order":[],"details":{},"personal":{},
                      "fx":{},"vault":{}}
                route.fulfill(status=200,body=json.dumps(body),
                              content_type="application/json");return
            known=(path=="/api/workspace/create" or
                   path=="/api/workspace/update" or
                   path.startswith("/api/map/") or
                   path=="/api/shared" or path.startswith("/api/shared/") or
                   path.startswith("/api/records/shared_item/"))
            if known:
                code,payload=api.response(req)
                route.fulfill(status=code,body=json.dumps(payload,ensure_ascii=False),
                              content_type="application/json",
                              headers={"Cache-Control":"no-store"});return
            if req.method!="GET":
                api.denied.append(req.method+" "+path)
                route.fulfill(status=403,
                              body='{"ok":false,"error":"Sandbox blocked this mutation"}',
                              content_type="application/json");return
            route.fulfill(status=200,
                          body='{"ok":true,"items":[],"notes":[],"todos":[],"lists":[],"details":{}}',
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
        expect(entry).to_be_visible(timeout=9000)
        entry.click()
        assert page.evaluate("document.body.dataset.npView")==tab

    def map_scenario(page):
        go(page,"map")
        expect(page.locator("#map-q")).to_be_visible(timeout=12000)
        expect(page.locator("#map-saved")).to_contain_text("Сохранённых мест пока нет")
        shot(page,"map","opened")
        page.locator("#map-q").fill("QA адрес")
        page.locator('#map-panel button[onclick="mapSearch()"]').click()
        expect(page.locator("#map-res .map-hit")).to_be_visible(timeout=11000)
        page.locator("#map-res .map-hit").click()
        expect(page.locator("#map-pts")).to_contain_text("QA адрес")
        shot(page,"map","geocoded")
        page.locator("#map-q").fill("QA точка")
        page.locator('#map-pts span[onclick^="mapSave("]').click()
        expect(page.locator("#map-saved")).to_contain_text("QA точка")
        assert api.places and api.places[0]["name"]=="QA точка",api.places
        shot(page,"map","saved")
        page.locator("#map-saved button:has-text('Изменить')").first.click()
        expect(page.locator("#map-saved [data-place-location]")).to_be_visible()
        page.locator('#map-saved input[aria-label="Название места"]').fill("QA место изменено")
        page.locator('#map-saved input[aria-label="Широта"]').fill("59.95")
        page.locator("#map-saved [data-place-location] button:has-text('Сохранить')").click()
        expect(page.locator("#map-saved")).to_contain_text("QA место изменено")
        assert api.places[0]["name"]=="QA место изменено",api.places
        shot(page,"map","edited")
        page.reload(wait_until="domcontentloaded",timeout=30000)
        go(page,"map")
        expect(page.locator("#map-saved")).to_contain_text("QA место изменено")
        shot(page,"map","persisted_after_reload")
        page.locator("#map-saved button:has-text('Удалить')").first.click()
        expect(page.locator("#map-saved")).to_contain_text("Сохранённых мест пока нет")
        assert not api.places
        shot(page,"map","deleted")

    def shared_scenario(page):
        go(page,"shared")
        expect(page.locator("#sh-new-title")).to_be_visible(timeout=12000)
        shot(page,"shared","opened")
        page.locator("#sh-new-title").fill("QA общий список")
        page.locator("#sh-new-kind").select_option("shop")
        page.locator('#shared-list .sh-new button[aria-label="Создать"]').click()
        expect(page.locator("#shared-list .sh-head")).to_contain_text("QA общий список")
        assert api.lists and api.lists[0]["title"]=="QA общий список"
        shot(page,"shared","created")
        # Creation opens member picker. Simulate a pending invite and verify UI.
        expect(page.locator("#shared-list .sh-pick")).to_be_visible(timeout=11000)
        page.locator("#shared-list .sh-pick button:has-text('QA участник')").click()
        expect(page.locator("#shared-list .sh-people")).to_contain_text("QA участник")
        assert any(x["uid"]==900222 and x["status"]=="invited"
                   for x in api.lists[0]["members"])
        shot(page,"shared","invite_pending")
        if page.locator("#shared-list .sh-pick").count():
            page.locator("#shared-list .sh-pick button:has-text('Ок')").click()

        expect(page.locator("#sh-add-in")).to_be_visible(timeout=10000)
        page.locator("#sh-add-in").fill("QA общий пункт")
        page.locator("#sh-add-quantity").fill("2.5")
        page.locator("#sh-add-unit").select_option("кг")
        page.locator("#shared-list .sh-add-submit").click()
        expect(page.locator("#sh-item-1")).to_contain_text("QA общий пункт")
        assert api.lists[0]["items"][0]["quantity"]=="2.5"
        assert api.lists[0]["items"][0]["unit"]=="кг"
        shot(page,"shared","item_created_quantity")
        page.locator('#sh-item-1 button[aria-label="Изменить пункт"]').click()
        expect(page.locator("#sh-item-1")).to_contain_text("QA пункт изменён")
        assert api.lists[0]["items"][0]["text"]=="QA пункт изменён"
        shot(page,"shared","item_edited")
        page.locator("#sh-item-1 .shop-check").click()
        expect(page.locator("#sh-item-1")).to_have_class(re.compile(r"\bdone\b"))
        assert api.lists[0]["items"][0]["done"] is True
        shot(page,"shared","marked_done")
        page.reload(wait_until="domcontentloaded",timeout=30000)
        go(page,"shared")
        expect(page.locator("#shared-list .sh-card")).to_contain_text("QA общий список")
        page.locator("#shared-list .sh-card").click()
        expect(page.locator("#sh-item-1")).to_contain_text("QA пункт изменён")
        shot(page,"shared","persisted_after_reload")
        page.locator("#sh-item-1 button.del").click()
        expect(page.locator("#sh-item-1")).to_have_count(0)
        assert api.lists[0]["items"]==[]
        shot(page,"shared","item_deleted")
        page.locator("#shared-list button:has-text('Удалить список')").click()
        expect(page.locator("#shared-list .sh-card")).to_have_count(0)
        assert not api.lists
        shot(page,"shared","list_deleted")

    pw=None
    try:
        pw=sync_playwright().start()
        browser=pw.chromium.launch(
            headless=True,executable_path="/usr/bin/chromium",
            args=["--no-sandbox","--disable-dev-shm-usage",
                  "--disable-background-networking","--no-first-run",
                  "--host-resolver-rules=MAP * ~NOTFOUND"])
        context=browser.new_context(viewport={"width":390,"height":844},
             is_mobile=True,has_touch=True,locale="ru-RU",service_workers="block")
        context.add_init_script(SDK)
        context.route("**/*",fulfill)
        page=context.new_page()
        page.set_default_timeout(11000)
        page.on("pageerror",lambda e:errors.append(str(e)[:1600]))
        page.on("dialog",lambda d:d.accept("QA пункт изменён") if d.type=="prompt" else d.accept())
        page.goto(ORIGIN+"/miniapp",wait_until="domcontentloaded",timeout=30000)
        assert page.evaluate("navigator.onLine") is True
        map_scenario(page)
        shared_scenario(page)
        assert len(phases)==15,phases
        for prefix,methods in (("/api/map/places",["GET","POST","PATCH","DELETE"]),
                                ("/api/shared",["GET","POST","PATCH","DELETE"])):
            reqs=[x for x in api.requests if str(x["path"]).startswith(prefix)]
            assert all(any(q["method"]==m for q in reqs) for m in methods),(prefix,reqs)
        assert any(x["path"]=="/api/shared/1/invite" and x["method"]=="POST"
                   for x in api.requests),api.requests
        assert any(x["path"]=="/api/shared/1/items" and x["method"]=="POST"
                   for x in api.requests),api.requests
        assert not errors,errors
        report["passed"]=True
        context.close();browser.close()
    except Exception as exc:
        report["error"]=type(exc).__name__+": "+str(exc)
        report["traceback"]=traceback.format_exc(limit=8)
        if "page" in locals() and not page.is_closed():
            try:
                page.screenshot(path=str(shots/"failure.png"),full_page=False,timeout=7000)
                (out/"failure.html").write_text(page.content()[:1000000],encoding="utf-8")
            except Exception as shot_error:
                report["snapshot_error"]=str(shot_error)[:500]
        print(report["traceback"],file=sys.stderr)
    finally:
        if pw is not None:
            try:pw.stop()
            except Exception:pass
        (out/"report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2),
                                      encoding="utf-8")
        print("UI_MAP_SHARED="+("PASS" if report["passed"] else "FAIL"))
        print("PHASES="+str(len(phases)))
        print("API_CALLS="+str(len(api.requests)))
        print("PAGE_ERRORS="+json.dumps(errors[:4],ensure_ascii=False))
        print("SCREENSHOTS="+str(shots))
        if report.get("error"):print("ERROR="+report["error"])
    return 0 if report["passed"] else 1

if __name__=="__main__":
    raise SystemExit(main())

"""Test production route definitions using the candidate shared_core and temporary DB."""
import ast
import asyncio
import importlib.util
import json
import os
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

@pytest.fixture
def api(tmp_path):
    override = os.environ.get("NPCORE_TEST_SHARED_CORE")
    bot_dir = os.environ.get("NPCORE_BOT_DIR")
    if override:
        path = Path(override)
    elif bot_dir:
        path = Path(bot_dir) / "shared_core.py"
    else:
        sibling = Path(__file__).resolve().parent.parent / "telegram-bot" / "shared_core.py"
        path = sibling if sibling.is_file() else Path(__file__).with_name("qa_bot_snapshot") / "shared_core.py"
    spec=importlib.util.spec_from_file_location("schedule_api_core",path)
    core=importlib.util.module_from_spec(spec);spec.loader.exec_module(core)
    core.DB_PATH=tmp_path/"shared.sqlite";core.USERS_PATH=tmp_path/"users.json"
    core.USERS_PATH.write_text(json.dumps({str(x):{"name":str(x)} for x in (1,2,3)}))
    core._now=lambda:1000.
    core.init_db();lid=core.create_list(1,"Список")
    core.invite(lid,1,2);core.respond_invite(lid,2,True)
    app=FastAPI()
    @app.middleware("http")
    async def auth(req,call_next):
        uid=req.headers.get("X-Test-UID")
        if uid in ("1","2","3"):req.state.uid=int(uid)
        return await call_next(req)
    ns={"app":app,"Request":Request,"HTTPException":HTTPException,"JSONResponse":JSONResponse,"asyncio":asyncio,"_shared":lambda:core}
    names={"_shared_uid","_shared_call","_shared_schedule_core","api_shared_list_schedules","api_shared_list_schedule_create","api_shared_list_schedule_cancel"}
    tree=ast.parse(Path(__file__).with_name("dashboard.py").read_text())
    nodes=[n for n in tree.body if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef)) and n.name in names]
    exec(compile(ast.Module(body=nodes,type_ignores=[]),"dashboard.py","exec"),ns)
    with TestClient(app) as client:yield client,core,lid

def body():
    return {"recipients":[2],"due_at":1100,"repeat_kind":"once","only_open":True,"request_id":"a"*32}

def test_recipient_and_author_cancel(api):
    c,core,lid=api;url=f"/api/shared/{lid}/list-schedules"
    h={"X-Test-UID":"1"};m={"X-Test-UID":"2"}
    r=c.post(url,json=body(),headers=h).json();assert r["ok"]
    assert c.post(url,json=body(),headers=h).json()["changed"] is False
    detail=c.get(url,headers=m);assert detail.headers["cache-control"]=="no-store"
    assert detail.json()["schedules"][0]["creator_uid"]==1
    assert c.delete(url+"/"+str(r["ids"][0]),headers=m).json()["changed"]
    assert c.get(url,headers=h).json()["schedules"]==[]

def test_auth_and_forged_recipient(api):
    c,core,lid=api;url=f"/api/shared/{lid}/list-schedules"
    assert c.get(url).status_code==403
    assert c.post(url,json=body(),headers={"X-Test-UID":"3"}).status_code==403
    assert c.post(url,json=dict(body(),recipients=[3]),headers={"X-Test-UID":"1"}).status_code==403
    assert c.post(url,json=dict(body(),uid=2),headers={"X-Test-UID":"1"}).status_code==422
    assert c.get(url,headers={"X-Test-UID":"1"}).json()["schedules"]==[]

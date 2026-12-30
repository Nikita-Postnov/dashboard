"""Entry-point tests: temporary synthetic state and two verified identities."""
import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from fastapi import FastAPI
from fastapi.testclient import TestClient
import nprunner_api as n

ORIGIN={"Origin":"https://runner.invalid"}
AUTH=lambda uid:{**ORIGIN,"X-Test-Verified":str(uid)}

class TestRunner(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        p=Path(self.temp.name);self.legacy=p/"old.json"
        self.old={"player_1":{"best":321,"wallet":100,"owned":{"default":True},"upgrades":{"coinValue":2},"consumables":{"revive":3}},
                  "player_2":{"wallet":19,"consumables":{"revive":1}}}
        self.legacy.write_text(json.dumps(self.old));self.before=self.legacy.read_bytes()
        self.ach=p/"old_ach.json"; self.ach.write_text(json.dumps({"player_1":{"score":432,"coins":9999,"games":7,"achievements":["firstRun"]},"player_2":{"score":10,"games":1}}));self.ach_before=self.ach.read_bytes()
        app=FastAPI();app.include_router(n.router(n.Store(p/"runner.sqlite3",self.legacy,self.ach),
            lambda r:int(r.headers["X-Test-Verified"]) if r.headers.get("X-Test-Verified") in ("1","2","3") else None))
        self.clients=[TestClient(app,base_url="https://runner.invalid") for _ in range(3)]
        self.a,self.b,self.g=self.clients
    def login(self,c,uid): return c.post(n.PREFIX+"/session",headers=AUTH(uid)).json()
    def post(self,c,path,payload): return c.post(n.PREFIX+path,json=payload,headers=ORIGIN)
    def test_guest_and_legacy_routes_closed(self):
        self.assertEqual(self.g.get(n.PREFIX+"/state").status_code,401)
        self.assertEqual(self.g.post(n.PREFIX+"/session",headers=ORIGIN).status_code,403)
        self.assertEqual(self.g.get("/api/nprunner/state/player_1").status_code,410)
        self.assertEqual(self.g.post("/api/achievements/player_1",json={"score":999}).status_code,410)
        self.assertEqual(self.g.get("/api/leaderboard").status_code,410)
        self.assertEqual(self.legacy.read_bytes(),self.before)
    def test_verified_migration_isolation_and_spending(self):
        a,b=self.login(self.a,1),self.login(self.b,2)
        self.assertEqual(a["state"]["wallet"],100);self.assertEqual(a["state"]["consumables"]["revive"],3)
        self.assertEqual(a["state"]["best"],432);self.assertEqual(a["state"]["stats"]["runs"],7);self.assertTrue(a["state"]["achievements"]["firstRun"])
        self.assertEqual(self.ach.read_bytes(),self.ach_before)
        self.assertEqual(b["state"]["wallet"],19);self.assertNotEqual(a["profile"],b["profile"])
        changed=copy.deepcopy(a["state"]);changed["wallet"]=60;changed["consumables"]["revive"]=2
        args={"rev":a["rev"],"mutation":"m001abcdefghijklmnop","state":changed}
        v=self.post(self.a,"/state",args);self.assertEqual(v.status_code,200)
        self.assertEqual(v.json()["state"]["wallet"],60);self.assertEqual(v.json()["state"]["consumables"]["revive"],2)
        self.assertTrue(self.post(self.a,"/state",args).json()["replay"])
        changed["wallet"]=75
        self.assertEqual(self.post(self.a,"/state",args).status_code,409)
        args["mutation"]="m002abcdefghijklmnop"
        self.assertEqual(self.post(self.a,"/state",args).status_code,409)
        self.assertEqual(self.b.get(n.PREFIX+"/state").json()["state"]["wallet"],19)
        self.assertEqual(self.legacy.read_bytes(),self.before)
    def test_stale_second_device_conflict(self):
        a=self.login(self.a,1);self.login(self.b,1)
        s=copy.deepcopy(a["state"]);s["wallet"]=30
        self.assertEqual(self.post(self.a,"/state",{"rev":0,"mutation":"m003abcdefghijklmnop","state":s}).status_code,200)
        s["wallet"]=200
        r=self.post(self.b,"/state",{"rev":0,"mutation":"m004abcdefghijklmnop","state":s})
        self.assertEqual(r.status_code,409);self.assertEqual(r.json()["state"]["wallet"],30)
    def test_no_external_cookie_mutation_or_unbounded_values(self):
        a=self.login(self.a,1)
        args={"rev":0,"mutation":"m005abcdefghijklmnop","state":a["state"]}
        self.assertEqual(self.a.post(n.PREFIX+"/state",json=args,headers={"Origin":"https://other.invalid"}).status_code,403)
        for val in (-1,True,10**20):
            args["state"]["wallet"]=val
            self.assertEqual(self.post(self.a,"/state",args).status_code,400)
        self.assertEqual(self.a.post(n.PREFIX+"/state",content=b"x"*33000,headers=ORIGIN).status_code,413)
    def test_private_group_daily_rating_and_run_replay(self):
        self.login(self.a,1);self.login(self.b,2);self.login(self.g,3)
        g=self.post(self.a,"/groups/create",{"alias":"Синий"}).json();gid=g["id"]
        self.assertEqual(self.g.get(n.PREFIX+"/groups/"+gid+"/rating").status_code,404)
        self.assertEqual(self.post(self.b,"/groups/join",{"alias":"Зелёный","code":g["code"]}).status_code,200)
        self.assertEqual(self.a.get(n.PREFIX+"/daily").json(),self.b.get(n.PREFIX+"/daily").json())
        nonce="run001abcdefghijklmn"
        with patch.object(n.time,"time",return_value=2000000000):
            # session would have expired; keep time relative to current instead
            pass
        start=self.post(self.b,"/run/start",{"mode":"daily","nonce":nonce}).json()
        self.assertEqual(start,self.post(self.b,"/run/start",{"mode":"daily","nonce":nonce}).json())
        args={"runId":start["runId"],"score":1000,"coins":3,"durationMs":1000}
        self.assertEqual(self.post(self.a,"/run/finish",args).status_code,404)
        self.assertEqual(self.post(self.b,"/run/finish",args).status_code,200)
        self.assertTrue(self.post(self.b,"/run/finish",args).json()["replay"])
        args["score"]=1001
        self.assertEqual(self.post(self.b,"/run/finish",args).status_code,409)
        rating=self.a.get(n.PREFIX+"/groups/"+gid+"/rating").json()
        self.assertEqual(rating["rating"],"client_reported");self.assertEqual(rating["rows"][0]["alias"],"Зелёный")
        self.assertEqual(rating["rows"][0]["todayScore"],1000)
        self.assertTrue(all(set(r)=={"alias","weekScore","todayScore","self"} for r in rating["rows"]))
        self.assertEqual(self.post(self.b,"/groups/"+gid+"/leave",{}).status_code,200)
        self.assertEqual(self.b.get(n.PREFIX+"/groups/"+gid+"/rating").status_code,404)
    def test_session_expiry_does_not_change_wallet(self):
        state=self.login(self.a,1)
        import sqlite3
        with sqlite3.connect(Path(self.temp.name)/"runner.sqlite3") as c: c.execute("UPDATE sessions SET expires=0")
        state["state"]["wallet"]=1
        self.assertEqual(self.post(self.a,"/state",{"rev":0,"mutation":"m006abcdefghijklmnop","state":state["state"]}).status_code,401)
        self.assertEqual(self.login(self.a,1)["state"]["wallet"],100)
    def test_invalid_legacy_is_not_rewritten(self):
        self.legacy.write_text("{bad")
        r=self.a.post(n.PREFIX+"/session",headers=AUTH(1))
        self.assertEqual(r.status_code,503);self.assertEqual(self.legacy.read_text(),"{bad")

if __name__=="__main__":unittest.main()

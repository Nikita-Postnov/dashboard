"""Private, versioned NP Runner persistence. Scores are client reported."""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import sqlite3
import stat
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

COOKIE = "nprunner_session_v2"
PREFIX = "/api/nprunner/v2"
LIMIT = 2_000_000_000
SKINS = {"default", "emerald", "crimson", "gold", "ice"}
UPGRADES = {"shieldPlus", "magnetPlus", "boostPlus", "powerChance", "coinValue"}
ACHIEVEMENTS = {"firstRun", "score5000", "coins80", "richWallet", "power25", "score10000",
                "survival60", "survival180", "coins200", "runs10", "runs50", "noDamage"}
MODES = {"classic", "timeattack", "hardcore", "zen", "nopower", "daily"}
STATS = {"runs", "totalCoins", "totalScore", "totalDistance", "powerups", "bestDifficulty"}
MISSIONS = {"coins40", "score5000", "jumps12", "slides10", "powerups3", "patterns18"}
CHALLENGES = {"coins50", "survive90", "score8000", "power5", "runs3"}
RANDOM_ID = re.compile(r"[A-Za-z0-9_-]{16,80}\Z")
ALIAS = re.compile(r"[\w .-]{1,24}\Z", flags=re.UNICODE)
DAY = re.compile(r"\d{4}-\d{2}-\d{2}\Z")

def fail(status, detail): raise HTTPException(status, detail)
def _dump(v): return json.dumps(v, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
def _hash(v): return hashlib.sha256(v.encode()).hexdigest()
def _now(): return datetime.now(timezone.utc)
def _date(): return _now().date().isoformat()
def _week(): return (_now().date()-timedelta(days=_now().weekday())).isoformat()
def seed_for(day): return "nprunner-daily-v1:" + day
def _id(v):
    if not isinstance(v, str) or not RANDOM_ID.fullmatch(v): fail(400,"invalid_id")
    return v
def _int(v,limit=LIMIT):
    if type(v) is not int or v<0 or v>limit: fail(400,"invalid_number")
    return v
def _map(v):
    if not isinstance(v,dict): fail(400,"invalid_object")
    return v
def _keys(v,keys):
    v=_map(v)
    if any(k not in keys for k in v): fail(400,"unknown_field")
    return v
def _bool(v):
    if type(v) is not bool: fail(400,"invalid_bool")
    return v
def _day(v):
    if v=="": return v
    if not isinstance(v,str) or not DAY.fullmatch(v): fail(400,"invalid_date")
    try:
        date=datetime.strptime(v,"%Y-%m-%d").date()
        if date > _now().date()+timedelta(days=1): fail(400,"future_date")
    except ValueError: fail(400,"invalid_date")
    return v
def _enum(v,values):
    if not isinstance(v,str) or v not in values: fail(400,"invalid_choice")
    return v

def normalize_state(v):
    v=_keys(v,{"best","wallet","owned","selected","upgrades","consumables","achievements","modeRecords",
               "selectedMode","stats","mission","dailyReward","dailyChallenge"})
    def numbers(key,keys,limit=LIMIT):
        return {k:_int(n,limit) for k,n in _keys(v.get(key,{}),keys).items()}
    def flags(key,keys):
        return {k:_bool(n) for k,n in _keys(v.get(key,{}),keys).items() if _bool(n)}
    owned=flags("owned",SKINS); owned["default"]=True
    selected=_enum(v.get("selected","default"),SKINS)
    if selected not in owned: fail(400,"skin_not_owned")
    out={"best":_int(v.get("best",0)),"wallet":_int(v.get("wallet",0)),
         "owned":owned,"selected":selected,"upgrades":numbers("upgrades",UPGRADES,3),
         "consumables":numbers("consumables",{"revive"},5),"achievements":flags("achievements",ACHIEVEMENTS),
         "modeRecords":numbers("modeRecords",MODES),"selectedMode":_enum(v.get("selectedMode","classic"),MODES),
         "stats":numbers("stats",STATS)}
    mission=v.get("mission")
    if mission is not None:
        mission=_keys(mission,{"id","completed"})
        mission={"id":_enum(mission.get("id"),MISSIONS),"completed":_bool(mission.get("completed",False))}
    out["mission"]=mission
    daily=_keys(v.get("dailyReward",{}),{"lastClaimDate","streak"})
    out["dailyReward"]={"lastClaimDate":_day(daily.get("lastClaimDate","")),"streak":_int(daily.get("streak",0),10000)}
    challenge=v.get("dailyChallenge")
    if challenge is not None:
        challenge=_keys(challenge,{"date","id","completed","runsToday","powerupsRun"})
        challenge={"date":_day(challenge.get("date","")),"id":_enum(challenge.get("id"),CHALLENGES),
                   "completed":_bool(challenge.get("completed",False)),"runsToday":_int(challenge.get("runsToday",0),10000),
                   "powerupsRun":_int(challenge.get("powerupsRun",0),10000)}
    out["dailyChallenge"]=challenge
    return out

def _legacy_read(path):
    if path is None: return {}
    try: fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    except FileNotFoundError: return {}
    with os.fdopen(fd,"rb") as f:
        if not stat.S_ISREG(os.fstat(f.fileno()).st_mode): fail(503,"legacy_unavailable")
        try: raw=json.load(f)
        except (ValueError,OSError): fail(503,"legacy_unavailable")
    if not isinstance(raw,dict): fail(503,"legacy_unavailable")
    return raw

def _legacy_snapshot(path,uid,legacy_achievements=None):
    # Existing unauthenticated JSON files are never overwritten or used for rating.
    # Preserve only the verified account's saved snapshot, no local balance merge.
    old=_legacy_read(path).get("player_"+str(uid),{})
    if not isinstance(old,dict): fail(503,"legacy_unavailable")
    # Legacy accepted unknown keys; discard unknown schema only in copy, original intact.
    result={}
    for key in ("best","wallet"):
        value=old.get(key,0)
        if type(value) is not int or not 0<=value<=LIMIT: fail(503,"legacy_requires_review")
        result[key]=value
    for key,allowed,limit in (("owned",SKINS,None),("upgrades",UPGRADES,3),("consumables",{"revive"},5),
                              ("achievements",ACHIEVEMENTS,None),("modeRecords",MODES,LIMIT)):
        group=old.get(key,{})
        if not isinstance(group,dict): fail(503,"legacy_requires_review")
        result[key]={}
        for k,v in group.items():
            if k not in allowed: continue
            if limit is None:
                if v: result[key][k]=True
            elif type(v) is int and 0<=v<=limit: result[key][k]=v
            else: fail(503,"legacy_requires_review")
    chosen=old.get("selected","default")
    result["selected"]=chosen if chosen in SKINS and (chosen=="default" or chosen in result["owned"]) else "default"
    mode=old.get("selectedMode","classic")
    result["selectedMode"]=mode if mode in MODES else "classic"
    # The separate legacy score file contains best run stats rather than current
    # money. Import only recognized permanent achievements, personal best, and
    # finished-run count. Never credit legacy coins or old public rankings.
    hist=_legacy_read(legacy_achievements).get("player_"+str(uid),{})
    if not isinstance(hist,dict): fail(503,"legacy_unavailable")
    score=hist.get("score",0); games=hist.get("games",0)
    if type(score) is not int or type(games) is not int or not (0<=score<=LIMIT and 0<=games<=LIMIT):
        fail(503,"legacy_requires_review")
    achievements=hist.get("achievements",[])
    if not isinstance(achievements,list): fail(503,"legacy_requires_review")
    result["best"]=max(result["best"],score)
    result["stats"]={"runs":games}
    result["achievements"].update({x:True for x in achievements if isinstance(x,str) and x in ACHIEVEMENTS})
    return normalize_state(result)

def merge_permanent(old,new):
    # Spendable values deliberately come exclusively from the validated revision.
    out=dict(new)
    out["best"]=max(old["best"],new["best"])
    for key in ("owned","achievements"):
        out[key]={**old[key],**new[key]}
    for key in ("upgrades","modeRecords","stats"):
        out[key]={k:max(old[key].get(k,0),new[key].get(k,0)) for k in old[key].keys()|new[key].keys()}
    if old["dailyReward"]["lastClaimDate"]>new["dailyReward"]["lastClaimDate"]:
        out["dailyReward"]=old["dailyReward"]
    a,b=old.get("dailyChallenge"),new.get("dailyChallenge")
    if a and (not b or a["date"]>b["date"]): out["dailyChallenge"]=a
    elif a and b and a["date"]==b["date"]:
        out["dailyChallenge"]={**a,"completed":a["completed"] or b["completed"],
                               "runsToday":max(a["runsToday"],b["runsToday"]),"powerupsRun":b["powerupsRun"]}
    return out

SCHEMA="""
CREATE TABLE IF NOT EXISTS players(uid INTEGER PRIMARY KEY, profile TEXT NOT NULL UNIQUE, rev INTEGER NOT NULL, state TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES players(uid), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS changes(uid INTEGER NOT NULL REFERENCES players(uid), id TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(uid,id));
CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES players(uid), nonce TEXT NOT NULL, mode TEXT NOT NULL,
    day TEXT NOT NULL, started INTEGER NOT NULL, score INTEGER, coins INTEGER, duration INTEGER, UNIQUE(uid,nonce));
CREATE TABLE IF NOT EXISTS friend_groups(id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES players(uid), code_hash TEXT NOT NULL UNIQUE,
   expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members(group_id TEXT NOT NULL REFERENCES friend_groups(id) ON DELETE CASCADE,
   uid INTEGER NOT NULL REFERENCES players(uid), alias TEXT NOT NULL, joined INTEGER NOT NULL,
   PRIMARY KEY(group_id,uid), UNIQUE(group_id,alias));
CREATE INDEX IF NOT EXISTS run_day_idx ON runs(uid,day,mode);
"""
class Store:
    def __init__(self,db,legacy,legacy_achievements=None): self.db=Path(db); self.legacy=Path(legacy); self.legacy_achievements=Path(legacy_achievements) if legacy_achievements else None
    @contextmanager
    def transaction(self):
        if self.db.is_symlink(): fail(503,"storage_unavailable")
        try:
            fd=os.open(self.db,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600)
        except FileExistsError: pass
        else: os.close(fd)
        if self.db.is_symlink() or not self.db.is_file(): fail(503,"storage_unavailable")
        conn=sqlite3.connect(self.db,timeout=5,isolation_level=None)
        conn.row_factory=sqlite3.Row
        try:
            conn.execute("PRAGMA foreign_keys=ON")
            conn.executescript(SCHEMA)
            conn.execute("BEGIN IMMEDIATE")
            yield conn
            conn.execute("COMMIT")
        except BaseException:
            if conn.in_transaction: conn.execute("ROLLBACK")
            raise
        finally: conn.close()
    def player(self,c,uid):
        p=c.execute("SELECT * FROM players WHERE uid=?",(uid,)).fetchone()
        if p is None:
            state=_legacy_snapshot(self.legacy,uid,self.legacy_achievements)
            c.execute("INSERT INTO players VALUES(?,?,0,?)",(uid,secrets.token_urlsafe(18),_dump(state)))
            p=c.execute("SELECT * FROM players WHERE uid=?",(uid,)).fetchone()
        return p
    def snapshot(self,p): return {"profile":p["profile"],"rev":p["rev"],"state":json.loads(p["state"])}
    def authenticate(self,c,request):
        token=request.cookies.get(COOKIE,"")
        if not RANDOM_ID.fullmatch(token): fail(401,"not_signed_in")
        row=c.execute("SELECT uid FROM sessions WHERE token_hash=? AND expires>?",(_hash(token),int(time.time()))).fetchone()
        if row is None: fail(401,"not_signed_in")
        return row["uid"]

async def body(request):
    # Bound actual streamed bytes (not only Content-Length, which may be absent).
    data=bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data)>32*1024: fail(413,"request_too_large")
    try:
        def unique(pairs):
            obj={}
            for k,v in pairs:
                if k in obj: raise ValueError
                obj[k]=v
            return obj
        return _map(json.loads(data,object_pairs_hook=unique,parse_constant=lambda _: (_ for _ in ()).throw(ValueError())))
    except (ValueError,TypeError): fail(400,"invalid_json")

def origin_check(request):
    # The tunnel terminates TLS upstream. Browser Origin must still be HTTPS
    # and same Host; never accept arbitrary cross-origin cookie mutations.
    origin=request.headers.get("origin","")
    u=urlsplit(origin)
    if u.scheme!="https" or u.netloc.lower()!=request.headers.get("host","").lower() or u.path or u.query or u.fragment:
        fail(403,"invalid_origin")

def response(payload,status=200):
    return JSONResponse(payload,status_code=status,headers={"Cache-Control":"no-store"})

def router(store,verify_launch):
    api=APIRouter()
    @api.post(PREFIX+"/session")
    async def session(request:Request):
        origin_check(request)
        uid=verify_launch(request)
        if type(uid) is not int or uid<=0: fail(403,"launch_required")
        token=secrets.token_urlsafe(32)
        with store.transaction() as c:
            p=store.player(c,uid)
            c.execute("DELETE FROM sessions WHERE expires<=?",(int(time.time()),))
            old=request.cookies.get(COOKIE,"")
            if RANDOM_ID.fullmatch(old): c.execute("DELETE FROM sessions WHERE token_hash=?",(_hash(old),))
            c.execute("INSERT INTO sessions VALUES(?,?,?)",(_hash(token),uid,int(time.time())+8*3600))
            out=response(store.snapshot(p))
        out.set_cookie(COOKIE,token,max_age=8*3600,path=PREFIX,secure=True,httponly=True,samesite="strict")
        return out
    @api.get(PREFIX+"/state")
    def get_state(request:Request):
        if not RANDOM_ID.fullmatch(request.cookies.get(COOKIE,"")): fail(401,"not_signed_in")
        with store.transaction() as c:
            uid=store.authenticate(c,request)
            return response(store.snapshot(store.player(c,uid)))
    @api.post(PREFIX+"/state")
    async def set_state(request:Request):
        origin_check(request)
        v=_keys(await body(request),{"rev","mutation","state"})
        uid=None; rev=_int(v.get("rev")); mutation=_id(v.get("mutation")); new=normalize_state(v.get("state"))
        digest=_hash(_dump({"rev":rev,"state":new}))
        with store.transaction() as c:
            uid=store.authenticate(c,request); p=store.player(c,uid)
            old=c.execute("SELECT digest FROM changes WHERE uid=? AND id=?",(uid,mutation)).fetchone()
            if old:
                if old["digest"]!=digest: fail(409,"mutation_reused")
                return response({**store.snapshot(p),"replay":True})
            if p["rev"]!=rev: return response({**store.snapshot(p),"detail":"revision_conflict"},409)
            state=merge_permanent(json.loads(p["state"]),new)
            c.execute("UPDATE players SET rev=rev+1,state=? WHERE uid=?",(_dump(state),uid))
            c.execute("INSERT INTO changes VALUES(?,?,?)",(uid,mutation,digest))
            return response(store.snapshot(store.player(c,uid)))
    @api.get(PREFIX+"/daily")
    def daily():
        day=_date()
        return response({"day":day,"seed":seed_for(day),"duration":90,"rating":"client_reported"})
    @api.post(PREFIX+"/run/start")
    async def start_run(request:Request):
        origin_check(request); v=_keys(await body(request),{"mode","nonce"})
        mode=_enum(v.get("mode"),MODES); nonce=_id(v.get("nonce"))
        with store.transaction() as c:
            uid=store.authenticate(c,request)
            row=c.execute("SELECT * FROM runs WHERE uid=? AND nonce=?",(uid,nonce)).fetchone()
            if row is None:
                day=_date(); rid=secrets.token_urlsafe(18)
                c.execute("INSERT INTO runs(id,uid,nonce,mode,day,started) VALUES(?,?,?,?,?,?)",(rid,uid,nonce,mode,day,int(time.time())))
                row=c.execute("SELECT * FROM runs WHERE id=?",(rid,)).fetchone()
            elif row["mode"]!=mode: fail(409,"nonce_reused")
            return response({"runId":row["id"],"day":row["day"],"seed":seed_for(row["day"]) if mode=="daily" else None})
    @api.post(PREFIX+"/run/finish")
    async def finish_run(request:Request):
        origin_check(request); v=_keys(await body(request),{"runId","score","coins","durationMs"})
        rid=_id(v.get("runId")); score=_int(v.get("score"),10_000_000); coins=_int(v.get("coins"),100_000)
        duration=_int(v.get("durationMs"),7_200_000)
        with store.transaction() as c:
            uid=store.authenticate(c,request)
            r=c.execute("SELECT * FROM runs WHERE id=? AND uid=?",(rid,uid)).fetchone()
            if r is None: fail(404,"run_not_found")
            if r["score"] is not None:
                if (r["score"],r["coins"],r["duration"])!=(score,coins,duration): fail(409,"run_reused")
                return response({"ok":True,"replay":True})
            elapsed=int(time.time())-r["started"]
            if elapsed<0 or elapsed>7200 or duration>elapsed*1000+3000 or score>duration*15+5000:
                fail(400,"implausible_run")
            if r["mode"]=="daily" and (duration>95_000 or score>250_000): fail(400,"invalid_daily_run")
            c.execute("UPDATE runs SET score=?,coins=?,duration=? WHERE id=?",(score,coins,duration,rid))
            return response({"ok":True})
    def _alias(v):
        if not isinstance(v,str) or not ALIAS.fullmatch(v.strip()): fail(400,"invalid_alias")
        return v.strip()
    def _membership(c,uid,gid):
        row=c.execute("SELECT * FROM members WHERE group_id=? AND uid=?",(gid,uid)).fetchone()
        if row is None: fail(404,"group_not_found")
        return row
    @api.get(PREFIX+"/groups")
    def groups(request:Request):
        with store.transaction() as c:
            uid=store.authenticate(c,request)
            rows=c.execute("SELECT g.id,g.owner,m.alias FROM friend_groups g JOIN members m ON g.id=m.group_id WHERE m.uid=?",(uid,))
            return response({"groups":[{"id":r["id"],"alias":r["alias"],"owner":r["owner"]==uid} for r in rows]})
    @api.post(PREFIX+"/groups/create")
    async def create_group(request:Request):
        origin_check(request); alias=_alias(_keys(await body(request),{"alias"}).get("alias"))
        with store.transaction() as c:
            uid=store.authenticate(c,request)
            if c.execute("SELECT count(*) FROM members WHERE uid=?",(uid,)).fetchone()[0]>=10: fail(409,"group_limit")
            gid=secrets.token_urlsafe(18); code=secrets.token_urlsafe(18)
            c.execute("INSERT INTO friend_groups VALUES(?,?,?,?)",(gid,uid,_hash(code),int(time.time())+7*86400))
            c.execute("INSERT INTO members VALUES(?,?,?,?)",(gid,uid,alias,int(time.time())))
            return response({"id":gid,"code":code})
    @api.post(PREFIX+"/groups/join")
    async def join_group(request:Request):
        origin_check(request); v=_keys(await body(request),{"alias","code"}); alias=_alias(v.get("alias")); code=_id(v.get("code"))
        with store.transaction() as c:
            uid=store.authenticate(c,request)
            row=c.execute("SELECT id FROM friend_groups WHERE code_hash=? AND expires>?",(_hash(code),int(time.time()))).fetchone()
            if row is None: fail(404,"invite_not_found")
            gid=row["id"]
            if c.execute("SELECT 1 FROM members WHERE group_id=? AND uid=?",(gid,uid)).fetchone():
                return response({"id":gid})
            if c.execute("SELECT count(*) FROM members WHERE uid=?",(uid,)).fetchone()[0]>=10: fail(409,"group_limit")
            if c.execute("SELECT count(*) FROM members WHERE group_id=?",(gid,)).fetchone()[0]>=20: fail(409,"group_full")
            try: c.execute("INSERT INTO members VALUES(?,?,?,?)",(gid,uid,alias,int(time.time())))
            except sqlite3.IntegrityError: fail(409,"alias_taken")
            return response({"id":gid})
    @api.post(PREFIX+"/groups/{gid}/invite")
    def invite(gid:str,request:Request):
        origin_check(request); _id(gid)
        with store.transaction() as c:
            uid=store.authenticate(c,request); _membership(c,uid,gid)
            g=c.execute("SELECT owner FROM friend_groups WHERE id=?",(gid,)).fetchone()
            if g["owner"]!=uid: fail(403,"only_group_owner")
            code=secrets.token_urlsafe(18)
            c.execute("UPDATE friend_groups SET code_hash=?,expires=? WHERE id=?",(_hash(code),int(time.time())+7*86400,gid))
            return response({"code":code})
    @api.post(PREFIX+"/groups/{gid}/leave")
    def leave(gid:str,request:Request):
        origin_check(request); _id(gid)
        with store.transaction() as c:
            uid=store.authenticate(c,request); _membership(c,uid,gid)
            g=c.execute("SELECT owner FROM friend_groups WHERE id=?",(gid,)).fetchone()
            c.execute("DELETE FROM members WHERE group_id=? AND uid=?",(gid,uid))
            if g["owner"]==uid:
                next_owner=c.execute("SELECT uid FROM members WHERE group_id=? ORDER BY joined,uid LIMIT 1",(gid,)).fetchone()
                if next_owner: c.execute("UPDATE friend_groups SET owner=? WHERE id=?",(next_owner["uid"],gid))
                else: c.execute("DELETE FROM friend_groups WHERE id=?",(gid,))
            return response({"ok":True})
    @api.get(PREFIX+"/groups/{gid}/rating")
    def rating(gid:str,request:Request):
        _id(gid); day=_date(); week=_week()
        with store.transaction() as c:
            uid=store.authenticate(c,request); _membership(c,uid,gid)
            # Only explicit group members; daily results from this group's membership period.
            rows=c.execute("""SELECT m.uid,m.alias,COALESCE(SUM(d.best),0) week_score,
              COALESCE(MAX(CASE WHEN d.day=? THEN d.best ELSE 0 END),0) today_score
              FROM members m LEFT JOIN (SELECT r.uid,r.day,MAX(r.score) best FROM runs r
              JOIN members m2 ON r.uid=m2.uid AND m2.group_id=? AND r.started>=m2.joined
              WHERE r.mode='daily' AND r.day BETWEEN ? AND ? AND r.score IS NOT NULL GROUP BY r.uid,r.day) d
              ON m.uid=d.uid WHERE m.group_id=? GROUP BY m.uid,m.alias ORDER BY week_score DESC,m.alias""",
              (day,gid,week,day,gid)).fetchall()
            return response({"week":week,"day":day,"rating":"client_reported","rows":[
                {"alias":r["alias"],"weekScore":r["week_score"],"todayScore":r["today_score"],"self":r["uid"]==uid} for r in rows]})
    # Explicitly retire unsafe legacy URLs; no profile lookup or public identity leak.
    @api.get("/api/nprunner/state/{player_id}")
    @api.post("/api/nprunner/state/{player_id}")
    @api.get("/api/achievements/{player_id}")
    @api.post("/api/achievements/{player_id}")
    def retired(player_id:str): return response({"detail":"update_game"},410)
    @api.get("/api/leaderboard")
    def retired_rating(): return response({"detail":"private_rating_only"},410)
    return api

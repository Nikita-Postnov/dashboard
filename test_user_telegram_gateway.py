import hashlib
import dashboard as D
import android_app_api as A
import user_telegram_gateway as G
from test_android_user_pilot import pilot, enroll_full
from test_android_app_api import client, signed
from test_auth_signatures import keys

def test_user_chats_gateway_isolated_and_opt_in(pilot,monkeypatch):
    monkeypatch.delenv("NPCORE_USER_TELEGRAM_ENABLED",raising=False)
    owner,ob,oc=enroll_full(pilot,D._ADMIN_USER_ID)
    one,ab,ac=enroll_full(pilot,12345)
    two,bb,bc=enroll_full(pilot,67890)
    pilot.cookies.clear()
    url="/api/android/user-telegram/"
    assert url+"ui.js" not in pilot.get("/android/app",headers=ac).text
    assert pilot.get(url+"ui.js",headers=ac).status_code==404
    monkeypatch.setenv("NPCORE_USER_TELEGRAM_ENABLED","1")
    calls=[]
    async def fake(uid,device,payload):
        calls.append((uid,device,payload))
        if payload["op"]=="notification_status":
            return {"chats":[{"peer_id":"11","last_id":10,"unread":1,"text":"not returned","title":"private"}]}
        return {"state":"disconnected"}
    monkeypatch.setattr(G,"rpc",fake)
    assert url+"ui.js" in pilot.get("/android/app",headers=ac).text
    assert url+"ui.js" not in pilot.get("/android/app",headers=oc).text
    assert "/api/android/telegram/ui.js" not in pilot.get("/android/app",headers=ac).text
    assert pilot.get(url+"ui.js",headers=ac).status_code==200
    assert pilot.get(url+"ui.js",headers=oc).status_code==403
    assert pilot.get(url+"ui.js",headers=signed(12345)).status_code==403
    assert pilot.get("/api/android/telegram/ui.js",headers=ac).status_code==403
    aw={**ac,"Origin":A.FULL_ORIGIN,"Sec-Fetch-Site":"same-origin"}
    bw={**bc,"Origin":A.FULL_ORIGIN,"Sec-Fetch-Site":"same-origin"}
    assert pilot.post(url+"command",headers=aw,json={"op":"link_status"}).status_code==200
    assert calls[-1]==(12345,hashlib.sha256(one["token"].encode()).hexdigest(),{"op":"link_status"})
    assert pilot.post(url+"command",headers=bw,json={"op":"link_status"}).status_code==200
    assert calls[-1][0]==67890
    before=len(calls)
    for payload in ({"op":"catalog","owner":67890},{"op":"catalog","uid":67890},{"op":"link_begin","token":"fake"}):
        assert pilot.post(url+"command",headers=aw,json=payload).status_code==422
    assert pilot.post(url+"command",headers={**aw,"Origin":"https://evil.invalid"},json={"op":"catalog"}).status_code==403
    assert len(calls)==before
    result=pilot.post(url+"notification-status",headers=ab)
    assert result.status_code==200
    assert result.json()=={"chats":[{"peer_id":"11","last_id":10,"unread":1}]}
    assert pilot.post(url+"notification-status",headers={**ab,"X-NPCore-Notification-Preview":"full"}).status_code==422
    assert pilot.post(url+"notification-status",headers=ob).status_code in (401,403)
    assert pilot.post("/api/android/telegram/notification-status",headers=ab).status_code==403
    monkeypatch.setattr(D,"_gate_uid_ok",lambda uid:uid in (D._ADMIN_USER_ID,67890))
    assert pilot.post(url+"command",headers=aw,json={"op":"catalog"}).status_code in (401,403)
    assert pilot.post(url+"notification-status",headers=ab).status_code in (401,403)

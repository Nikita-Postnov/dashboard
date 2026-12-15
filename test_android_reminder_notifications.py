import sqlite3
import time

import pytest

import android_app_api as A
import android_reminder_notifications as N
import dashboard as D
from test_android_user_pilot import pilot, enroll_full
from test_android_app_api import client
from test_auth_signatures import keys


def make_db(path, now, owner):
    with sqlite3.connect(path) as c:
        c.executescript("""
        CREATE TABLE reminders(id INTEGER PRIMARY KEY, user_id INTEGER, chat_id INTEGER,
        text TEXT, kind TEXT, next_run_utc_ts INTEGER, enabled INTEGER, weekday_time_hhmm TEXT,
        interval_seconds INTEGER, escalate_count INTEGER DEFAULT 0, precompleted_due_ts INTEGER,
        pause_until_utc_ts INTEGER, attachments TEXT);
        CREATE TABLE reminder_delivery_attempts(reminder_id INTEGER, scheduled_ts INTEGER,
        state TEXT, completed_ts INTEGER, telegram_message_id INTEGER);
        CREATE TABLE rem_msgs(rem_id INTEGER,chat_id INTEGER,msg_id INTEGER,ts INTEGER);
        CREATE TABLE fired_action_claims(rem_id INTEGER,chat_id INTEGER,msg_id INTEGER,
        active INTEGER DEFAULT 1,PRIMARY KEY(chat_id,msg_id));
        CREATE TABLE reminder_schedule_audit(id INTEGER PRIMARY KEY,reminder_id INTEGER,user_id INTEGER,
        changed_at_utc_ts INTEGER,action TEXT,source TEXT,old_next_run_utc_ts INTEGER,new_next_run_utc_ts INTEGER);
        """)
        for rid,uid,kind,revision,enabled in [
            (1,owner,"once",now-120,0),(2,12345,"once",now-120,1),
            (3,owner,"every",now+86400,1),(4,owner,"once",now+180,1),
            (5,owner,"once",now-120,1),(6,owner,"once",now-120,1),
            (7,owner,"once",now-120,1),
        ]:
            c.execute("INSERT INTO reminders(id,user_id,chat_id,text,kind,next_run_utc_ts,enabled,interval_seconds,attachments) VALUES(?,?,?,?,?,?,?,?,?)",
                      (rid,uid,uid,"reminder-"+str(rid),kind,revision,enabled,3600 if kind=="every" else None,"[]"))
            c.execute("INSERT INTO reminder_delivery_attempts VALUES(?,?,?,?,?)",(rid,now-120,"sent",now-110,rid*100))
            if rid!=6:
                c.execute("INSERT INTO rem_msgs VALUES(?,?,?,?)",(rid,uid,rid*100,now-110))
        c.execute("INSERT INTO reminder_schedule_audit VALUES(?,?,?,?,?,?,?,?)",
                  (1,3,owner,now-109,"automatic_reschedule","telegram_delivery",now-120,now+86400))
        c.execute("INSERT INTO reminder_schedule_audit VALUES(?,?,?,?,?,?,?,?)",
                  (2,4,owner,now-100,"edit","dashboard",now-120,now+180))
        c.execute("INSERT INTO fired_action_claims VALUES(?,?,?,1)",(5,owner,500))
        # A newer acknowledged delivery must never resurrect an older notification.
        c.execute("INSERT INTO reminder_delivery_attempts VALUES(?,?,?,?,?)",(7,now-60,"sent",now-50,701))
        c.execute("INSERT INTO fired_action_claims VALUES(?,?,?,1)",(7,owner,701))
    return path


def key(row):
    return {k:row[k] for k in N.KEYS}


def test_delivery_scope_and_stale_revision(tmp_path):
    now=1_800_000_000
    path=make_db(tmp_path/"notices.db",now,42)
    with sqlite3.connect(path) as c:
        assert {r["id"] for r in N.occurrences(c,42,now)}=={1,3}
        assert [r["id"] for r in N.occurrences(c,12345,now)]==[2]
        item=next(r for r in N.occurrences(c,42,now) if r["id"]==3)
        assert N.current(c,42,key(item),now)==item
        assert N.current(c,12345,key(item),now) is None
        c.execute("UPDATE reminders SET next_run_utc_ts=? WHERE id=3",(now+172800,))
        assert N.current(c,42,key(item),now) is None
        assert 3 not in {r["id"] for r in N.occurrences(c,42,now)}


@pytest.mark.parametrize("value", [{}, {"id":1,"scheduled":2,"message":3,"revision":True},
                                   {"id":1,"scheduled":2,"message":3,"revision":4,"uid":42},
                                   {"id":1,"scheduled":2,"message":3,"revision":2**53}])
def test_invalid_occurrence(value):
    with pytest.raises(ValueError):
        N.identity(value)


def test_full_native_and_web_notification_actions(pilot,monkeypatch,tmp_path):
    now=int(time.time())
    db=make_db(tmp_path/"notices.db",now,D._ADMIN_USER_ID)
    monkeypatch.setattr(D,"DB_PATH",str(db))
    monkeypatch.setattr(D,"_tg_cleanup_rem_msgs",lambda rid:0)
    owner,owner_token,owner_cookie=enroll_full(pilot,D._ADMIN_USER_ID)
    user,user_token,user_cookie=enroll_full(pilot,12345)
    owner_headers={**owner_cookie,"Origin":A.FULL_ORIGIN,"Sec-Fetch-Site":"same-origin"}
    user_headers={**user_cookie,"Origin":A.FULL_ORIGIN,"Sec-Fetch-Site":"same-origin"}
    url="/api/android/reminder-notices"
    done="/api/android/reminder-notice-done"
    detail="/api/reminders/notification-detail"
    web_done="/api/reminders/notification-done"
    owner_items=pilot.get(url,headers=owner_token).json()["items"]
    user_items=pilot.get(url,headers=user_token).json()["items"]
    assert {i["id"] for i in owner_items}=={1,3}
    assert [i["id"] for i in user_items]==[2]
    once=key(next(i for i in owner_items if i["id"]==1))
    recurring=key(next(i for i in owner_items if i["id"]==3))
    assert pilot.post(detail,headers=user_headers,json=once).status_code==409
    assert pilot.post(done,headers=user_token,json=once).status_code==409
    assert pilot.post(detail,headers=owner_headers,json=once).json()["item"]["text"]=="reminder-1"
    assert pilot.post(detail,headers={**owner_headers,"Origin":"https://evil.invalid"},json=once).status_code==403
    assert pilot.post(done,headers=owner_token,json={**once,"uid":12345}).status_code==422
    assert pilot.post(done,headers=owner_token,json=once).json()["ok"]
    assert pilot.post(done,headers=owner_token,json=once).status_code==409
    assert pilot.post(done,headers=owner_token,json={**recurring,"revision":now+5}).status_code==409
    assert pilot.post(web_done,headers=owner_headers,json=recurring).json()["ok"]
    assert pilot.post(web_done,headers=owner_headers,json=recurring).status_code==409
    assert pilot.post(done,headers=user_token,json=key(user_items[0])).json()["ok"]
    with sqlite3.connect(db) as c:
        assert c.execute("SELECT enabled FROM reminders WHERE id=2").fetchone()[0]==0
        assert c.execute("SELECT next_run_utc_ts FROM reminders WHERE id=3").fetchone()[0]>=now+3600
        assert c.execute("SELECT COUNT(*) FROM rem_msgs WHERE rem_id IN (1,2,3)").fetchone()[0]==0

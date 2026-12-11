"""Authenticated creation and read-back smoke tests on synthetic storage only."""
import base64
import json
import inspect
from pathlib import Path
import sqlite3
import time
from datetime import datetime, timedelta, timezone

import pytest
import dashboard as D
from test_creation_attachments import attachment_client

MARK = "NPCore QA 20261211"
FOREIGN = {"X-Telegram-Init-Data": "uid:333"}
ANONYMOUS = {"X-Telegram-Init-Data": ""}
OWNER = {"X-Telegram-Init-Data": f"uid:{D._ADMIN_USER_ID}"}


@pytest.fixture
def isolated(attachment_client, monkeypatch, tmp_path):
    client, notes, todos, attach, db, wake = attachment_client
    for attr, initial in (
        ("_SHOP_PATH", []), ("_BDAY_PATH", []), ("_CHECKS_PATH", {}),
        ("_CHECKS_KIND_PATH", {}), ("_TEMPLATES_PATH", {}),
        ("_CD_PATH", {}), ("_SD_PATH", {}), ("_PLACES_PATH", []),
        ("_WORDS_PATH", []), ("_UI_PREFS_PATH", {}), ("_UIPREFS_PATH", {}),
        ("_USERS_JSON_PATH", {}),
    ):
        path = tmp_path / (attr.lower() + ".json")
        path.write_text(json.dumps(initial), encoding="utf-8")
        monkeypatch.setattr(D, attr, str(path))
    monkeypatch.setattr(D, "STORAGE_ROOT", tmp_path / "storage")
    D.STORAGE_ROOT.mkdir()
    monkeypatch.setattr(D, "VAULT_DB", str(tmp_path / "vault.db"))
    with sqlite3.connect(D.VAULT_DB) as c:
        c.execute("CREATE TABLE items (id INTEGER PRIMARY KEY, user_id INTEGER, title TEXT, nonce BLOB, blob BLOB, created INTEGER, favorite INTEGER DEFAULT 0)")
    # Productivity captures its Store at registration, so override its captured
    # path as well as dashboard.DB_PATH before calling its real routes.
    stores = {id(store): store for route in D.app.routes
              if getattr(route, "path", "").startswith("/api/productivity/")
              for store in [inspect.getclosurevars(route.endpoint).nonlocals.get("store")]
              if store is not None}
    assert stores
    for store in stores.values():
        monkeypatch.setattr(store, "path", str(db))
    source = Path(__file__).with_name("qa_bot_snapshot")
    for kind in ("shared", "subs", "watch"):
        monkeypatch.setattr(D, "_" + kind.upper() + "_CORE_PATH", str(source / (kind + "_core.py")))
        monkeypatch.setattr(D, "_" + kind + "_mod", None)
    return client, db, wake


def ok(response):
    assert response.status_code == 200, response.text
    result = response.json()
    assert result.get("ok"), result
    return result


def contains(response, marker=MARK):
    assert response.status_code == 200, response.text
    return marker in json.dumps(response.json(), ensure_ascii=False)


@pytest.mark.parametrize("section,post_path,get_path,payload", [
    ("notes", "/api/notes", "/api/notes", {"text": MARK, "tags": ["qa"]}),
    ("memes", "/api/notes", "/api/memes", {"text": MARK, "collection": "memes"}),
    ("tasks", "/api/todos", "/api/todos", {"text": MARK, "list": "QA"}),
    ("shopping", "/api/shop", "/api/shop", {"text": MARK}),
    ("expenses", "/api/expenses", "/api/expenses", {"amount": 12.34, "note": MARK}),
    ("meters", "/api/meters", "/api/meters", {"name": MARK, "kind": "other", "initial": 12.5}),
    ("colleagues", "/api/colleagues", "/api/colleagues", {"name": MARK, "position": "QA"}),
    ("birthdays", "/api/birthdays", "/api/birthdays", {"name": MARK, "day": 7, "month": 8, "birth_year": 1990}),
    ("countdowns", "/api/countdowns", "/api/countdowns", {"title": MARK, "date": "2027-01-01"}),
    ("since dates", "/api/since-dates", "/api/since-dates", {"title": MARK, "date": "2020-01-01"}),
    ("saved places", "/api/map/places", "/api/map/places", {"name": MARK, "lat": 60.1, "lon": 24.9}),
    ("projects", "/api/productivity/projects", "/api/productivity/projects", {"title": MARK}),
    ("financial goals", "/api/productivity/goals", "/api/productivity/goals", {"title": MARK, "target": 1000}),
    ("checklists", "/api/checks/create", "/api/checks", {"name": MARK}),
], ids=lambda v: v if isinstance(v,str) and not v.startswith("/") else None)
def test_create_and_read_back(isolated, section, post_path, get_path, payload):
    client, db, wake = isolated
    assert client.post(post_path, json=payload, headers=ANONYMOUS).status_code == 403
    assert not contains(client.get(get_path))
    result = client.post(post_path, json=payload)
    assert result.status_code == 200, result.text
    assert result.json().get("ok") is not False, result.text
    assert contains(client.get(get_path))
    assert not contains(client.get(get_path, headers=FOREIGN))
    if section == "memes":
        assert not contains(client.get("/api/notes"))
    if section == "notes":
        assert not contains(client.get("/api/memes"))


def test_reminder_create_and_persist(isolated):
    client, db, wake = isolated
    ts = int(time.time()) + 3600
    payload = {"text": MARK, "datetime": "", "at_ts": ts}
    assert client.post("/api/reminders", json=payload, headers=ANONYMOUS).status_code == 403
    created = ok(client.post("/api/reminders", json=payload))
    with sqlite3.connect(db) as c:
        assert c.execute("SELECT text,user_id,chat_id,next_run_utc_ts FROM reminders WHERE id=?", (created["id"],)).fetchone() == (MARK,111,111,ts)
    assert wake == [True]
    assert not client.post("/api/reminders", json=dict(payload,at_ts=1)).json()["ok"]
    with sqlite3.connect(db) as c:
        assert c.execute("SELECT COUNT(*) FROM reminders").fetchone()[0] == 1


def test_calendar_create_and_read_back(isolated):
    client, db, _ = isolated
    import personal_calendar
    day = datetime.now(timezone.utc) + timedelta(days=3)
    payload = {"text": MARK, "datetime": day.strftime("%Y-%m-%dT10:00")}
    assert client.post("/api/calendar/events", json=payload, headers=ANONYMOUS).status_code == 403
    result = ok(client.post("/api/calendar/events", json=payload))["event"]
    assert any(x["id"] == result["id"] and x["text"] == MARK for x in personal_calendar.list_month(db,111,day.year,day.month))
    assert not personal_calendar.list_month(db,333,day.year,day.month)


def test_checklist_items_and_subitems(isolated):
    client, _, _ = isolated
    ok(client.post("/api/checks/create", json={"name": MARK}))
    ok(client.post("/api/checks/add", json={"name": MARK, "text": "QA exercise: 10, 12, 14"}))
    rows = client.get("/api/checks").json()
    item = next(x for x in rows if x["name"] == MARK)["items"][0]
    assert item["t"] == "QA exercise" and [s["t"] for s in item["s"]] == ["10","12","14"]
    assert not contains(client.get("/api/checks",headers=FOREIGN))


def test_meter_readings(isolated):
    client, db, _ = isolated
    mid = ok(client.post("/api/meters",json={"name":MARK,"initial":10}))["id"]
    ok(client.post("/api/meters/readings",json={"items":[{"meter_id":mid,"value":15}]}))
    assert client.post("/api/meters/readings",headers=FOREIGN,json={"items":[{"meter_id":mid,"value":99}]}).json()["ok"] is False
    with sqlite3.connect(db) as c:
        assert c.execute("SELECT user_id,value FROM meter_readings WHERE meter_id=?",(mid,)).fetchall() == [(111,15.0)]


def test_owner_dictionary(isolated):
    client, _, _ = isolated
    payload={"word":"синтетический тест","definition":MARK}
    assert client.post("/api/words",json=payload).status_code == 403
    ok(client.post("/api/words",headers=OWNER,json=payload))
    assert contains(client.get("/api/words",headers=OWNER))
    assert client.get("/api/words",headers=FOREIGN).status_code == 403


def test_owner_vault_ciphertext(isolated):
    client, _, _ = isolated
    nonce = b"0123456789ab"
    blob = b"synthetic ciphertext only"
    payload = {"title":MARK,"nonce":base64.b64encode(nonce).decode(),"blob":base64.b64encode(blob).decode()}
    assert client.post("/api/vault/item",json=payload).status_code == 403
    rid = ok(client.post("/api/vault/item",headers=OWNER,json=payload))["id"]
    with sqlite3.connect(D.VAULT_DB) as c:
        assert c.execute("SELECT title,nonce,blob FROM items WHERE id=?",(rid,)).fetchone() == (MARK,nonce,blob)
    assert client.get("/api/vault/items",headers=FOREIGN).status_code == 403


def test_owner_file_creation(isolated):
    client, _, _ = isolated
    assert client.post("/api/storage/mkdir",json={"name":"qa"}).status_code == 403
    ok(client.post("/api/storage/mkdir",headers=OWNER,json={"name":"qa"}))
    ok(client.post("/api/storage/upload?path=qa",headers=OWNER,files={"file":("qa.txt",b"synthetic data","text/plain")}))
    assert (D.STORAGE_ROOT/"qa"/"qa.txt").read_bytes() == b"synthetic data"
    assert contains(client.get("/api/storage/list?path=qa",headers=OWNER),"qa.txt")
    assert client.get("/api/storage/list?path=qa",headers=FOREIGN).status_code == 403


def test_subscription_creation(isolated):
    client, db, _ = isolated
    day = (datetime.now(timezone.utc) + timedelta(days=14)).date().isoformat()
    payload = {"name": MARK, "amount": 199.5, "currency": "RUB", "period": "month", "next_charge": day}
    assert client.post("/api/subs",json=payload,headers=ANONYMOUS).status_code == 403
    result = ok(client.post("/api/subs",json=payload))
    assert contains(client.get("/api/subs"))
    assert not contains(client.get("/api/subs",headers=FOREIGN))
    assert result["id"] > 0


@pytest.mark.parametrize("kind", ["shop","todo"])
def test_shared_list_and_item_creation(isolated, monkeypatch, kind):
    client, db, _ = isolated
    core = D._shared()
    monkeypatch.setattr(core, "USERS_PATH", Path(D._USERS_JSON_PATH))
    lid = ok(client.post("/api/shared",json={"title":MARK,"kind":kind}))["id"]
    assert contains(client.get("/api/shared"))
    assert not contains(client.get("/api/shared",headers=FOREIGN))
    assert client.get(f"/api/shared/{lid}",headers=FOREIGN).status_code == 403
    result = ok(client.post(f"/api/shared/{lid}/items",json={"text":"QA synthetic item"}))
    assert result["ids"]
    assert contains(client.get(f"/api/shared/{lid}"),"QA synthetic item")
    assert client.post(f"/api/shared/{lid}/items",headers=FOREIGN,json={"text":"foreign write"}).status_code == 403
    assert not contains(client.get(f"/api/shared/{lid}"),"foreign write")


@pytest.mark.parametrize("price", [False, True])
def test_watch_creation(isolated, monkeypatch, price):
    client, db, _ = isolated
    core = D._watch()
    url = "https://example.invalid/qa"
    # Mock only HTTP transport; real HTML parser, SQLite and API remain in use.
    html = "<html><title>"+MARK+"</title><body>QA page</body></html>"
    if price:
        html = '<html><title>'+MARK+'</title><script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","price":"199.50","priceCurrency":"RUB"}}</script></html>'
    monkeypatch.setattr(core, "fetch", lambda address: (address,html))
    payload = {"url":url,"interval":60}
    if price:
        payload["cond"]="ниже 200"
    wid = ok(client.post("/api/watch",json=payload))["id"]
    assert contains(client.get("/api/watch"))
    assert not contains(client.get("/api/watch",headers=FOREIGN))
    row = core.get(111,wid)
    assert row["mode"] == ("price" if price else "page")
    if price:
        assert row["last_num"] == 199.5
    assert not client.post("/api/watch",json=payload).json()["ok"]

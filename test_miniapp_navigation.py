"""Real signed requests against the navigation endpoints with synthetic records."""
import json
import sqlite3
import time

import pytest
import dashboard as D
from fastapi.testclient import TestClient
from test_auth_signatures import keys, telegram

OWNER, OTHER = D._ADMIN_USER_ID, 333444
NAV = "/api/ui_prefs/navigation"
COUNTS = "/api/ui_prefs/navigation-counts"


@pytest.fixture
def env(monkeypatch, tmp_path, keys):
    users = tmp_path / "users.json"
    users.write_text(json.dumps({str(OWNER): {"role": "owner"}, str(OTHER): {"role": "admin"}}))
    prefs = tmp_path / "ui_prefs.json"
    prefs.write_text(json.dumps({str(OWNER): {"details": {"timer": True}}, str(OTHER): {"personal": {"rest_seconds": 55}}}))
    todos = tmp_path / "todos.json"
    todos.write_text(json.dumps({
        str(OWNER): {"default": [{"id": 1, "done": False, "text": "owner secret"},
                                 {"id": 2, "done": True}, {"id": 3, "done": False}]},
        str(OTHER): {"default": [{"id": 4, "done": False}]},
    }))
    notes = tmp_path / "notes.json"
    notes.write_text(json.dumps([{"id": 1, "user_id": OWNER, "text": "Private idea", "tags": ["входящие"]}, {"id": 2, "user_id": OTHER, "text": "Other", "tags": ["normal"]}]))
    monkeypatch.setattr(D, "_NOTES_PATH", str(notes))
    db = tmp_path / "reminders.db"
    now = int(time.time())
    with sqlite3.connect(db) as con:
        con.execute("CREATE TABLE reminders (user_id INTEGER, enabled INTEGER, next_run_utc_ts INTEGER)")
        con.executemany("INSERT INTO reminders VALUES (?, ?, ?)", [
            (OWNER, D.ENABLED_ACTIVE, now - 60), (OWNER, D.ENABLED_ACTIVE, now - 120),
            (OWNER, D.ENABLED_PAUSED, now - 50), (OWNER, D.ENABLED_ACTIVE, now + 3600),
            (OTHER, D.ENABLED_ACTIVE, now - 20), (OTHER, D.ENABLED_ACTIVE, 0),
        ])
    monkeypatch.setattr(D, "_USERS_JSON_PATH", str(users))
    monkeypatch.setattr(D, "_UI_PREFS_PATH", str(prefs))
    monkeypatch.setattr(D, "_TODOS_PATH", str(todos))
    monkeypatch.setattr(D, "DB_PATH", str(db))

    class Shared:
        def lists_for(self, uid):
            return {"lists": [{"kind": "shop", "open": 5 if uid == OWNER else 2, "title": "private"},
                              {"kind": "todo", "open": 99}]}

    monkeypatch.setattr(D, "_shared", lambda: Shared())

    async def shared_call(fn, uid):
        return True, fn(uid)

    monkeypatch.setattr(D, "_shared_call", shared_call)

    def auth(uid):
        return {"X-Telegram-Init-Data": telegram(user=json.dumps({"id": uid}))}

    return TestClient(D.app), auth, prefs


def test_navigation_isolation_and_no_other_preferences_overwritten(env):
    client, auth, prefs = env
    assert client.get(NAV).status_code == 403
    assert client.get(NAV, headers=auth(OTHER)).json()["revision"] == 0
    owner = ["today", "notes", "vault", "reminders", "shared", "todos", "calendar", "checks", "android-telegram", "expenses", "gifts", "birthdays"]
    result = client.put(NAV, headers=auth(OWNER), json={"pins": owner, "revision": 0})
    assert result.status_code == 200 and result.json()["pins"] == owner
    assert result.json()["revision"] == 1
    assert result.headers["cache-control"] == "no-store"
    other = client.get(NAV + "?uid=" + str(OWNER), headers=auth(OTHER)).json()
    assert other["revision"] == 0 and other["pins"] != owner
    assert client.put(NAV, headers=auth(OTHER), json={"pins": ["notes", "inbox"], "revision": 0}).status_code == 200
    assert client.get(NAV, headers=auth(OWNER)).json()["pins"] == owner
    saved = json.loads(prefs.read_text())
    assert saved[str(OWNER)]["details"] == {"timer": True}
    assert saved[str(OTHER)]["personal"] == {"rest_seconds": 55}
    assert client.put(NAV, headers=auth(OTHER), json={"pins": ["today"], "revision": 1, "uid": OWNER}).status_code == 422


def test_revision_conflict_and_idempotent_save(env):
    client, auth, _ = env
    headers = auth(OWNER)
    first = client.put(NAV, headers=headers, json={"pins": ["today"], "revision": 0}).json()
    assert first["revision"] == 1
    repeat = client.put(NAV, headers=headers, json={"pins": ["today"], "revision": 1}).json()
    assert repeat["revision"] == 1
    second = client.put(NAV, headers=headers, json={"pins": ["notes"], "revision": 1}).json()
    assert second["revision"] == 2
    stale = client.put(NAV, headers=headers, json={"pins": ["calendar"], "revision": 1})
    assert stale.status_code == 409 and stale.json()["current"]["pins"] == ["notes"]
    assert client.get(NAV, headers=headers).json()["pins"] == ["notes"]


@pytest.mark.parametrize("body", [
    {"pins": ["today", "notes", "vault", "reminders", "shared", "todos", "calendar", "checks", "colleagues", "android-telegram", "expenses", "gifts", "birthdays"], "revision": 0},
    {"pins": ["today", "today"], "revision": 0},
    {"pins": ["unknown"], "revision": 0},
    {"pins": [1], "revision": 0},
    {"pins": [], "revision": True},
    {"pins": [], "revision": -1},
])
def test_bad_navigation_values_are_rejected(env, body):
    client, auth, _ = env
    assert client.put(NAV, headers=auth(OTHER), json=body).status_code == 422
    assert client.get(NAV, headers=auth(OTHER)).json()["revision"] == 0


def test_counts_are_aggregate_only_and_scoped_to_signed_account(env):
    client, auth, _ = env
    assert client.get(COUNTS).status_code == 403
    assert client.get(COUNTS, headers=auth(OWNER)).json() == {
        "ok": True, "counts": {"todos": 2, "reminders": 2, "shared": 5, "inbox": 1}}
    response = client.get(COUNTS + "?uid=" + str(OWNER), headers=auth(OTHER))
    assert response.json() == {"ok": True, "counts": {"todos": 1, "reminders": 1, "shared": 2, "inbox": 0}}
    assert response.headers["cache-control"] == "no-store"
    assert "secret" not in response.text and "private" not in response.text

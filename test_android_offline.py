import json
from pathlib import Path

import pytest

import android_app_api as A
import dashboard as D
from test_creation_attachments import attachment_client  # noqa: F401


def credentials(uid, full=True):
    store = A.credential_store(vars(D))
    code = (store.issue_full(uid) if full else store.issue(uid))["code"]
    return store.pair(code, "Synthetic native offline", full=full)


def bearer(value):
    return {"Authorization": "Bearer " + value["token"]}


def test_snapshot_boundaries_and_field_allowlist():
    notes = [{"text": "a" * 4100, "attachments": [{"path": "hidden"}], "_history": ["hidden"]}] * 51
    tasks = [{"text": "task", "done": False, "list": "default", "private": "hidden"}] * 201
    result = A.offline_snapshot(notes, tasks, 123)
    assert result["limited"] is True and result["updated"] == 123 and result["version"] == 1
    assert len(result["notes"]) == 50 and len(result["tasks"]) == 200
    assert result["notes"][0] == {"text": "a" * 4000}
    assert result["tasks"][0] == {"text": "task", "done": False, "list": "default"}
    assert "hidden" not in json.dumps(result)


def test_native_offline_receipts_and_scope(attachment_client, monkeypatch):
    client, notes, todos, *_ = attachment_client
    client.headers.clear()
    monkeypatch.setattr(D, "_USERS_ISOLATION_READY", True)
    monkeypatch.setenv("NPCORE_ANDROID_USERS_ENABLED", "1")
    owner = credentials(D._ADMIN_USER_ID)
    legacy = credentials(D._ADMIN_USER_ID, full=False)
    other = credentials(333)
    path = "/api/android/offline-create"
    snap = "/api/android/offline-snapshot"
    body = {"kind": "note", "text": "Synthetic note", "request_id": "a" * 32}
    for auth in ({}, bearer(legacy), bearer(other), {"Cookie": A.FULL_COOKIE + "=" + owner["token"]}):
        assert client.post(path, headers=auth, json=body).status_code in (401,403)
        assert client.get(snap, headers=auth).status_code in (401,403)
    assert client.post(path, headers=bearer(owner), json={**body, "kind": "reminder"}).status_code == 422
    assert client.post(path, headers=bearer(owner), json={**body, "extra": True}).status_code == 422
    assert client.post(path, headers=bearer(owner), json={**body, "request_id": "invalid"}).status_code == 422
    first = client.post(path, headers=bearer(owner), json=body)
    assert first.status_code == 200 and first.json()["ok"]
    assert first.headers["cache-control"] == "no-store"
    before = notes.read_bytes()
    retry = client.post(path, headers=bearer(owner), json=body)
    assert retry.json() == first.json()
    assert notes.read_bytes() == before
    assert client.post(path, headers=bearer(owner), json={**body,"text":"Changed"}).status_code == 409
    task = client.post(path, headers=bearer(owner), json={"kind":"todo","text":"Synthetic task","request_id":"b"*32})
    assert task.status_code == 200 and task.json()["ok"]
    assert json.loads(todos.read_text())["333"]["default"][0]["text"] == "Чужая задача"
    result = client.get(snap, headers=bearer(owner))
    assert result.status_code == 200 and result.headers["cache-control"] == "no-store"
    assert result.json()["notes"] == [{"text":"Synthetic note"}]
    assert result.json()["tasks"] == [{"text":"Synthetic task","done":False,"list":"default"}]
    A.credential_store(vars(D)).revoke(D._ADMIN_USER_ID, owner["device_id"])
    assert client.get(snap, headers=bearer(owner)).status_code == 401
    assert client.post(path, headers=bearer(owner), json=body).status_code == 401


def test_native_offline_source_security():
    root = Path(__file__).parent / "android-app/src/ru/npcore/app"
    snapshot = (root / "OfflineStore.java").read_text()
    queue = (root / "OfflineQueue.java").read_text()
    activity = (root / "MainActivity.java").read_text()
    privacy = (root / "NativePrivacy.java").read_text()
    for source in (snapshot,queue):
        assert '"AndroidKeyStore"' in source and '"AES/GCM/NoPadding"' in source
        assert "cipher.updateAAD(" in source and "getNoBackupFilesDir()" in source
        assert "file.finishWrite(out)" in source and "file.failWrite(out)" in source
        assert "deleteEntry(ALIAS)" in source
    assert 'getBoolean("offline_records", false)' in snapshot
    assert "age>TTL" in snapshot and "elapsed>TTL" in snapshot
    assert 'wrapper.getInt("boot")!=bootCount' in snapshot
    assert 'put("request_id",id)' in queue
    assert 'Api.request(origin,"offline-create",token,body)' in queue
    assert 'if(e.status==409)state="review"' in queue
    assert 'if(ok)rows.remove(j)' in queue
    assert 'if(!wanted&&new OfflineQueue(activity).exists())' in privacy
    assert 'if(!wanted)new OfflineStore(activity).disable();' in privacy
    assert "stopOfflineNetwork()" in activity
    assert "new OfflineQueue(MainActivity.this).discardAll()" in activity

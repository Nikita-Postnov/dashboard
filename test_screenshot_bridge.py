"""Защищённый импорт скриншотов в персональный Диск MiniApp."""
from __future__ import annotations

import base64
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

import desk_link
import screenshot_bridge as bridge

OWNER = 507121583
GUEST = 993665110
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91Jpz"
    "AAAAFklEQVR4nGNsEglgYGBgYmBgYGBgAAALJADqdDALJQAAAABJRU5ErkJggg==")


@pytest.fixture
def app_data(tmp_path):
    root = tmp_path / "storage"
    root.mkdir()
    store = desk_link.Store(tmp_path / "desk_link.db")

    def token(uid):
        code = desk_link.issue(store, uid)["code"]
        return desk_link.pair(store, code, "Test", lambda x: x in (OWNER, GUEST))["token"]

    app = FastAPI()
    ctx = {
        "_NOTES_PATH": str(tmp_path / "notes.json"),
        "_ADMIN_USER_ID": OWNER,
        "_gate_uid_ok": lambda uid: uid in (OWNER, GUEST),
        "_storage_free_for_upload": lambda: 30 * 1024 * 1024,
        "_storage_resolve": lambda relative: root / relative,
        "_storage_entry": lambda p: {
            "name": p.name, "rel": str(p.relative_to(root)),
            "size": p.stat().st_size, "preview": "image",
            "is_dir": False,
        },
    }
    bridge.register(app, ctx)
    return TestClient(app), token(OWNER), token(GUEST), root


def upload(client, bearer, contents=PNG, filename="capture.png"):
    headers = {"Authorization": "Bearer " + bearer} if bearer else {}
    return client.post("/api/desk/screenshots/upload",
                       headers=headers,
                       files={"file": (filename, contents, "image/png")})


def test_owner_upload_is_visible_in_existing_miniapp_disk(app_data):
    client, owner, _guest, root = app_data
    result = upload(client, owner)
    assert result.status_code == 200, result.text
    body = result.json()
    assert body["ok"] and body["folder"] == "Скриншоты/NP Screenshot"
    assert body["entry"]["preview"] == "image"
    saved = root / body["entry"]["rel"]
    assert saved.is_file() and saved.read_bytes() == PNG
    listed = client.get("/api/desk/screenshots/list",
                        headers={"Authorization": "Bearer " + owner})
    assert listed.status_code == 200
    assert len(listed.json()["files"]) == 1
    assert listed.json()["files"][0]["rel"] == body["entry"]["rel"]


def test_no_token_or_guest_device_cannot_upload_or_list(app_data):
    client, _owner, guest, root = app_data
    for token in ("", guest):
        outcome = upload(client, token)
        assert outcome.status_code in (401, 403), outcome.text
        params = {"Authorization": "Bearer " + token} if token else {}
        listing = client.get("/api/desk/screenshots/list", headers=params)
        assert listing.status_code in (401, 403)
    assert not list(root.rglob("*.png"))


def test_revoked_owner_token_cannot_upload(app_data, tmp_path):
    client, token, _guest, root = app_data
    store = desk_link.Store(tmp_path / "desk_link.db")
    desk_link.disconnect(store, token, lambda uid: uid == OWNER)
    assert upload(client, token).status_code == 401
    assert not list(root.rglob("*.png"))


@pytest.mark.parametrize("content,filename", [
    (b"not-an-image", "capture.png"),
    (PNG, "../other.txt"),
    (PNG[:20], "capture.png"),
])
def test_reject_bad_image_or_extension_without_partial_files(app_data, content, filename):
    client, token, _guest, root = app_data
    outcome = upload(client, token, content, filename)
    assert outcome.status_code == 400
    assert not list(root.rglob("*.png"))
    assert not list(root.rglob("*.tmp"))


def test_complete_png_validation_rejects_corrupt_idat(app_data):
    client, token, _guest, root = app_data
    corrupted = bytearray(PNG)
    corrupted[45] ^= 0xFF
    result = upload(client, token, bytes(corrupted))
    assert result.status_code == 400
    assert not list(root.rglob("*.png"))
    assert not list(root.rglob("*.tmp"))


def test_size_limit_rejects_upload_without_remaining_partial_file(app_data):
    client, token, _guest, root = app_data
    # Valid first PNG header and then a payload exceeding the 15 MB threshold.
    outcome = upload(client, token, PNG + b"x" * (15 * 1024 * 1024))
    assert outcome.status_code == 413
    assert not list(root.rglob("*.png"))
    assert not list(root.rglob("*.tmp"))


def test_native_route_requires_scoped_desktop_token():
    assert desk_link.native_route("POST", "/api/desk/screenshots/upload")
    assert desk_link.native_route("GET", "/api/desk/screenshots/list")
    assert not desk_link.native_route("GET", "/api/storage/raw")
    assert not desk_link.native_route("DELETE", "/api/storage/delete")

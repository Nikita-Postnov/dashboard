"""Personal incoming messages: authenticated owner only, no flag changes on denial."""
import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import dashboard as D
from test_auth_signatures import TOKEN, NOW, SECRET, telegram, vk


@pytest.fixture
def monitor(monkeypatch, tmp_path):
    flag = tmp_path / "private-monitor" / "monitor_disabled"
    monkeypatch.setattr(D, "_MONITOR_FLAG", flag)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (D._ADMIN_USER_ID, 333))
    monkeypatch.setattr(D, "_bot_token", lambda: TOKEN)
    monkeypatch.setattr(D.time, "time", lambda: NOW)
    secret = tmp_path / "vk-secret.txt"
    secret.write_text(SECRET)
    monkeypatch.setattr(D, "_VK_SECRET_PATH", str(secret))
    return TestClient(D.app), flag


def test_only_owner_can_read_and_change_monitor(monitor):
    client, flag = monitor
    owner = {"X-Telegram-Init-Data": telegram()}
    assert client.get("/api/monitor", headers=owner).json() == {"ok": True, "enabled": True}
    assert client.post("/api/monitor", headers=owner, json={"enabled": False}).json() == {"ok": True, "enabled": False}
    assert flag.read_text() == "disabled"
    assert client.post("/api/monitor", headers=owner, json={"enabled": True}).json() == {"ok": True, "enabled": True}
    assert not flag.exists()


def test_owner_signed_vk_launch_retains_access(monitor):
    client, flag = monitor
    headers = {"X-VK-Params": vk()}
    assert client.get("/api/monitor", headers=headers).status_code == 200
    assert client.post("/api/monitor", headers=headers, json={"enabled": False}).json() == {"ok": True, "enabled": False}
    assert flag.read_text() == "disabled"


@pytest.mark.parametrize("state", [True, False])
@pytest.mark.parametrize("auth", ["member", "missing", "tampered", "fake-vk"])
def test_other_users_cannot_read_or_write_monitor(monitor, state, auth):
    client, flag = monitor
    if not state:
        flag.parent.mkdir(); flag.write_text("disabled")
    signed = telegram(user=json.dumps({"id": 333}))
    headers = {"X-Telegram-Init-Data": signed} if auth == "member" else {}
    if auth == "tampered":
        headers = {"X-Telegram-Init-Data": signed.replace("333", str(D._ADMIN_USER_ID))}
    if auth == "fake-vk":
        headers = {"X-VK-Params": "vk_user_id=508804553&sign=forged"}
    assert client.get("/api/monitor", headers=headers).status_code == 403
    assert client.post("/api/monitor", headers=headers, json={"enabled": not state}).status_code == 403
    assert flag.exists() is not state
    if not state:
        assert flag.read_text() == "disabled"
    else:
        assert not flag.parent.exists()


@pytest.mark.parametrize("uid", [None, 333])
def test_handler_itself_checks_owner_before_touching_private_flag(monitor, uid):
    _client, flag = monitor
    request = SimpleNamespace(state=SimpleNamespace(uid=uid))
    for call in [D.api_monitor_get(request), D.api_monitor_set({"enabled": False}, request)]:
        with pytest.raises(HTTPException) as error:
            asyncio.run(call)
        assert error.value.status_code == 403
    assert not flag.parent.exists()

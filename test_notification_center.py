from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest

import notification_preferences as P
import dashboard as D


@pytest.fixture
def isolated(monkeypatch, tmp_path):
    digest = tmp_path / "digest_config.json"
    quiet = tmp_path / "quiet_hours.json"
    prefs = tmp_path / "notification_preferences.json"
    monkeypatch.setattr(D, "_DIGEST_CFG_PATH", digest)
    monkeypatch.setattr(D, "_QUIET_PATH", quiet)
    monkeypatch.setattr(P, "PREFERENCES_PATH", prefs)
    return digest, quiet, prefs


def test_defaults_and_independent_users(isolated):
    assert P.user_preferences(100)["birthday_enabled"] is True
    assert P.user_preferences(100)["birthday_days"] == [0, 1, 2, 3, 4, 7]
    P.update_preferences(100, {"birthday_enabled": False, "reminder_sound": False})
    assert not P.user_preferences(100)["birthday_enabled"]
    assert P.user_preferences(200)["birthday_enabled"]
    assert P.user_preferences(200)["reminder_sound"]


@pytest.mark.parametrize("invalid", [
    {"birthday_days": [0, 1, 1]},
    {"birthday_days": [8]},
    {"quiet_days": ["2"]},
    {"reminder_sound": "false"},
    {"birthday_time": "25:00"},
    {"weekend_digest_time": "9:00"},
    {"unknown": True},
])
def test_rejects_invalid_values(isolated, invalid):
    with pytest.raises(ValueError):
        P.update_preferences(100, invalid)
    assert not isolated[2].exists()


def test_notification_center_preserves_chat_and_last_sent(isolated):
    digest, quiet, prefs = isolated
    digest.write_text(json.dumps({"100": {"chat_id": 700, "enabled": True,
                                       "last_sent_date": "2026-11-08", "time": "07:30"}}))
    request = SimpleNamespace(state=SimpleNamespace(uid=100))
    payload = {
        "digest_enabled": False,
        "digest_time": "08:40",
        "quiet_enabled": True,
        "quiet_start": "23:30",
        "quiet_end": "07:20",
        "preferences": {
            "birthday_enabled": False,
            "birthday_time": "09:15",
            "birthday_days": [0, 1, 7],
            "weekend_digest_time": "10:00",
            "reminder_sound": False,
            "shared_sound": False,
            "quiet_days": [0, 2, 4],
            "quiet_escalated_sound": True,
        },
    }
    result = asyncio.run(D.api_notification_center_set(payload, request))
    assert result["ok"] is True
    assert result["digest_enabled"] is False
    assert result["digest_time"] == "08:40"
    assert result["quiet"]["enabled"] is True
    assert result["preferences"]["birthday_days"] == [0, 1, 7]
    cfg = json.loads(digest.read_text())
    assert cfg["100"]["chat_id"] == 700
    assert cfg["100"]["last_sent_date"] == "2026-11-08"
    assert json.loads(quiet.read_text())["100"]["days"] == [0, 2, 4]
    assert not P.user_preferences(200)["birthday_enabled"] is False


def test_notification_center_cannot_read_other_user(isolated):
    P.update_preferences(100, {"birthday_enabled": False})
    req = SimpleNamespace(state=SimpleNamespace(uid=200))
    result = asyncio.run(D.api_notification_center_get(req))
    assert result["preferences"]["birthday_enabled"] is True


def test_notify_save_rejects_invalid_without_writing(isolated):
    request = SimpleNamespace(state=SimpleNamespace(uid=100))
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as error:
        asyncio.run(D.api_notification_center_set(
            {"digest_enabled": False, "preferences": {"birthday_days": [99]}}, request))
    assert error.value.status_code == 400
    assert not isolated[0].exists()
    assert not isolated[2].exists()



def test_concurrent_user_writes_are_preserved(isolated):
    from concurrent.futures import ThreadPoolExecutor
    def write(uid):
        D._digest_patch_user(uid, {"enabled": True, "time": "10:20"})
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(write, range(100, 130)))
    cfg = json.loads(isolated[0].read_text())
    assert len(cfg) == 30
    for uid in range(100, 130):
        assert cfg[str(uid)]["chat_id"] == uid


def test_categories_are_independent_and_boolean(isolated):
    first = P.update_preferences(100, {
        "shared_changes_enabled": False,
        "shared_manual_nudges_enabled": False,
        "shared_invites_enabled": False,
        "system_delivery_errors_enabled": False,
        "system_delivery_errors_sound": False,
    })
    assert not first["shared_changes_enabled"]
    assert not first["system_delivery_errors_enabled"]
    assert P.user_preferences(200)["shared_changes_enabled"]
    with pytest.raises(ValueError):
        P.update_preferences(100, {"shared_invites_enabled": 0})


def test_send_test_notification_uses_only_authenticated_uid(monkeypatch, isolated, tmp_path):
    import notification_test_auth as auth
    token = tmp_path / "bot_token.txt"
    token.write_text("00000000000000000000000000000000:securetest", encoding="utf-8")
    monkeypatch.setattr(auth, "_TOKEN_PATH", token)
    calls = []
    class Response:
        status_code = 200
        def json(self):
            return {"ok": True, "sent": True}
    class Client:
        def __init__(self, **kwargs):
            assert kwargs["trust_env"] is False
        async def __aenter__(self):
            return self
        async def __aexit__(self, *args):
            return None
        async def post(self, url, json, headers):
            timestamp = int(headers["X-NPCore-Notify-Timestamp"])
            signature = headers["X-NPCore-Notify-Signature"]
            assert auth.verify_notification_test(200, timestamp, signature, token_path=token)
            assert not auth.verify_notification_test(201, timestamp, signature, token_path=token)
            calls.append((url, json))
            return Response()
    monkeypatch.setattr(D.httpx, "AsyncClient", Client)
    request = SimpleNamespace(state=SimpleNamespace(uid=200))
    result = asyncio.run(D.api_notification_center_test(request))
    assert result == {"ok": True, "sent": True}
    assert calls == [("http://127.0.0.1:9102/test_notification", {"uid": 200})]


def test_send_test_notification_errors_are_not_reported_as_success(monkeypatch, isolated, tmp_path):
    import notification_test_auth as auth
    token = tmp_path / "bot_token.txt"
    token.write_text("00000000000000000000000000000000:securetest", encoding="utf-8")
    monkeypatch.setattr(auth, "_TOKEN_PATH", token)
    from fastapi import HTTPException
    class Response:
        status_code = 429
        def json(self):
            return {"ok": False, "error": "rate_limited"}
    class Client:
        def __init__(self, **kwargs):
            pass
        async def __aenter__(self):
            return self
        async def __aexit__(self, *args):
            pass
        async def post(self, *args, **kwargs):
            return Response()
    monkeypatch.setattr(D.httpx, "AsyncClient", Client)
    request = SimpleNamespace(state=SimpleNamespace(uid=200))
    with pytest.raises(HTTPException) as exc:
        asyncio.run(D.api_notification_center_test(request))
    assert exc.value.status_code == 429



def test_notification_auth_fails_closed_without_service_secret(isolated, monkeypatch, tmp_path):
    import notification_test_auth as auth
    from fastapi import HTTPException
    monkeypatch.setattr(auth, "_TOKEN_PATH", tmp_path / "missing.txt")
    request = SimpleNamespace(state=SimpleNamespace(uid=200))
    with pytest.raises(HTTPException) as exc:
        asyncio.run(D.api_notification_center_test(request))
    assert exc.value.status_code == 503

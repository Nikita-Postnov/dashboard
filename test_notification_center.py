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

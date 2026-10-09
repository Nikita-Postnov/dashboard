"""Exercise real HMAC verification with synthetic keys, without Telegram."""
import base64
import hashlib
import hmac
import json
from urllib.parse import urlencode

import pytest
from fastapi.testclient import TestClient

import dashboard as D

NOW = 1800000000
TOKEN = "synthetic-test-token"
SECRET = "synthetic-vk-secret"


def telegram(**fields):
    pairs = {"auth_date": str(NOW), "user": json.dumps({"id": D._ADMIN_USER_ID}), **fields}
    check = "\n".join(f"{key}={pairs[key]}" for key in sorted(pairs))
    key = hmac.new(b"WebAppData", TOKEN.encode(), hashlib.sha256).digest()
    return urlencode({**pairs, "hash": hmac.new(key, check.encode(), hashlib.sha256).hexdigest()})


def vk(**fields):
    pairs = {"vk_ts": str(NOW), "vk_app_id": str(D._VK_APP_ID), "vk_user_id": str(D._VK_ADMIN_ID), **fields}
    check = urlencode(sorted(pairs.items()))
    sign = base64.urlsafe_b64encode(hmac.new(SECRET.encode(), check.encode(), hashlib.sha256).digest()).decode().rstrip("=")
    return urlencode({**pairs, "sign": sign})


@pytest.fixture(autouse=True)
def keys(monkeypatch, tmp_path):
    monkeypatch.setattr(D.time, "time", lambda: NOW)
    monkeypatch.setattr(D, "_bot_token", lambda: TOKEN)
    path = tmp_path / "secret.txt"
    path.write_text(SECRET)
    monkeypatch.setattr(D, "_VK_SECRET_PATH", str(path))


def test_valid_telegram_signature_and_empty_signed_fields():
    assert D._verify_init_data(telegram()) == D._ADMIN_USER_ID
    assert D._verify_init_data(telegram(start_param="")) == D._ADMIN_USER_ID


@pytest.mark.parametrize("date", ["", "bad", "0", str(NOW - D._AUTH_MAX_AGE - 1), str(NOW + D._AUTH_FUTURE_SKEW + 1)])
def test_expired_or_invalid_signed_telegram_date_is_denied(date):
    assert D._verify_init_data(telegram(auth_date=date)) is None


@pytest.mark.parametrize("uid", [None, True, -1, 0, "507121583", 1.5])
def test_user_id_must_be_a_positive_integer(uid):
    assert D._verify_init_data(telegram(user=json.dumps({"id": uid}))) is None


def test_tampering_and_duplicate_signed_fields_are_denied():
    data = telegram()
    assert D._verify_init_data(data.replace(str(D._ADMIN_USER_ID), "333")) is None
    assert D._verify_init_data(data + "&auth_date=" + str(NOW)) is None
    assert D._verify_init_data(data + "&hash=bad") is None


def test_signed_data_without_auth_date_is_denied():
    pairs = {"user": json.dumps({"id": D._ADMIN_USER_ID})}
    key = hmac.new(b"WebAppData", TOKEN.encode(), hashlib.sha256).digest()
    pairs["hash"] = hmac.new(key, f"user={pairs['user']}".encode(), hashlib.sha256).hexdigest()
    assert D._verify_init_data(urlencode(pairs)) is None


def test_vk_signature_and_telegram_fallback():
    assert D._verify_vk_sign(vk()) == D._VK_ADMIN_ID
    assert D._verify_init_data(vk()) == D._ADMIN_USER_ID
    assert D._verify_init_data(vk(vk_user_id="333")) is None
    assert D._verify_vk_sign(vk(vk_app_id="1")) is None
    assert D._verify_vk_sign(vk() + "&vk_ts=" + str(NOW)) is None


@pytest.mark.parametrize("date", ["", "bad", str(NOW - D._AUTH_MAX_AGE - 1), str(NOW + D._AUTH_FUTURE_SKEW + 1)])
def test_expired_or_invalid_signed_vk_date_is_denied(date):
    assert D._verify_vk_sign(vk(vk_ts=date)) is None


def test_expired_credentials_cannot_read_or_write_api(tmp_path, monkeypatch):
    path = tmp_path / "notes.json"
    path.write_text('[{"id":1,"text":"Keep me"}]')
    monkeypatch.setattr(D, "_NOTES_PATH", str(path))
    data = telegram(auth_date=str(NOW - D._AUTH_MAX_AGE - 1))
    with TestClient(D.app) as client:
        for method, route, options in (("GET", "/api/notes", {}),
                                        ("DELETE", "/api/notes/1", {}),
                                        ("GET", "/api/notes?tgauth=" + urlencode({"d": data})[2:], {})):
            response = client.request(method, route, headers={"X-Telegram-Init-Data": data}, **options)
            assert response.status_code == 403
            assert response.headers["X-NPCore-Auth"] == "reopen"
    assert json.loads(path.read_text())[0]["text"] == "Keep me"

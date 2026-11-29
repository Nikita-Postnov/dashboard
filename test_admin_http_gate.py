"""HTTP regression tests for the real owner-only gate and restart handler.

Use synthetic signed launches, a temporary user registry and VK secret.
Never execute systemctl; do not enter the app lifespan or touch live records.
"""
import base64
import hashlib
import hmac
import json
import time
from types import SimpleNamespace
from urllib.parse import urlencode

import pytest
from fastapi.testclient import TestClient

import dashboard as D


OWNER = 700001
GUEST = 700002
OUTSIDER = 700003
VK_OWNER = 800001
VK_GUEST = 800002
VK_APP = 900001
TG_TOKEN = "synthetic-test-bot-token"
VK_SECRET = "synthetic-test-vk-secret"


def telegram(uid=OWNER, offset=0):
    fields = {
        "auth_date": str(int(time.time()) + offset),
        "user": json.dumps({"id": uid}, separators=(",", ":")),
    }
    data = "\n".join(f"{k}={v}" for k, v in sorted(fields.items()))
    key = hmac.new(b"WebAppData", TG_TOKEN.encode(), hashlib.sha256).digest()
    fields["hash"] = hmac.new(key, data.encode(), hashlib.sha256).hexdigest()
    return urlencode(fields)


def vk(uid=VK_OWNER, offset=0, app=VK_APP):
    fields = {
        "vk_app_id": str(app),
        "vk_user_id": str(uid),
        "vk_ts": str(int(time.time()) + offset),
    }
    digest = hmac.new(
        VK_SECRET.encode(), urlencode(sorted(fields.items())).encode(),
        hashlib.sha256,
    ).digest()
    fields["sign"] = base64.urlsafe_b64encode(digest).decode().rstrip("=")
    return urlencode(fields)


def request_auth(case):
    if case == "anonymous":
        return {}
    if case == "vk_owner_query":
        return {"params": {"vkauth": vk()}}
    if case == "tg_owner_query":
        return {"params": {"tgauth": telegram()}}
    if case.startswith("vk_") and case != "vk_owner_tg_header":
        values = {
            "vk_owner": lambda: vk(),
            "vk_guest": lambda: vk(VK_GUEST),
            "vk_wrong_app": lambda: vk(app=VK_APP + 1),
            "vk_expired": lambda: vk(offset=-D._AUTH_MAX_AGE - 3600),
            "vk_tampered": lambda: vk().replace(
                f"vk_user_id={VK_OWNER}", f"vk_user_id={VK_GUEST}"
            ),
            "vk_duplicate": lambda: vk() + f"&vk_user_id={VK_OWNER}",
        }
        return {"headers": {"X-VK-Params": values[case]()}}
    values = {
        "tg_owner": lambda: telegram(),
        "tg_guest": lambda: telegram(GUEST),
        "tg_outsider": lambda: telegram(OUTSIDER),
        "tg_malformed": lambda: "invalid",
        "tg_expired": lambda: telegram(offset=-D._AUTH_MAX_AGE - 3600),
        "tg_future": lambda: telegram(offset=D._AUTH_FUTURE_SKEW + 3600),
        "tg_tampered": lambda: telegram(GUEST).replace(str(GUEST), str(OWNER)),
        "tg_duplicate": lambda: telegram() + "&auth_date=0",
        "vk_owner_tg_header": lambda: vk(),
    }
    return {"headers": {"X-Telegram-Init-Data": values[case]()}}


@pytest.fixture
def isolated_client(monkeypatch, tmp_path):
    users = tmp_path / "users.json"
    users.write_text(json.dumps({str(GUEST): {"name": "test guest"}}))
    secret = tmp_path / "vk-secret.txt"
    secret.write_text(VK_SECRET)
    for name, value in {
        "_ADMIN_USER_ID": OWNER,
        "_VK_ADMIN_ID": VK_OWNER,
        "_VK_APP_ID": VK_APP,
        "_VK_SECRET_PATH": str(secret),
        "_USERS_JSON_PATH": str(users),
        "_USERS_ISOLATION_READY": True,
        "_bot_token": lambda: TG_TOKEN,
    }.items():
        monkeypatch.setattr(D, name, value)

    calls = []

    def fake_run(args, **kwargs):
        calls.append((args, kwargs))
        return SimpleNamespace(returncode=0, stdout=b"", stderr=b"")

    # Replace only the restart module reference, not subprocess globally.
    monkeypatch.setattr(D, "_sp", SimpleNamespace(run=fake_run))
    client = TestClient(D.app)
    try:
        yield client, calls
    finally:
        client.close()


DENIED = [
    "anonymous", "tg_malformed", "tg_tampered", "tg_duplicate",
    "tg_expired", "tg_future", "tg_outsider", "tg_guest",
    "vk_guest", "vk_wrong_app", "vk_expired", "vk_tampered",
    "vk_duplicate",
]


@pytest.mark.parametrize("case", DENIED)
def test_restart_denied_before_systemctl(isolated_client, case):
    client, calls = isolated_client
    response = client.post("/restart/united_bot", **request_auth(case))
    assert response.status_code == 403
    assert calls == []


@pytest.mark.parametrize("case", [
    "tg_owner", "tg_owner_query", "vk_owner", "vk_owner_query",
    "vk_owner_tg_header",
])
def test_owner_can_restart_with_mocked_systemctl(isolated_client, case):
    client, calls = isolated_client
    response = client.post("/restart/united_bot", **request_auth(case))
    assert response.status_code == 200
    assert response.json() == {"ok": True, "service": "united_bot"}
    assert calls == [
        (["systemctl", "restart", "--no-block", "united_bot"],
         {"timeout": 10, "capture_output": True})
    ]


def test_owner_can_restart_vk_bot(isolated_client):
    client, calls = isolated_client
    response = client.post("/restart/vk_bot", **request_auth("tg_owner"))
    assert response.status_code == 200
    assert response.json() == {"ok": True, "service": "vk_bot"}
    assert len(calls) == 1
    assert calls[0][0] == ["systemctl", "restart", "--no-block", "vk_bot"]


def test_owner_cannot_restart_unknown_service(isolated_client):
    client, calls = isolated_client
    response = client.post("/restart/nginx", **request_auth("tg_owner"))
    assert response.status_code == 200
    assert response.json() == {"error": "unknown service"}
    assert calls == []


def test_restart_requires_post(isolated_client):
    client, calls = isolated_client
    response = client.get("/restart/united_bot", **request_auth("tg_owner"))
    assert response.status_code == 405
    assert calls == []


@pytest.mark.parametrize("method,path", [
    ("GET", "/api/system"),
    ("POST", "/api/system/errors_clear"),
])
@pytest.mark.parametrize("case", ["anonymous", "tg_guest", "tg_owner", "vk_owner"])
def test_system_gate_http_dispatch(isolated_client, monkeypatch, method, path, case):
    client, calls = isolated_client
    dispatched = []

    async def sentinel(**kwargs):
        dispatched.append(True)
        return {"test_only": True}

    routes = [
        r for r in D.app.routes
        if getattr(r, "path", None) == path
        and method in (getattr(r, "methods", None) or ())
    ]
    assert len(routes) == 1
    # Keep actual route and middleware; substitute only the endpoint to
    # ensure a failing gate cannot read live system state or clear errors.
    monkeypatch.setattr(routes[0].dependant, "call", sentinel)
    response = client.request(method, path, **request_auth(case))
    allowed = case in {"tg_owner", "vk_owner"}
    assert response.status_code == (200 if allowed else 403)
    assert dispatched == ([True] if allowed else [])
    if allowed:
        assert response.json() == {"test_only": True}
    assert calls == []


def test_public_health_remains_public(isolated_client):
    client, calls = isolated_client
    response = client.get("/api/health")
    assert response.status_code == 200
    assert calls == []

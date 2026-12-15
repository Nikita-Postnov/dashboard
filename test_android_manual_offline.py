import asyncio
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from telethon import functions

import android_telegram_access as access
import android_telegram_api as api
import npcore_telegram_bridge as bridge
from user_telegram_commands import execute


class Client:
    def __init__(self, uid, result=True):
        self.uid = uid
        self.result = result
        self.calls = []
        self.bot = False

    async def get_me(self):
        return SimpleNamespace(id=self.uid, bot=self.bot)

    async def __call__(self, request):
        assert isinstance(request, functions.account.UpdateStatusRequest)
        assert request.offline is True
        self.calls.append(request)
        return self.result


def test_bridge_only_explicit_verified_offline(tmp_path):
    async def run():
        client = Client(42)
        b = bridge.Bridge(client, tmp_path / "bridge")
        for value in (
            {"owner": 42, "op": "set_offline"},
            {"owner": 42, "op": "set_offline", "confirm": 1},
            {"owner": 42, "op": "set_offline", "confirm": False},
            {"owner": 42, "op": "set_offline", "confirm": True, "offline": False},
            {"owner": 42, "op": "set_offline", "confirm": True, "peer": "43"},
        ):
            with pytest.raises(ValueError):
                await b.dispatch(value)
        for owner in (43, True):
            with pytest.raises(bridge.Denied):
                await b.dispatch({"owner": owner, "op": "set_offline", "confirm": True})
        client.bot = True
        with pytest.raises(bridge.Denied):
            await b.dispatch({"owner": 42, "op": "set_offline", "confirm": True})
        client.bot = False
        assert not client.calls
        assert await b.dispatch({"owner": 42, "op": "set_offline", "confirm": True}) == {"owner": 42, "ok": True}
        assert len(client.calls) == 1
        client.result = False
        with pytest.raises(bridge.Uncertain):
            await b.dispatch({"owner": 42, "op": "set_offline", "confirm": True})
        assert len(client.calls) == 2
    asyncio.run(run())


def test_owner_endpoint_explicit_authorization(tmp_path, monkeypatch):
    monkeypatch.setattr(access, "DEFAULT_DIR", tmp_path / "owner")
    calls = []

    async def auth(request, ns):
        if request.headers.get("x-test") != "owner":
            raise HTTPException(403)
        return 42

    async def rpc(uid, op, **args):
        calls.append((uid, op, args))
        assert uid == 42
        if op == "identity":
            return {"owner": uid}
        assert op == "set_offline"
        return {"owner": uid, "ok": True}

    monkeypatch.setattr(access, "require_owner", auth)
    monkeypatch.setattr(api, "rpc", rpc)
    app = FastAPI()
    api.register(app, {})
    c = TestClient(app)
    path = "/api/android/telegram/command"
    body = {"op": "set_offline", "confirm": True}
    assert c.post(path, json=body).status_code == 403
    for invalid in ({**body, "owner": 43}, {**body, "peer": "43"}, {**body, "confirm": 1}, {"op": "set_offline"}):
        assert c.post(path, json=invalid, headers={"x-test": "owner"}).status_code == 422
    assert not calls
    assert c.post(path, json=body, headers={"x-test": "owner"}).json() == {"owner": 42, "ok": True}
    assert calls == [(42, "identity", {}), (42, "set_offline", {"confirm": True})]
    assert c.post(path, json={"op": "list"}, headers={"x-test": "owner"}).json()["manual_offline"] is True


def test_user_commands_are_bound_to_each_account(tmp_path):
    async def run():
        one, two = Client(42), Client(43)
        a = bridge.Bridge(one, tmp_path / "a")
        b = bridge.Bridge(two, tmp_path / "b")
        assert (await execute(42, {"op": "list"}, a, a.directory))["manual_offline"] is True
        assert not one.calls and not two.calls
        for invalid in ({"op": "set_offline", "confirm": False}, {"op": "set_offline", "confirm": True, "owner": 43}):
            with pytest.raises(HTTPException) as exc:
                await execute(42, invalid, a, a.directory)
            assert exc.value.status_code == 422
        with pytest.raises(HTTPException) as exc:
            await execute(43, {"op": "set_offline", "confirm": True}, a, a.directory)
        assert exc.value.status_code == 403
        assert not one.calls and not two.calls
        assert await execute(42, {"op": "set_offline", "confirm": True}, a, a.directory) == {"owner": 42, "ok": True}
        assert len(one.calls) == 1 and not two.calls
        assert await execute(43, {"op": "set_offline", "confirm": True}, b, b.directory) == {"owner": 43, "ok": True}
        assert len(one.calls) == len(two.calls) == 1
    asyncio.run(run())

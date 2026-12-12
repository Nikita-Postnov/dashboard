from pathlib import Path
import xml.etree.ElementTree as ET

from fastapi import FastAPI
from fastapi.testclient import TestClient

import android_app_api as Android
import android_sessions as Sessions
import android_telegram_access as A
import android_telegram_api as API


def test_native_watch_scope_and_server_opt_out(tmp_path, monkeypatch):
    directory = tmp_path / "private"
    store = A.Selection(42, 42, directory)
    store.add("11", {"11"})
    monkeypatch.setattr(A, "DEFAULT_DIR", directory)
    revoked = False
    disable_during_wait = False
    revoke_during_wait = False
    calls = []

    class Credentials:
        def authenticate_full(self, value):
            if value == "owner" and not revoked:
                return 42
            if value == "other":
                return 43
            raise Sessions.AccessDenied()

    async def rpc(owner, op, **args):
        nonlocal revoked
        calls.append((owner, op, args))
        if op == "identity":
            return {"owner": 42}
        if op == "watch":
            if disable_during_wait:
                store.set_privacy(False, False, "none")
            if revoke_during_wait:
                revoked = True
            return {"revision": "a" * 32}
        raise AssertionError(op)

    monkeypatch.setattr(Android, "credential_store", lambda ns: Credentials())
    monkeypatch.setattr(Android, "owner_allowed", lambda ns, uid: uid == 42)
    monkeypatch.setattr(API, "rpc", rpc)
    app = FastAPI()
    API.register(app, {})
    client = TestClient(app)
    path = "/api/android/telegram/notification-watch"
    headers = {"Authorization": "Bearer owner"}
    assert Android.native_route("POST", path)
    assert not Android.native_route("GET", path)
    for auth in ({}, {"Cookie": Android.FULL_COOKIE+"=owner"}, {"Authorization":"Bearer legacy"}):
        assert client.post(path, headers=auth, json={"since":None}).status_code == 401
    assert client.post(path, headers={"Authorization":"Bearer other"}, json={"since":None}).status_code == 403
    assert client.post(path, headers=headers, json={"since":"bad"}).status_code == 422
    assert client.post(path, headers=headers, json={"since":None,"peer":"11"}).status_code == 422
    assert calls == []
    result = client.post(path, headers=headers, json={"since":None})
    assert result.status_code == 200 and result.headers["cache-control"] == "no-store"
    assert result.json() == {"enabled":True,"revision":"a"*32}
    assert calls == [(42,"identity",{}),(42,"watch",{"since":None})]
    store.notifications("11", False)
    assert client.post(path, headers=headers, json={"since":None}).json() == {"enabled":False,"revision":None}
    assert calls[-1] == (42,"identity",{})
    store.notifications("11", True)
    disable_during_wait = True
    assert client.post(path, headers=headers, json={"since":"a"*32}).json() == {"enabled":False,"revision":None}
    disable_during_wait = False
    store.set_privacy(False, False, "hidden")
    revoke_during_wait = True
    assert client.post(path, headers=headers, json={"since":"a"*32}).status_code == 401


def test_live_service_is_explicit_bounded_and_owner_only():
    root = Path(__file__).parent
    app = root / "android-app"
    java = app / "src/ru/npcore/app"
    a = "{http://schemas.android.com/apk/res/android}"
    manifest = ET.parse(app / "AndroidManifest.xml").getroot()
    service = next(s for s in manifest.find("application").findall("service") if s.get(a+"name") == ".TelegramLiveService")
    assert service.get(a+"exported") == "false" and service.get(a+"foregroundServiceType") == "dataSync"
    perms = {p.get(a+"name") for p in manifest.findall("uses-permission")}
    assert {"android.permission.FOREGROUND_SERVICE","android.permission.FOREGROUND_SERVICE_DATA_SYNC"} <= perms
    release = (app / "build-direct-release.sh").read_text()
    assert '"LIVE_PERMISSIONS", "LIVE_SERVICE"' in release
    live = (java / "TelegramLiveService.java").read_text()
    privacy = (java / "NativePrivacy.java").read_text()
    periodic = (java / "TelegramNotifyJob.java").read_text()
    assert "SESSION_MS=60*60*1000L" in live
    assert "START_NOT_STICKY" in live and "START_STICKY;" not in live
    assert "onTimeout(int startId,int fgsType){finishSession();}" in live
    assert 'Api.request(origin,"telegram/notification-watch"' in live
    assert "Math.min(30000,backoff*2)" in live
    assert "setVisibility(Notification.VISIBILITY_SECRET)" in live
    assert "TelegramLiveService.start(activity)" in privacy
    assert 'if(!FETCHING.compareAndSet(false,true))return false;' in periodic
    assert "ticket==settingsEpoch" in periodic and "TelegramLiveService.stop(c)" in periodic
    assert "setPeriodic(TimeUnit.MINUTES.toMillis(15))" in periodic

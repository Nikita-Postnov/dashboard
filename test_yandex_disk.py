"""Exercise the real authenticated routes against a stateful synthetic Disk API."""
import asyncio
import hashlib
import io
import json
from pathlib import Path

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from starlette.datastructures import UploadFile

import dashboard as D
import yandex_disk as Y


class Remote:
    def __init__(self):
        self.files = {}
        self.ids = {}
        self.dirs = {Y.ROOT, Y.ROOT + "/Files", Y.ROOT + "/.uploads"}
        self.requests = []
        self.bad_hash = False
        self.move_lost = False
        self.async_move = False
        self.redirect = None
        self.status = None
        self.fail_upload = False
        self.parent_disappeared = False
        self.closed = []

    def meta(self, path):
        if path in self.dirs:
            return {"type": "dir", "name": path.rsplit("/", 1)[-1],
                    "resource_id": self.ids.setdefault(path, "id:" + path)}
        if path in self.files:
            content = self.files[path]
            return {"type": "file", "name": path.rsplit("/", 1)[-1], "size": len(content),
                    "path": "disk:/Applications/Private/unrelated", "sha256": "wrong" if self.bad_hash else hashlib.sha256(content).hexdigest()}
        return None

    async def handle(self, request):
        self.requests.append(request)
        params, method = request.url.params, request.method
        endpoint = request.url.path.removeprefix("/v1/disk")
        if request.url.host == "cloud-api.yandex.net":
            assert request.headers["Authorization"] == "OAuth private-test-token"
            if self.status:
                return httpx.Response(self.status, json={"description": "private-test-token signed-url-secret"})
            path = params.get("path")
            if endpoint == "":
                return httpx.Response(200, json={"total_space": 1024**4, "used_space": 1024**3})
            if endpoint == "/resources/upload":
                assert params["overwrite"] == "false"
                return httpx.Response(200, json={"href": "https://uploader1d.dst.yandex.net/upload?path=" + httpx.QueryParams({"p": path})["p"]})
            if endpoint == "/resources/download":
                return httpx.Response(200, json={"href": "https://downloader.dst.yandex.ru/download?" + str(httpx.QueryParams({"p": path}))})
            if endpoint == "/resources/move":
                assert params["overwrite"] == "false"
                if self.parent_disappeared:
                    return httpx.Response(409, json={})
                if path in self.files or path in self.dirs:
                    return httpx.Response(409, json={})
                source = params["from"]
                if source in self.dirs:
                    moving = [p for p in self.dirs if p == source or p.startswith(source + "/")]
                    for old in moving:
                        self.ids[path + old[len(source):]] = self.ids.pop(old, "id:" + old)
                    self.dirs.difference_update(moving)
                    self.dirs.update(path + old[len(source):] for old in moving)
                    self.files = {path + old[len(source):] if old.startswith(source + "/") else old: content
                                  for old, content in self.files.items()}
                elif source not in self.files:
                    return httpx.Response(404, json={})
                else:
                    self.files[path] = self.files.pop(source)
                if self.move_lost:
                    raise httpx.ReadTimeout("private-test-token", request=request)
                if self.async_move:
                    return httpx.Response(202, json={"href": Y.API + "/operations/test-operation"})
                return httpx.Response(201, json={})
            if endpoint == "/operations/test-operation":
                return httpx.Response(200, json={"status": "success"})
            if endpoint == "/resources":
                if method == "PUT":
                    if self.meta(path):
                        return httpx.Response(409, json={})
                    if path.rsplit("/", 1)[0] not in self.dirs:
                        return httpx.Response(404, json={})
                    self.dirs.add(path)
                    return httpx.Response(201, json={})
                if method == "DELETE":
                    if not self.meta(path):
                        return httpx.Response(404, json={})
                    self.files = {p: v for p, v in self.files.items() if p != path and not p.startswith(path + "/")}
                    self.dirs = {p for p in self.dirs if p != path and not p.startswith(path + "/")}
                    return httpx.Response(204)
                data = self.meta(path)
                if not data:
                    return httpx.Response(404, json={})
                if data["type"] == "dir":
                    entries = sorted([p for p in self.files.keys() | self.dirs if p.rsplit("/", 1)[0] == path])
                    offset, limit = int(params.get("offset", "0")), int(params.get("limit", "100"))
                    data["_embedded"] = {"items": [self.meta(p) for p in entries[offset:offset + limit]], "total": len(entries)}
                return httpx.Response(200, json=data)
            raise AssertionError((method, endpoint))
        if request.url.host == "uploader1d.dst.yandex.net":
            assert "authorization" not in request.headers
            if self.fail_upload:
                raise httpx.ConnectError("signed-url-secret", request=request)
            self.files[params["path"]] = await request.aread()
            return httpx.Response(201)
        if request.url.host == "downloader.dst.yandex.ru":
            assert request.headers["authorization"] == "OAuth private-test-token"
            if self.redirect:
                return httpx.Response(302, headers={"Location": self.redirect})
            data = self.files[params["p"]]
            headers = {"Content-Length": str(len(data)), "Accept-Ranges": "bytes"}
            status = 200
            if request.headers.get("range"):
                assert request.headers["range"] == "bytes=1-3"
                headers["Content-Range"] = "bytes 1-3/" + str(len(data))
                data = data[1:4]
                headers["Content-Length"] = str(len(data))
                status = 206
            return httpx.Response(status, headers=headers, stream=httpx.ByteStream(data))
        raise AssertionError("Unexpected outgoing host: " + request.url.host)


@pytest.fixture
def storage(monkeypatch, tmp_path):
    config = tmp_path / "config" / "yandex-disk.json"
    config.parent.mkdir()
    config.write_text(json.dumps({"token": "private-test-token"}))
    config.chmod(0o600)
    monkeypatch.setattr(Y, "CONFIG_PATH", config)
    remote = Remote()
    monkeypatch.setattr(Y, "client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(remote.handle), follow_redirects=False))
    monkeypatch.setattr(D, "_verify_init_data", lambda value: {"owner": D._ADMIN_USER_ID, "guest": 333}.get(value))
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (D._ADMIN_USER_ID, 333))
    with TestClient(D.app) as api:
        yield api, remote, config


def owner():
    return {"X-Telegram-Init-Data": "owner"}


def add(api, name="photo.png", content=b"picture", path=""):
    return api.post("/api/storage/yandex/upload", params={"path": path}, headers=owner(), files={"file": (name, content)})


def test_authentication_and_owner_isolation(storage):
    api, remote, _ = storage
    for headers in ({}, {"X-Telegram-Init-Data": "guest"}, {"Authorization": "Bearer widget-token"}):
        for method, path in (("GET", "quota"), ("GET", "list"), ("GET", "raw?path=a"),
                             ("DELETE", "delete?path=a"), ("POST", "mkdir"), ("POST", "upload")):
            response = api.request(method, "/api/storage/yandex/" + path, headers=headers)
            assert response.status_code == 403
    assert not remote.requests


def test_missing_configuration_does_not_affect_local_storage(storage, monkeypatch, tmp_path):
    api, remote, config = storage
    config.unlink()
    assert api.get("/api/storage/yandex/quota", headers=owner()).json() == {"ok": True, "connected": False}
    assert api.get("/api/storage/yandex/list", headers=owner()).status_code == 503
    monkeypatch.setattr(D, "STORAGE_ROOT", tmp_path / "storage")
    assert api.get("/api/storage/list", headers=owner()).status_code == 200
    assert not remote.requests


@pytest.mark.parametrize("bad", ["../secret", "/secret", "a/../b", "disk:/secret", "a\\b", "a//b", "a/", "./a", "a\x00b", "a\nb", "x" * 256])
def test_paths_cannot_escape_app_folder(storage, bad):
    api, remote, _ = storage
    for endpoint in ("list", "raw", "delete"):
        method = "DELETE" if endpoint == "delete" else "GET"
        assert api.request(method, "/api/storage/yandex/" + endpoint, params={"path": bad}, headers=owner()).status_code == 400
    assert not remote.requests


def test_secure_config_rejects_permissions_corruption_and_symlink(storage):
    api, remote, config = storage
    config.chmod(0o644)
    assert api.get("/api/storage/yandex/quota", headers=owner()).status_code == 503
    config.chmod(0o600)
    config.write_text("{bad")
    assert api.get("/api/storage/yandex/quota", headers=owner()).status_code == 503
    target = config.with_suffix(".real")
    config.rename(target)
    config.symlink_to(target)
    assert api.get("/api/storage/yandex/quota", headers=owner()).status_code == 503
    assert not remote.requests


def test_quota_pagination_unicode_names_and_private_paths(storage):
    api, remote, _ = storage
    quota = api.get("/api/storage/yandex/quota", headers=owner())
    assert quota.json()["disk_total"] == 1024**4
    assert quota.headers["cache-control"] == "no-store"
    remote.dirs.add(Y.ROOT + "/Files/Папка & фото")
    for i in range(105):
        remote.files[Y.ROOT + "/Files/Папка & фото/фото %03d.png" % i] = b"image"
    first = api.get("/api/storage/yandex/list", params={"path": "Папка & фото"}, headers=owner()).json()
    assert len(first["files"]) == 100 and first["next_offset"] == 100
    assert first["files"][0]["rel"] == "Папка & фото/фото 000.png"
    assert first["files"][0]["preview"] == "image"
    assert "Applications" not in str(first)
    second = api.get("/api/storage/yandex/list", params={"path": "Папка & фото", "offset": 100}, headers=owner()).json()
    assert len(second["files"]) == 5 and second["next_offset"] is None
    assert api.get("/api/storage/yandex/list", params={"offset": -1}, headers=owner()).status_code == 400


def test_upload_duplicate_names_and_reversible_delete(storage):
    api, remote, _ = storage
    assert add(api).json() == {"ok": True, "name": "photo.png"}
    assert add(api, content=b"second").json() == {"ok": True, "name": "photo (1).png"}
    assert remote.files[Y.ROOT + "/Files/photo.png"] == b"picture"
    assert remote.files[Y.ROOT + "/Files/photo (1).png"] == b"second"
    assert not any("/.uploads/" in path for path in remote.files)
    response = api.delete("/api/storage/yandex/delete", params={"path": "photo.png"}, headers=owner())
    assert response.json() == {"ok": True}
    request = remote.requests[-1]
    assert request.url.params["permanently"] == "false"
    assert api.delete("/api/storage/yandex/delete", params={"path": ""}, headers=owner()).status_code == 400


def test_upload_failure_has_no_final_file_and_no_secrets(storage):
    api, remote, _ = storage
    remote.fail_upload = True
    response = add(api)
    assert response.status_code == 503
    assert "private-test-token" not in response.text and "signed-url-secret" not in response.text
    assert not remote.files


def test_folder_conflict_does_not_blindly_retry_a_hundred_filenames(storage):
    api, remote, _ = storage
    remote.parent_disappeared = True
    response = add(api)
    assert response.status_code == 409
    assert "Папка изменилась" in response.json()["detail"]
    assert not remote.files
    assert len([r for r in remote.requests if r.url.path.endswith('/move')]) == 1


def test_hash_mismatch_is_not_published(storage, monkeypatch):
    api, remote, _ = storage
    remote.bad_hash = True
    async def no_wait(_):
        pass
    monkeypatch.setattr(Y.asyncio, "sleep", no_wait)
    assert add(api).status_code == 502
    assert not remote.files


@pytest.mark.parametrize("mode", ["move_lost", "async_move"])
def test_move_acknowledgement_and_async_completion(storage, mode):
    api, remote, _ = storage
    setattr(remote, mode, True)
    assert add(api).json() == {"ok": True, "name": "photo.png"}
    assert list(remote.files) == [Y.ROOT + "/Files/photo.png"]


def test_upload_size_guard_and_incomplete_source(storage):
    _, remote, _ = storage
    async def run():
        async with Y.client() as http:
            disk = Y.Disk("private-test-token", http)
            with pytest.raises(HTTPException) as error:
                await disk.upload("", "a", UploadFile(io.BytesIO(b""), size=Y.UPLOAD_LIMIT + 1), Y.UPLOAD_LIMIT + 1)
            assert error.value.status_code == 413
            assert len(remote.requests) == 1
            with pytest.raises(HTTPException):
                await disk.upload("", "a", UploadFile(io.BytesIO(b"short"), size=100), 100)
    asyncio.run(run())
    assert not remote.files


def test_mkdir_injection_and_ordinary_special_characters(storage):
    api, remote, _ = storage
    for name in ("../x", "", "a/b"):
        assert api.post("/api/storage/yandex/mkdir", headers=owner(), json={"path": "", "name": name}).status_code == 400
    assert api.post("/api/storage/yandex/mkdir", headers=owner(), json={"path": "", "name": "Фото & # %"}).json() == {"ok": True}
    assert Y.ROOT + "/Files/Фото & # %" in remote.dirs


def test_private_download_range_filename_and_no_caching(storage):
    api, remote, _ = storage
    name = "кадр & 1.mp4"
    remote.files[Y.ROOT + "/Files/" + name] = b"abcdef"
    response = api.get("/api/storage/yandex/raw", params={"path": name, "tgauth": "owner", "download": 1}, headers={"Range": "bytes=1-3"})
    assert response.status_code == 206 and response.content == b"bcd"
    assert response.headers["content-range"] == "bytes 1-3/6"
    assert response.headers["content-length"] == "3"
    assert response.headers["content-type"] == "video/mp4"
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["content-security-policy"] == "sandbox"
    assert response.headers["content-disposition"].startswith("attachment; filename*=UTF-8''%D0")
    assert api.get("/api/storage/yandex/raw", headers={**owner(), "Range": "bytes=0-1,2-3"}, params={"path": name}).status_code == 416


@pytest.mark.parametrize("url", ["http://downloader.dst.yandex.ru/a", "https://evil.example/a", "https://yandex.net.evil.example/a", "https://127.0.0.1/a", "https://evil@yandex.ru/a", "https://downloader.dst.yandex.ru:8443/a"])
def test_download_redirect_cannot_proxy_other_hosts(storage, url):
    api, remote, _ = storage
    remote.files[Y.ROOT + "/Files/a.txt"] = b"a"
    remote.redirect = url
    response = api.get("/api/storage/yandex/raw", params={"path": "a.txt"}, headers=owner())
    assert response.status_code == 502
    assert all(request.url.host in ("cloud-api.yandex.net", "downloader.dst.yandex.ru") for request in remote.requests)


def test_expired_token_sanitizes_provider_response(storage):
    api, remote, _ = storage
    remote.status = 401
    response = api.get("/api/storage/yandex/quota", headers=owner())
    assert response.status_code == 401
    assert "private-test-token" not in response.text and "signed-url-secret" not in response.text


def test_configuration_roundtrip_atomic_private_save(storage):
    _, remote, config = storage
    remote.dirs.clear()
    remote.dirs.add("app:")
    quota = asyncio.run(Y.check("private-test-token"))
    assert quota["connected"] is True
    assert not remote.files
    Y.save_config("private-test-token")
    assert Y.load_config() == "private-test-token"
    assert config.stat().st_mode & 0o777 == 0o600
    assert config.parent.stat().st_mode & 0o777 == 0o700
    assert list(config.parent.iterdir()) == [config]


def test_connection_probe_never_deletes_an_existing_file_with_the_same_name(storage, monkeypatch):
    _, remote, _ = storage
    monkeypatch.setattr(Y.secrets, "token_hex", lambda length: "fixed")
    original = Y.ROOT + "/Files/.connection-check-fixed.txt"
    remote.files[original] = b"original"
    assert asyncio.run(Y.check("private-test-token"))["connected"] is True
    assert remote.files == {original: b"original"}

"""Integration tests for verified storage moves via the authenticated MiniApp API."""
from pathlib import Path

import httpx
import pytest

import dashboard as D
import storage_transfer as T
import yandex_disk as Y
from test_yandex_disk import storage, owner


@pytest.fixture
def transfer(storage, tmp_path, monkeypatch):
    api, remote, config = storage
    root = tmp_path / "server-files"
    root.mkdir()
    monkeypatch.setattr(D, "STORAGE_ROOT", root)
    monkeypatch.setattr(D, "_storage_free_for_upload", lambda: 1024**3)
    return api, remote, root, config


def move(api, source, path, dest_path="", destination=None, headers=None):
    if destination is None:
        destination = "yandex" if source == "server" else "server"
    return api.post("/api/storage/transfer", headers=owner() if headers is None else headers,
                    json={"source": source, "path": path, "destination": destination,
                          "dest_path": dest_path})


def test_server_to_yandex_moves_bytes_and_removes_original_only_after_hash_verified(transfer):
    api, remote, root, _ = transfer
    (root / "docs").mkdir()
    (root / "docs" / "отчёт.pdf").write_bytes(b"private report")
    remote.dirs.add(Y.ROOT + "/Files/archive")
    result = move(api, "server", "docs/отчёт.pdf", "archive")
    assert result.status_code == 200, result.text
    assert result.json()["moved"] is True
    assert result.json()["dest_path"] == "archive/отчёт.pdf"
    assert remote.files[Y.ROOT + "/Files/archive/отчёт.pdf"] == b"private report"
    assert not (root / "docs" / "отчёт.pdf").exists()


def test_yandex_to_server_move_and_duplicate_name_preserves_existing_file(transfer):
    api, remote, root, _ = transfer
    remote.dirs.add(Y.ROOT + "/Files/work")
    remote.files[Y.ROOT + "/Files/work/data.txt"] = b"yandex"
    (root / "target").mkdir()
    (root / "target" / "data.txt").write_bytes(b"existing")
    response = move(api, "yandex", "work/data.txt", "target")
    assert response.status_code == 200, response.text
    assert response.json()["moved"] is True
    assert response.json()["dest_path"] == "target/data (1).txt"
    assert (root / "target" / "data.txt").read_bytes() == b"existing"
    assert (root / "target" / "data (1).txt").read_bytes() == b"yandex"
    assert Y.ROOT + "/Files/work/data.txt" not in remote.files
    assert not list(root.rglob(".npcore-move-*"))


def test_yandex_to_server_bad_remote_sha_never_publishes_file_or_removes_source(transfer):
    api, remote, root, _ = transfer
    remote.files[Y.ROOT + "/Files/a.txt"] = b"intact"
    remote.bad_hash = True
    result = move(api, "yandex", "a.txt")
    assert result.status_code == 502
    assert Y.ROOT + "/Files/a.txt" in remote.files
    assert list(root.iterdir()) == []


def test_yandex_source_not_deleted_when_remote_delete_fails(transfer):
    api, remote, root, _ = transfer
    remote.files[Y.ROOT + "/Files/a.txt"] = b"intact"
    original = remote.handle
    async def fail_source_deletion(request):
        if request.method == "DELETE" and request.url.params.get("path") == Y.ROOT + "/Files/a.txt":
            return httpx.Response(503, json={})
        return await original(request)
    remote.handle = fail_source_deletion
    response = move(api, "yandex", "a.txt")
    assert response.status_code == 200
    assert response.json()["moved"] is False
    assert response.json()["copied"] is True
    assert (root / "a.txt").read_bytes() == b"intact"
    assert remote.files[Y.ROOT + "/Files/a.txt"] == b"intact"


def test_server_source_is_retained_if_modified_during_upload(transfer):
    api, remote, root, _ = transfer
    file = root / "changing.txt"
    file.write_bytes(b"old bytes")
    original = remote.handle
    async def change_source(request):
        result = await original(request)
        if request.url.path.endswith("/resources/move") and request.method == "POST":
            file.write_bytes(b"new bytes")
        return result
    remote.handle = change_source
    response = move(api, "server", "changing.txt")
    assert response.status_code == 200, response.text
    assert response.json()["moved"] is False
    assert response.json()["copied"] is True
    assert file.read_bytes() == b"new bytes"
    assert remote.files[Y.ROOT + "/Files/changing.txt"] == b"old bytes"


def test_transfer_rejects_unauthorized_and_invalid_paths_before_io(transfer):
    api, remote, root, _ = transfer
    (root / "a.txt").write_bytes(b"a")
    for headers in ({}, {"X-Telegram-Init-Data": "guest"}):
        assert move(api, "server", "a.txt", headers=headers).status_code == 403
    for source, path, target, dest_path in (
        ("server", "../a.txt", "yandex", ""),
        ("yandex", "a/../b", "server", ""),
        ("server", "a.txt", "server", ""),
        ("server", "a.txt", "yandex", "../bad"),
        ("server", "a.txt", "yandex", "folder//bad"),
    ):
        assert move(api, source, path, dest_path, target).status_code == 400
    assert not remote.requests
    assert (root / "a.txt").read_bytes() == b"a"


def test_transfer_rejects_folders_and_oversize_files(transfer, monkeypatch):
    api, remote, root, _ = transfer
    (root / "dir").mkdir()
    (root / "a.txt").write_bytes(b"oversized")
    assert move(api, "server", "dir").status_code == 404
    monkeypatch.setattr(T, "TRANSFER_LIMIT", 3)
    assert move(api, "server", "a.txt").status_code == 413
    assert (root / "a.txt").read_bytes() == b"oversized"
    assert not remote.files


def test_destination_requires_existing_folder_and_source_stays(transfer):
    api, remote, root, _ = transfer
    (root / "a.txt").write_bytes(b"alpha")
    result = move(api, "server", "a.txt", "does-not-exist")
    assert result.status_code == 404
    assert (root / "a.txt").read_bytes() == b"alpha"
    remote.files[Y.ROOT + "/Files/b.txt"] = b"beta"
    result = move(api, "yandex", "b.txt", "does-not-exist")
    assert result.status_code == 404
    assert Y.ROOT + "/Files/b.txt" in remote.files


def test_missing_yandex_connection_keeps_local_file(transfer):
    api, remote, root, config = transfer
    (root / "a.txt").write_bytes(b"a")
    config.unlink()
    assert move(api, "server", "a.txt").status_code == 503
    assert (root / "a.txt").read_bytes() == b"a"
    assert not remote.requests


def test_disk_to_server_insufficient_free_space_preserves_remote_file(transfer, monkeypatch):
    api, remote, root, _ = transfer
    remote.files[Y.ROOT + "/Files/large.txt"] = b"123456"
    monkeypatch.setattr(D, "_storage_free_for_upload", lambda: 3)
    result = move(api, "yandex", "large.txt")
    assert result.status_code == 507
    assert not (root / "large.txt").exists()
    assert Y.ROOT + "/Files/large.txt" in remote.files

def test_symlink_to_local_source_is_rejected_before_upload(transfer, tmp_path):
    api, remote, root, _ = transfer
    real = root / "real.txt"
    real.write_bytes(b"unchanged")
    (root / "alias.txt").symlink_to(real)
    response = move(api, "server", "alias.txt")
    assert response.status_code == 400
    assert real.read_bytes() == b"unchanged"
    assert not remote.files


def test_symlink_to_destination_directory_is_rejected(transfer, tmp_path):
    api, remote, root, _ = transfer
    outside = tmp_path / "outside"
    outside.mkdir()
    (root / "external").symlink_to(outside, target_is_directory=True)
    remote.files[Y.ROOT + "/Files/doc.txt"] = b"protected"
    result = move(api, "yandex", "doc.txt", "external")
    assert result.status_code == 400
    assert not list(outside.iterdir())
    assert Y.ROOT + "/Files/doc.txt" in remote.files

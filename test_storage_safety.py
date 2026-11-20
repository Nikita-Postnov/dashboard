"""Failure injection: damaged stores, failed writes and concurrent edits."""
import asyncio
import json
import os
import stat
from concurrent.futures import ProcessPoolExecutor

import pytest
from fastapi.testclient import TestClient

import dashboard as D
import json_storage as S


@pytest.fixture(autouse=True)
def storage_scope():
    token = S.begin_request()
    yield
    S.end_request(token)


@pytest.mark.parametrize("raw", [b"", b"{broken", b"null", b"123", b"\xff"])
def test_unreadable_store_is_not_an_empty_list(tmp_path, raw):
    path = tmp_path / "data.json"
    path.write_bytes(raw)
    with pytest.raises(S.StorageError):
        S.read(path)
    assert path.read_bytes() == raw


def test_missing_store_can_be_created(tmp_path):
    path = tmp_path / "new.json"
    assert S.read(path) == []
    S.write(path, [{"text": "Новая запись"}])
    assert json.loads(path.read_bytes())[0]["text"] == "Новая запись"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600


@pytest.mark.parametrize("failure", ["serialize", "sync", "replace"])
def test_failed_write_preserves_bytes_and_removes_temporary_file(tmp_path, monkeypatch, failure):
    path = tmp_path / "data.json"
    path.write_text('[{"text":"Исходные данные"}]', encoding="utf-8")
    before = path.read_bytes()
    S.read(path)
    data = [{"text": "Изменённые данные"}]
    def fail(*args):
        raise OSError("injected disk failure")
    if failure == "serialize":
        data = [object()]
    else:
        monkeypatch.setattr(S.os, "fsync" if failure == "sync" else "replace", fail)
    with pytest.raises(S.StorageError):
        S.write(path, data)
    assert path.read_bytes() == before
    assert list(tmp_path.glob(".json-save-*")) == []


def test_successful_write_is_atomic_and_preserves_permissions(tmp_path, monkeypatch):
    path = tmp_path / "data.json"
    path.write_text("[]")
    path.chmod(0o640)
    S.read(path)
    replace = os.replace
    observed = []
    def replacing(source, destination):
        observed.append(path.read_bytes())
        assert json.loads(open(source, "rb").read()) == [{"id": 1}]
        return replace(source, destination)
    monkeypatch.setattr(S.os, "replace", replacing)
    S.write(path, [{"id": 1}])
    assert observed == [b"[]"]
    assert json.loads(path.read_bytes()) == [{"id": 1}]
    assert stat.S_IMODE(path.stat().st_mode) == 0o640



def test_json_rename_is_followed_by_directory_sync(tmp_path, monkeypatch):
    path = tmp_path / "data.json"
    path.write_text("[]")
    S.read(path)
    calls = []
    real_replace = S.os.replace
    real_sync = S._sync_directory

    def tracked_replace(source, destination):
        calls.append("replace")
        return real_replace(source, destination)

    def tracked_sync(parent):
        calls.append("directory_sync")
        assert parent == tmp_path
        return real_sync(parent)

    monkeypatch.setattr(S.os, "replace", tracked_replace)
    monkeypatch.setattr(S, "_sync_directory", tracked_sync)
    S.write(path, [{"id": 1}])

    assert calls == ["replace", "directory_sync"]
    assert json.loads(path.read_bytes()) == [{"id": 1}]


def test_directory_sync_error_reports_uncertain_commit(tmp_path, monkeypatch):
    path = tmp_path / "data.json"
    path.write_text("[]")
    S.read(path)

    def fail_sync(parent):
        raise OSError("injected directory sync failure")

    monkeypatch.setattr(S, "_sync_directory", fail_sync)
    with pytest.raises(S.StorageError, match="могли сохраниться"):
        S.write(path, [{"id": 2}])

    assert json.loads(path.read_bytes()) == [{"id": 2}]
    assert list(tmp_path.glob(".json-save-*")) == []


def test_sequence_rename_is_followed_by_directory_sync(tmp_path, monkeypatch):
    path = tmp_path / "seq.txt"
    calls = []
    real_replace = S.os.replace
    real_sync = S._sync_directory

    def tracked_replace(source, destination):
        calls.append("replace")
        return real_replace(source, destination)

    def tracked_sync(parent):
        calls.append("directory_sync")
        assert parent == tmp_path
        return real_sync(parent)

    monkeypatch.setattr(S.os, "replace", tracked_replace)
    monkeypatch.setattr(S, "_sync_directory", tracked_sync)
    assert S.allocate_id([], path) == 1
    assert calls == ["replace", "directory_sync"]


def test_external_edit_cannot_be_overwritten(tmp_path):
    path = tmp_path / "data.json"
    path.write_text('[{"id":1}]')
    data = S.read(path)
    path.write_text('[{"id":1},{"id":2}]')
    data.append({"id": 3})
    with pytest.raises(S.StorageConflict):
        S.write(path, data)
    assert json.loads(path.read_bytes()) == [{"id": 1}, {"id": 2}]


def test_concurrent_tasks_have_separate_snapshots(tmp_path):
    path = tmp_path / "data.json"
    path.write_text("[]")
    async def run():
        first_read, second_saved = asyncio.Event(), asyncio.Event()
        async def first():
            data = S.read(path)
            first_read.set()
            await second_saved.wait()
            with pytest.raises(S.StorageConflict):
                S.write(path, data + [{"id": 1}])
        async def second():
            await first_read.wait()
            S.write(path, S.read(path) + [{"id": 2}])
            second_saved.set()
        await asyncio.gather(first(), second())
    asyncio.run(run())
    assert json.loads(path.read_bytes()) == [{"id": 2}]


@pytest.mark.parametrize("raw", ['{"wrong":"shape"}', "{damaged"])
def test_note_api_refuses_to_overwrite_a_damaged_store(tmp_path, monkeypatch, raw):
    path = tmp_path / "notes.json"
    path.write_text(raw)
    monkeypatch.setattr(D, "_NOTES_PATH", str(path))
    monkeypatch.setattr(D, "_verify_init_data", lambda value: D._ADMIN_USER_ID)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: True)
    with TestClient(D.app) as client:
        response = client.post("/api/notes", json={"text": "Новое"})
    assert response.status_code == 503 and response.json()["ok"] is False
    assert path.read_text() == raw


def _reserve(path):
    return S.allocate_id([], path)


def test_id_allocation_is_monotonic_after_deletion(tmp_path):
    path = tmp_path / "notes_seq.txt"
    assert S.allocate_id([{"id": 7}], path) == 8
    assert S.allocate_id([], path) == 9
    assert S.allocate_id([{"id": 40}], path) == 41


def test_separate_processes_reserve_distinct_ids(tmp_path):
    path = str(tmp_path / "notes_seq.txt")
    with ProcessPoolExecutor(max_workers=4) as pool:
        ids = list(pool.map(_reserve, [path] * 24))
    assert sorted(ids) == list(range(1, 25))


def test_corrupt_sequence_stops_creation(tmp_path):
    path = tmp_path / "notes_seq.txt"
    path.write_bytes(b"broken")
    with pytest.raises(S.StorageError):
        S.allocate_id([], path)
    assert path.read_bytes() == b"broken"


@pytest.mark.parametrize("setting,reader", [("_BDAY_PATH", "_read_birthdays"), ("_USERS_JSON_PATH", "_users_read")])
def test_damaged_birthdays_and_user_registry_cannot_be_treated_as_empty(tmp_path, monkeypatch, setting, reader):
    path = tmp_path / "data.json"
    path.write_bytes(b"broken")
    monkeypatch.setattr(D, setting, str(path))
    with pytest.raises(S.StorageError):
        getattr(D, reader)()
    assert path.read_bytes() == b"broken"

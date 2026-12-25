"""Undo restores actual file bytes, for every deletion mode and user."""
import asyncio
import json
import sqlite3
from types import SimpleNamespace

import pytest

import dashboard as D
import json_storage
import record_attachments
from audit_test_helpers import expire_trash, cleanup_after_grace


@pytest.fixture
def env(tmp_path, monkeypatch):
    paths = {"_NOTES_PATH": tmp_path / "notes.json", "_TODOS_PATH": tmp_path / "todos.json",
             "_ATTACH_DIR": tmp_path / "attachments", "DB_PATH": tmp_path / "reminders.db"}
    paths["_NOTES_PATH"].write_text("[]")
    paths["_TODOS_PATH"].write_text("{}")
    paths["_ATTACH_DIR"].mkdir()
    with sqlite3.connect(paths["DB_PATH"]) as connection:
        connection.execute("CREATE TABLE reminders(id INTEGER PRIMARY KEY)")
    for key, value in paths.items():
        monkeypatch.setattr(D, key, str(value))
    monkeypatch.setattr(D, "_undo_by_uid", {})
    uid_token = D._REQ_UID.set(D._ADMIN_USER_ID)
    storage_token = json_storage.begin_request()
    yield paths
    json_storage.end_request(storage_token)
    D._REQ_UID.reset(uid_token)


def run(coro):
    return asyncio.run(coro)


def file(env, name):
    directory = env["_ATTACH_DIR"] / name
    directory.mkdir()
    path = directory / "original.txt"
    path.write_bytes(b"original attachment bytes")
    return path


def test_bulk_note_delete_undo_keeps_all_files(env):
    env["_NOTES_PATH"].write_text(json.dumps([{"id": 1}, {"id": 2}, {"id": 3}]))
    files = [file(env, str(number)) for number in (1, 2, 3)]
    assert run(D.api_bulk_delete({"type": "note", "ids": [1, 2]}))["ok"]
    assert all(path.read_bytes() == b"original attachment bytes" for path in files)
    assert run(D.api_undo())["count"] == 2
    assert sorted(note["id"] for note in json.loads(env["_NOTES_PATH"].read_text())) == [1, 2, 3]


@pytest.mark.parametrize("mode", ["single", "bulk", "clear"])
def test_todo_deletion_can_restore_files(env, mode):
    owner = str(D._ADMIN_USER_ID)
    env["_TODOS_PATH"].write_text(json.dumps({owner: {"home": [{"id": 7, "text": "Task", "done": True}]}}))
    path = file(env, "todo_7")
    if mode == "single":
        result = run(D.api_todo_delete(7))
    elif mode == "bulk":
        result = run(D.api_bulk_delete({"type": "todo", "ids": [7]}))
    else:
        result = run(D.api_todos_clear_done())
    assert result["ok"]
    D._cleanup_orphan_attachments()
    assert path.exists(), "undoable task lost its attachment"
    assert run(D.api_undo())["ok"]
    assert json.loads(env["_TODOS_PATH"].read_text())[owner]["home"][0]["id"] == 7
    assert path.read_bytes() == b"original attachment bytes"


def test_cleanup_preserves_other_users_pending_undo(env):
    env["_NOTES_PATH"].write_text('[{"id":1,"user_id":111},{"id":2,"user_id":222}]')
    paths = [file(env, str(number)) for number in (1, 2)]
    for uid, number in ((111, 1), (222, 2)):
        token = D._REQ_UID.set(uid)
        try:
            request = SimpleNamespace(state=SimpleNamespace(uid=uid))
            assert run(D.api_notes_delete(number, request))["ok"]
        finally:
            D._REQ_UID.reset(token)
    assert all(path.exists() for path in paths)
    D._undo_slot(111)["ts"] -= D._UNDO_TTL + 1
    D._cleanup_orphan_attachments()
    assert all(path.exists() for path in paths), "trash outlives the quick undo"
    expire_trash(D.DB_PATH, "note", 1)
    cleanup_after_grace(D)
    assert not paths[0].exists() and paths[1].exists()


@pytest.mark.parametrize("store", ["_NOTES_PATH", "_TODOS_PATH", "DB_PATH"])
def test_cleanup_aborts_if_any_store_is_unreadable(env, store):
    path = file(env, "123")
    env[store].write_bytes(b"broken")
    assert D._cleanup_orphan_attachments() == 0
    assert path.read_bytes() == b"original attachment bytes"


def test_failed_undo_can_be_retried(env, monkeypatch):
    env["_NOTES_PATH"].write_text('[{"id":1,"text":"Keep me"}]')
    path = file(env, "1")
    assert run(D.api_note_delete(1))["ok"]
    write = record_attachments._write
    def fail(*args, **kwargs):
        raise OSError("injected")
    monkeypatch.setattr(record_attachments, "_write", fail)
    assert not run(D.api_undo())["ok"]
    assert run(D.api_undo_peek())["available"] and path.exists()
    monkeypatch.setattr(record_attachments, "_write", write)
    assert run(D.api_undo())["ok"]
    assert path.exists() and not run(D.api_undo_peek())["available"]

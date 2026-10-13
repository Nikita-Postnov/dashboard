"""File transfers must work across all record types and preserve sources on failure."""
import asyncio
import json
import sqlite3
import time

import pytest

import dashboard as D
import json_storage


@pytest.fixture
def env(tmp_path, monkeypatch):
    from test_isolation_audit import SCHEMA
    for setting, name in (("_NOTES_PATH", "notes.json"), ("_TODOS_PATH", "todos.json"),
                           ("_ATTACH_DIR", "attachments"), ("DB_PATH", "reminders.db")):
        monkeypatch.setattr(D, setting, str(tmp_path / name))
    (tmp_path / "notes.json").write_text("[]")
    (tmp_path / "todos.json").write_text("{}")
    with sqlite3.connect(D.DB_PATH) as connection:
        connection.executescript(SCHEMA)
    monkeypatch.setattr(D, "_wake_bot", lambda: None)
    monkeypatch.setattr(D, "_user_chat_thread", lambda uid: (uid, None))
    token = D._REQ_UID.set(D._ADMIN_USER_ID)
    yield tmp_path
    D._REQ_UID.reset(token)


def run(coro):
    return asyncio.run(coro)


def create(kind, text="with file"):
    when = (D.datetime.now(D.MSK) + D.timedelta(days=1)).strftime("%Y-%m-%dT%H:%M")
    ok, rec_id = D._create_target(kind, text, when, "home")
    assert ok
    class Upload:
        filename, content_type = "original.txt", "text/plain"
        async def read(self):
            return b"original attachment bytes"
    handler = {"note": D.api_note_attach, "todo": D.api_todo_attach, "reminder": D.api_rem_attach}[kind]
    result = run(handler(rec_id, Upload()))
    assert result["ok"]
    attachment = result["attachment"]
    directory = {"note": D._attach_note_dir, "todo": D._attach_todo_dir, "reminder": D._attach_rem_dir}[kind](rec_id)
    from pathlib import Path
    return rec_id, attachment, Path(directory) / (attachment["id"] + "_original.txt"), when


@pytest.mark.parametrize("source,target", [(a,b) for a in ("note","todo","reminder")
                                           for b in ("note","todo","reminder") if a != b])
def test_transfer_keeps_downloadable_file_and_removes_source(env, source, target):
    rec_id, attachment, original, when = create(source)
    result = run(D.api_convert(D._ConvertBody(from_type=source, id=rec_id, to_type=target, datetime=when, list="home")))
    assert result["ok"]
    assert D._convert_source(source, rec_id) is None
    get = {"note": D.api_note_attach_get, "todo": D.api_todo_attach_get, "reminder": D.api_rem_attach_get}[target]
    response = run(get(result["id"], attachment["id"]))
    assert response.status_code == 200
    from pathlib import Path
    assert Path(response.path).read_bytes() == b"original attachment bytes"
    D._cleanup_orphan_attachments()
    assert Path(response.path).exists(), "cleanup removed transferred files"


def test_attachment_only_note_can_become_todo(env):
    rec_id, _, _, _ = create("note", text="")
    result = run(D.api_convert(D._ConvertBody(from_type="note", id=rec_id, to_type="todo")))
    assert result["ok"] and D._convert_source("todo", result["id"])["text"] == ""


def test_attachment_only_note_requires_notification_text_for_reminder(env):
    rec_id, _, path, when = create("note", text="")
    result = run(D.api_convert(D._ConvertBody(from_type="note", id=rec_id, to_type="reminder", datetime=when)))
    assert not result["ok"] and D._convert_source("note", rec_id) is not None and path.exists()


def test_legacy_telegram_photo_is_not_silently_discarded(env):
    (env / "notes.json").write_text('[{"id":7,"text":"Legacy photo","photo_file_id":"synthetic-photo"}]')
    result = run(D.api_convert(D._ConvertBody(from_type="note", id=7, to_type="todo")))
    assert not result["ok"]
    assert D._convert_source("note", 7)["photo_file_id"] == "synthetic-photo"


def test_failed_file_copy_keeps_source_and_rolls_back_target(env, monkeypatch):
    rec_id, _, path, _ = create("note")
    def fail(*args):
        raise OSError("injected copy failure")
    monkeypatch.setattr(D.shutil, "copyfileobj", fail)
    result = run(D.api_convert(D._ConvertBody(from_type="note", id=rec_id, to_type="todo")))
    assert not result["ok"]
    assert D._convert_source("note", rec_id) is not None and path.read_bytes() == b"original attachment bytes"
    assert D._convert_source("todo", result["id"]) is None


def test_concurrent_edit_is_not_deleted_after_copy(env, monkeypatch):
    rec_id, _, path, _ = create("note")
    copy = D._convert_files
    def edit_then_copy(*args):
        result = copy(*args)
        notes = json.loads((env / "notes.json").read_text())
        notes[0]["text"] = "Edited concurrently"
        (env / "notes.json").write_text(json.dumps(notes))
        return result
    monkeypatch.setattr(D, "_convert_files", edit_then_copy)
    result = run(D.api_convert(D._ConvertBody(from_type="note", id=rec_id, to_type="todo")))
    assert result["ok"] and result["warning"]
    assert D._convert_source("note", rec_id)["text"] == "Edited concurrently" and path.exists()


@pytest.mark.parametrize("kind", ["note", "todo", "reminder"])
def test_failed_metadata_removal_never_deletes_the_file(env, monkeypatch, kind):
    rec_id, attachment, path, _ = create(kind)
    def fail(*args):
        raise json_storage.StorageError("injected write failure")
    monkeypatch.setattr(D, "_write_json" if kind != "reminder" else "_rem_atts_write", fail)
    delete = {"note": D.api_note_attach_delete, "todo": D.api_todo_attach_del, "reminder": D.api_rem_attach_del}[kind]
    with pytest.raises(json_storage.StorageError):
        run(delete(rec_id, attachment["id"]))
    assert path.read_bytes() == b"original attachment bytes"

import json
import pathlib
import shutil
import sqlite3
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import dashboard as D
import record_attachments as A


@pytest.fixture
def attachment_client(monkeypatch, tmp_path):
    notes = tmp_path / "notes.json"
    todos = tmp_path / "todos.json"
    attachments = tmp_path / "attachments"
    notes.write_text('[{"id": 9, "text": "Чужая заметка", "user_id": 333}]', encoding="utf-8")
    todos.write_text('{"333": {"default": [{"id": 1, "text": "Чужая задача"}]}}', encoding="utf-8")
    database = tmp_path / "reminders.db"
    with sqlite3.connect(database) as connection:
        connection.execute("CREATE TABLE reminders (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, "
                           "user_id INTEGER NOT NULL, thread_id INTEGER, text TEXT NOT NULL, kind TEXT NOT NULL, "
                           "interval_seconds INTEGER, weekday_time_hhmm TEXT, "
                           "next_run_utc_ts INTEGER NOT NULL, enabled INTEGER NOT NULL, created_at_utc_ts INTEGER NOT NULL, "
                           "source TEXT NOT NULL, attachments TEXT, precompleted_due_ts INTEGER)")
    monkeypatch.setattr(D, "_NOTES_PATH", str(notes))
    monkeypatch.setattr(D, "_TODOS_PATH", str(todos))
    monkeypatch.setattr(D, "_NOTE_SEQ_PATH", str(tmp_path / "notes_seq.txt"))
    monkeypatch.setattr(D, "_ATTACH_DIR", str(attachments))
    monkeypatch.setattr(D, "DB_PATH", str(database))
    monkeypatch.setattr(D, "_verify_init_data", lambda value: int(value[4:]) if value.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (111, 333, D._ADMIN_USER_ID))
    wakeups = []
    monkeypatch.setattr(D, "_wake_bot", lambda: wakeups.append(True))
    with TestClient(D.app) as client:
        client.headers["X-Telegram-Init-Data"] = "uid:111"
        client.attachment_test_time = int(time.time()) + 3600
        yield client, notes, todos, attachments, database, wakeups


def create(client, kind="note", text="", request_id="attachment-request-0001", files=None, **changes):
    record = {"type": kind, "text": text, "tags": ["тест"], "list": "Тестовый список",
              "datetime": "", "at_ts": client.attachment_test_time, "request_id": request_id}
    record.update(changes)
    if files is None:
        files = [("files", ("example.png", b"synthetic image bytes", "image/png")),
                 ("files", ("document.txt", b"synthetic document", "text/plain"))]
    return client.post("/api/records/with-attachments", data={"record": json.dumps(record, ensure_ascii=False)}, files=files)


@pytest.mark.parametrize("kind", ["note", "todo"])
def test_attachment_only_creation_is_visible_and_downloadable(attachment_client, kind):
    client, notes, todos, directory, _, _ = attachment_client
    response = create(client, kind)
    assert response.status_code == 200 and response.json()["ok"]
    result = response.json()
    records = json.loads((notes if kind == "note" else todos).read_text(encoding="utf-8"))
    item = records[-1] if kind == "note" else records["111"]["Тестовый список"][0]
    assert item["text"] == "" and len(item["attachments"]) == 2
    assert item["id"] == result["id"] and item["created_at"]
    if kind == "note":
        assert item["tags"] == ["тест"] and item["user_id"] == 111 and records[0]["user_id"] == 333
    else:
        assert records["333"]["default"][0]["text"] == "Чужая задача" and item["done"] is False
    base = "/api/notes" if kind == "note" else "/api/todos"
    for attachment in result["attachments"]:
        download = client.get(f"{base}/{result['id']}/attach/{attachment['id']}")
        assert download.status_code == 200 and download.content
        foreign = client.get(f"{base}/{result['id']}/attach/{attachment['id']}", headers={"X-Telegram-Init-Data": "uid:333"})
        assert foreign.status_code == 404
    assert len(list(directory.rglob("*.*"))) == 2


@pytest.mark.parametrize("kind", ["note", "todo", "reminder"])
def test_retry_after_lost_response_does_not_create_duplicates(attachment_client, kind):
    client, notes, todos, directory, database, wakeups = attachment_client
    text = "Напомнить о файле" if kind == "reminder" else ""
    first = create(client, kind, text=text).json()
    assert first["ok"]
    original_notes, original_todos = notes.read_bytes(), todos.read_bytes()
    second = create(client, kind, text=text).json()
    assert second["duplicate"] and second["id"] == first["id"] and second["attachments"] == first["attachments"]
    assert notes.read_bytes() == original_notes and todos.read_bytes() == original_todos
    assert len(list(directory.rglob("*.*"))) == 2
    if kind == "reminder":
        with sqlite3.connect(database) as connection:
            assert connection.execute("SELECT COUNT(*) FROM reminders").fetchone()[0] == 1
            assert connection.execute("SELECT user_id,chat_id,thread_id FROM reminders").fetchone() == (111, 111, None)
        assert wakeups == [True]


@pytest.mark.parametrize("kind", ["note", "todo", "reminder"])
def test_retry_with_different_payload_is_conflict(attachment_client, kind):
    client, notes, todos, directory, _, _ = attachment_client
    assert create(client, kind, text="Первый текст").json()["ok"]
    saved = notes.read_bytes(), todos.read_bytes(), len(list(directory.rglob("*.*")))
    response = create(client, kind, text="Другой текст")
    assert response.status_code == 409 and response.json()["conflict"]
    assert (notes.read_bytes(), todos.read_bytes(), len(list(directory.rglob("*.*")))) == saved


def test_retry_with_same_name_and_size_but_different_bytes_is_conflict(attachment_client):
    client, _, _, _, _, _ = attachment_client
    first = [("files", ("a.txt", b"abc", "text/plain"))]
    second = [("files", ("a.txt", b"xyz", "text/plain"))]
    assert create(client, files=first).json()["ok"]
    assert create(client, files=second).status_code == 409


@pytest.mark.parametrize("kind", ["note", "todo"])
def test_foreign_user_can_reuse_request_id_but_cannot_reuse_record(attachment_client, kind):
    client, notes, todos, _, _, _ = attachment_client
    first = create(client, kind).json()
    client.headers["X-Telegram-Init-Data"] = "uid:333"
    second = create(client, kind).json()
    assert second["ok"] and not second.get("duplicate")
    if kind == "note":
        assert first["id"] != second["id"]
        assert {item["user_id"] for item in json.loads(notes.read_text(encoding="utf-8")) if item.get("_attachment_create")} == {111, 333}
    else:
        assert len(json.loads(todos.read_text(encoding="utf-8"))["333"]["Тестовый список"]) == 1


@pytest.mark.parametrize("kind", ["note", "todo"])
def test_new_attachment_only_record_can_be_edited_without_adding_text(attachment_client, kind):
    client, _, _, _, _, _ = attachment_client
    item = create(client, kind).json()
    base = "/api/notes" if kind == "note" else "/api/todos"
    response = client.put(f"{base}/{item['id']}", json={"text": "", "tags": ["другой"], "list": "Тестовый список"})
    assert response.json()["ok"]
    assert client.get(f"{base}/{item['id']}/attach/{item['attachments'][0]['id']}").status_code == 200


def test_empty_plain_json_creation_stays_rejected(attachment_client):
    client, notes, todos, _, _, _ = attachment_client
    original = notes.read_bytes(), todos.read_bytes()
    for path in ["/api/notes", "/api/todos"]:
        assert client.post(path, json={"text": "", "attachments": [{"id": "forged"}]}).json()["ok"] is False
    assert (notes.read_bytes(), todos.read_bytes()) == original


@pytest.mark.parametrize("changes", [{"type": "shop"}, {"request_id": "short"}, {"tags": [123]}, {"text": 42}, {"text": "x" * 20001}])
def test_invalid_record_is_rejected_before_writing(attachment_client, changes):
    client, notes, todos, directory, _, _ = attachment_client
    original = notes.read_bytes(), todos.read_bytes()
    assert create(client, **changes).json()["ok"] is False
    assert (notes.read_bytes(), todos.read_bytes()) == original and not directory.exists()


@pytest.mark.parametrize("name,mime,content", [
    ("photo.png", "image/png", b"synthetic image content"),
    ("document.pdf", "application/pdf", b"synthetic pdf content"),
])
def test_attachment_only_reminder_has_no_text_and_downloads(attachment_client, name, mime, content):
    client, _, _, directory, database, wakeups = attachment_client
    files = [("files", (name, content, mime))]
    created = create(client, "reminder", files=files).json()
    assert created["ok"] and len(created["attachments"]) == 1
    with sqlite3.connect(database) as connection:
        row = connection.execute(
            "SELECT text,user_id,attachments FROM reminders WHERE id=?", (created["id"],)
        ).fetchone()
    assert row[0] == "" and row[1] == 111
    assert json.loads(row[2])[0]["name"] == name
    download = client.get(f"/api/reminders/{created['id']}/attach/{created['attachments'][0]['id']}")
    assert download.status_code == 200 and download.content == content
    assert client.get(
        f"/api/reminders/{created['id']}/attach/{created['attachments'][0]['id']}",
        headers={"X-Telegram-Init-Data": "uid:333"},
    ).status_code in (403, 404)
    assert len(wakeups) == 1 and (directory / ("rem_" + str(created["id"]))).exists()
    # Removing the only file must not turn this reminder into a silent empty delivery.
    deletion = client.delete(f"/api/reminders/{created['id']}/attach/{created['attachments'][0]['id']}")
    assert deletion.json()["ok"] is False
    assert "последнее вложение" in deletion.json()["error"]
    assert client.get(f"/api/reminders/{created['id']}/attach/{created['attachments'][0]['id']}").status_code == 200


def test_empty_reminder_without_real_files_stays_rejected(attachment_client):
    client, _, _, directory, database, wakeups = attachment_client
    assert client.post("/api/reminders", json={
        "text": "", "datetime": "2026-12-01T12:00",
        "attachments": [{"id": "forged"}],
    }).json()["ok"] is False
    assert create(client, "reminder", files=[("files", ("blank.png", b"", "image/png"))]).json()["ok"] is False
    with sqlite3.connect(database) as connection:
        assert connection.execute("SELECT COUNT(*) FROM reminders").fetchone()[0] == 0
    assert not directory.exists() and wakeups == []


@pytest.mark.parametrize("changes", [{"datetime": {"invalid": True}, "at_ts": None}, {"at_ts": True}, {"at_ts": "bad"}])
def test_invalid_reminder_time_is_rejected_before_writing(attachment_client, changes):
    client, _, _, directory, _, _ = attachment_client
    assert create(client, "reminder", text="Напомнить", **changes).json()["ok"] is False
    assert not directory.exists()


def test_too_many_files_are_rejected_by_multipart_parser(attachment_client):
    client, notes, _, directory, _, _ = attachment_client
    original = notes.read_bytes()
    files = [("files", (f"file{number}.txt", b"test", "text/plain")) for number in range(11)]
    assert create(client, files=files).status_code == 400
    assert notes.read_bytes() == original and not directory.exists()


@pytest.mark.parametrize("files", [
    [("files", ("empty.txt", b"", "text/plain"))],
    [("files", ("good.txt", b"ok", "text/plain")), ("files", ("empty.txt", b"", "text/plain"))],
])
def test_partial_upload_validation_does_not_leave_empty_or_partial_record(attachment_client, files):
    client, notes, todos, directory, _, _ = attachment_client
    original = notes.read_bytes(), todos.read_bytes()
    assert create(client, files=files).json()["ok"] is False
    assert (notes.read_bytes(), todos.read_bytes()) == original and not directory.exists()


def test_file_limits_are_checked_before_writing(attachment_client, monkeypatch):
    client, notes, _, directory, _, _ = attachment_client
    monkeypatch.setattr(A, "MAX_BYTES", 4)
    original = notes.read_bytes()
    assert create(client, files=[("files", ("large.txt", b"12345", "text/plain"))]).json()["ok"] is False
    monkeypatch.setattr(A, "MAX_BYTES", 20)
    monkeypatch.setattr(A, "MAX_TOTAL_BYTES", 5)
    assert create(client, files=[("files", ("a.txt", b"123", "text/plain")), ("files", ("b.txt", b"456", "text/plain"))]).json()["ok"] is False
    assert notes.read_bytes() == original and not directory.exists()


def test_legacy_tasks_are_not_reassigned_to_new_user(attachment_client):
    client, _, todos, _, _, _ = attachment_client
    todos.write_text('{"Работа": [{"id": 4, "text": "Legacy task"}]}', encoding="utf-8")
    assert create(client, "todo").json()["ok"]
    data = json.loads(todos.read_text(encoding="utf-8"))
    assert data[str(D._ADMIN_USER_ID)]["Работа"][0]["text"] == "Legacy task"
    assert "Работа" not in data["111"]


@pytest.mark.parametrize("kind", ["note", "todo", "reminder"])
def test_disk_failure_rolls_back_files_and_record_and_allows_retry(attachment_client, monkeypatch, kind):
    client, notes, todos, directory, database, _ = attachment_client
    original_store = A._store_files
    def failed_store(folder, files, created_at, written):
        original_store(folder, files[:1], created_at, written)
        raise OSError("Synthetic disk failure")
    original = notes.read_bytes(), todos.read_bytes()
    monkeypatch.setattr(A, "_store_files", failed_store)
    assert create(client, kind, text="Текст").status_code == 503
    assert (notes.read_bytes(), todos.read_bytes()) == original
    assert not list(directory.rglob("*.*"))
    with sqlite3.connect(database) as connection:
        assert connection.execute("SELECT COUNT(*) FROM reminders").fetchone()[0] == 0
    monkeypatch.setattr(A, "_store_files", original_store)
    assert create(client, kind, text="Текст").json()["ok"]


def test_corrupt_storage_is_not_overwritten(attachment_client):
    client, notes, _, directory, _, _ = attachment_client
    notes.write_bytes(b"broken json")
    assert create(client).status_code == 503
    assert notes.read_bytes() == b"broken json" and not directory.exists()


def test_json_write_failure_removes_already_written_files(attachment_client, monkeypatch):
    client, notes, _, directory, _, _ = attachment_client
    original = notes.read_bytes()
    def fail_write(*arguments):
        raise OSError("Synthetic JSON failure")
    monkeypatch.setattr(A, "_write", fail_write)
    assert create(client).status_code == 503
    assert notes.read_bytes() == original and not list(directory.rglob("*.*"))


def test_parallel_retry_creates_one_record(attachment_client):
    client, notes, _, directory, _, _ = attachment_client
    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(lambda ignored: create(client).json(), range(2)))
    assert all(result["ok"] for result in results) and results[0]["id"] == results[1]["id"]
    assert sum(bool(result.get("duplicate")) for result in results) == 1
    assert len(json.loads(notes.read_text(encoding="utf-8"))) == 2
    assert len(list(directory.rglob("*.*"))) == 2


def test_gate_rejects_without_telegram_authorization(attachment_client):
    client, notes, _, directory, _, _ = attachment_client
    original = notes.read_bytes()
    client.headers.clear()
    assert create(client).status_code == 403
    assert notes.read_bytes() == original and not directory.exists()


def test_creation_attachments_interactions():
    node = shutil.which("node")
    if node is None:
        pytest.skip("Node.js is required for MiniApp interaction tests")
    result = subprocess.run([node, "--test", str(pathlib.Path(__file__).with_suffix(".cjs"))],
                            capture_output=True, text=True, encoding="utf-8", timeout=30, check=False)
    assert result.returncode == 0, result.stdout + result.stderr

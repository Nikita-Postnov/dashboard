import json
import pathlib
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import dashboard as D
import quick_notes as Q


@pytest.fixture
def note_client(monkeypatch, tmp_path):
    storage = tmp_path / "notes.json"
    notes = [
        {"id": 7, "text": "Исходный текст", "user_id": 111, "tags": ["Соня"],
         "created_at": "2026-01-01", "attachments": [{"id": "test-image"}], "pinned": True},
        {"id": 88, "text": "Другая заметка", "user_id": 111, "tags": ["соня"]},
        {"id": 99, "text": "Чужая заметка", "user_id": 333, "tags": ["Соня"]},
    ] + [{"id": number, "text": "Поздняя заметка", "user_id": 111} for number in range(100, 160)]
    storage.write_text(json.dumps(notes, ensure_ascii=False), encoding="utf-8")
    monkeypatch.setattr(D, "_NOTES_PATH", str(storage))
    monkeypatch.setattr(D, "_verify_init_data", lambda value: int(value[4:]) if value.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (111, 333, D._ADMIN_USER_ID))
    def forbidden_llm(prompt):
        pytest.fail("Explicit append commands must not invoke AI")
    monkeypatch.setattr(D, "_quick_llm", forbidden_llm)
    with TestClient(D.app) as client:
        client.headers["X-Telegram-Init-Data"] = "uid:111"
        yield client, storage


def payload(client, note_id=7, **changes):
    target = client.get("/api/quick_notes", params={"note_id": note_id}).json()["items"][0]
    result = {"text": "Добавление\nВторой абзац", "version": target["version"],
              "confirmed": True, "request_id": "test-append-request-0001"}
    result.update(changes)
    return result


@pytest.mark.parametrize("command", [
    "Допиши в заметку №7: тест", "В заметку #7 допиши: тест",
    "Дописать в заметку 7: тест", "Добавьте текст в заметку номер 7: тест",
    "В заметку id:7 добавь: тест",
])
def test_direct_command_addresses_real_id(note_client, command):
    client, storage = note_client
    original = storage.read_bytes()
    data = client.post("/api/quick_parse", json={"text": command}).json()
    assert data["ok"] and data["direct"] and not data["ai"]
    item = data["items"][0]
    assert item["type"] == "note_append" and item["note_id"] == 7
    assert item["targets"][0]["id"] == 7
    assert item["text"] == "тест" and "confirmed" not in item
    assert storage.read_bytes() == original


def test_multiline_append_preserved(note_client):
    client, _ = note_client
    item = client.post("/api/quick_parse", json={"text": "Допиши в заметку №7: абзац\n\nещё  текст"}).json()["items"][0]
    assert item["text"] == "абзац\n\nещё  текст"


def test_long_append_is_not_silently_truncated(note_client):
    client, _ = note_client
    response = client.post("/api/quick_parse", json={"text": "Допиши в заметку №7: " + "я" * 3001})
    assert response.json()["ok"] is False


def test_tag_lookup_requires_explicit_id_choice(note_client):
    client, _ = note_client
    item = client.post("/api/quick_parse", json={"text": "В заметку с тегом Соня допиши: тест"}).json()["items"][0]
    assert "note_id" not in item and "confirmed" not in item
    assert [target["id"] for target in item["targets"]] == [88, 7]
    assert [target["id"] for target in client.get("/api/quick_notes", params={"tag": "#СОНЯ"}).json()["items"]] == [88, 7]


@pytest.mark.parametrize("note_id", [99, 999])
def test_missing_or_foreign_note_never_becomes_creation(note_client, note_id):
    client, storage = note_client
    original = storage.read_bytes()
    item = client.post("/api/quick_parse", json={"text": f"Допиши в заметку №{note_id}: тест"}).json()["items"][0]
    assert item["type"] == "note_append" and item["targets"] == [] and item["err"]
    data = payload(client)
    assert client.post(f"/api/notes/{note_id}/append", json=data).json()["ok"] is False
    assert storage.read_bytes() == original


@pytest.mark.parametrize("command", [
    "Допиши в заметку №7: ", "Допиши в заметку №7 без двоеточия",
    "Допиши в заметку №0: тест", "В заметку Соня допиши: тест",
])
def test_invalid_append_command_does_not_fall_back_to_ai(note_client, command):
    client, storage = note_client
    original = storage.read_bytes()
    assert client.post("/api/quick_parse", json={"text": command}).json()["ok"] is False
    assert storage.read_bytes() == original


@pytest.mark.parametrize("query", [{}, {"note_id": 0}, {"note_id": -1}, {"note_id": 7, "tag": "Соня"}, {"tag": " "}])
def test_invalid_target_query_rejected(note_client, query):
    client, _ = note_client
    assert client.get("/api/quick_notes", params=query).json()["ok"] is False


@pytest.mark.parametrize("confirmed", [False, None, 1, "true"])
def test_explicit_confirmation_required(note_client, confirmed):
    client, storage = note_client
    data = payload(client, confirmed=confirmed)
    original = storage.read_bytes()
    assert client.post("/api/notes/7/append", json=data).json()["ok"] is False
    assert storage.read_bytes() == original


def test_append_preserves_content_metadata_and_other_notes(note_client):
    client, storage = note_client
    original = json.loads(storage.read_text(encoding="utf-8"))
    response = client.post("/api/notes/7/append", json=payload(client))
    assert response.status_code == 200 and response.json() == {"ok": True, "id": 7}
    result = json.loads(storage.read_text(encoding="utf-8"))
    assert result[0]["text"] == "Исходный текст\nДобавление\nВторой абзац"
    for key in ["id", "user_id", "tags", "created_at", "attachments", "pinned"]:
        assert result[0][key] == original[0][key]
    assert result[1:] == original[1:]
    assert result[0]["edited_at"]
    assert not list(storage.parent.glob(".quick-note-*.tmp"))


def test_retry_is_persistently_idempotent(note_client):
    client, storage = note_client
    data = payload(client)
    assert client.post("/api/notes/7/append", json=data).json()["ok"]
    saved = storage.read_bytes()
    assert client.post("/api/notes/7/append", json=data).json()["duplicate"] is True
    assert storage.read_bytes() == saved
    data["text"] = "Другой текст"
    assert client.post("/api/notes/7/append", json=data).status_code == 409
    assert storage.read_bytes() == saved


def test_changed_preview_is_rejected_without_overwrite(note_client):
    client, storage = note_client
    data = payload(client)
    notes = json.loads(storage.read_text(encoding="utf-8"))
    notes[0]["text"] = "Изменено другим редактором"
    storage.write_text(json.dumps(notes, ensure_ascii=False), encoding="utf-8")
    edited = storage.read_bytes()
    response = client.post("/api/notes/7/append", json=data)
    assert response.status_code == 409 and response.json()["conflict"]
    assert storage.read_bytes() == edited
    refreshed = payload(client, request_id="test-append-request-0002")
    assert client.post("/api/notes/7/append", json=refreshed).json()["ok"]
    assert json.loads(storage.read_text(encoding="utf-8"))[0]["text"].startswith("Изменено другим редактором\n")


@pytest.mark.parametrize("changes", [
    {"text": ""}, {"text": " "}, {"text": None}, {"text": 12}, {"text": "x" * 3001},
    {"version": ""}, {"version": None}, {"request_id": "x"}, {"request_id": None},
])
def test_invalid_append_payload_does_not_write(note_client, changes):
    client, storage = note_client
    data = payload(client, **changes)
    original = storage.read_bytes()
    response = client.post("/api/notes/7/append", json=data)
    assert response.json()["ok"] is False
    assert storage.read_bytes() == original


def test_gate_and_owner_isolation(note_client):
    client, storage = note_client
    data = payload(client)
    original = storage.read_bytes()
    assert client.post("/api/notes/7/append", json=data, headers={"X-Telegram-Init-Data": ""}).status_code == 403
    assert client.get("/api/quick_notes?note_id=7", headers={"X-Telegram-Init-Data": ""}).status_code == 403
    assert client.post("/api/notes/7/append", json=data, headers={"X-Telegram-Init-Data": "uid:333"}).json()["ok"] is False
    assert client.get("/api/quick_notes?note_id=7", headers={"X-Telegram-Init-Data": "uid:333"}).json()["items"] == []
    assert storage.read_bytes() == original


def test_corrupt_storage_is_not_reset(note_client):
    client, storage = note_client
    data = payload(client)
    storage.write_bytes(b"broken json")
    assert client.get("/api/quick_notes?note_id=7").json()["ok"] is False
    assert client.post("/api/notes/7/append", json=data).status_code == 503
    assert storage.read_bytes() == b"broken json"


def test_duplicate_ids_are_not_chosen_arbitrarily(note_client):
    client, storage = note_client
    data = payload(client)
    notes = json.loads(storage.read_text(encoding="utf-8"))
    notes.append(dict(notes[0], text="Дубликат номера"))
    storage.write_text(json.dumps(notes), encoding="utf-8")
    original = storage.read_bytes()
    assert client.get("/api/quick_notes?note_id=7").json()["ok"] is False
    assert client.post("/api/notes/7/append", json=data).status_code == 409
    assert storage.read_bytes() == original


def test_two_appends_with_same_preview_do_not_overwrite(note_client):
    client, storage = note_client
    data = payload(client)
    def save(request_id):
        try:
            return Q.append(storage, 111, D._note_owned, 7, data["text"], data["version"], request_id)
        except Q.NoteConflict:
            return {"conflict": True}
    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(save, ["parallel-request-0001", "parallel-request-0002"]))
    assert sum(bool(result.get("ok")) for result in results) == 1
    assert sum(bool(result.get("conflict")) for result in results) == 1
    assert json.loads(storage.read_text(encoding="utf-8"))[0]["text"].count(data["text"]) == 1


def test_detected_whole_file_change_leaves_new_file_intact(note_client, monkeypatch):
    client, storage = note_client
    data = payload(client)
    original_dump = Q.json.dump
    def concurrent_dump(notes, handle, **options):
        original_dump(notes, handle, **options)
        storage.write_text('[{"id": 999, "text": "Другой процесс"}]', encoding="utf-8")
    monkeypatch.setattr(Q.json, "dump", concurrent_dump)
    assert client.post("/api/notes/7/append", json=data).status_code == 409
    assert json.loads(storage.read_text(encoding="utf-8")) == [{"id": 999, "text": "Другой процесс"}]
    assert not list(storage.parent.glob(".quick-note-*.tmp"))


def test_non_append_text_keeps_original_parser():
    assert Q.parse_command("Купить бананы, яблоки") is None
    assert Q.parse_command("Записать мысль о заметках") is None


def test_quick_destinations_interactions():
    node = shutil.which("node")
    if node is None:
        pytest.skip("Node.js is required for MiniApp interaction tests")
    result = subprocess.run([node, "--test", str(pathlib.Path(__file__).with_name("test_quick_destinations.cjs"))],
                            capture_output=True, text=True, encoding="utf-8", timeout=30, check=False)
    assert result.returncode == 0, result.stdout + result.stderr

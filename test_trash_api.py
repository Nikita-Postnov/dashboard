"""Интеграционные проверки корзины заметок без изменения рабочих данных."""
import json

from test_creation_attachments import attachment_client


def test_note_delete_and_restore_survives_client_request(attachment_client):
    client, notes, _, _, _, _ = attachment_client
    created = client.post("/api/notes", json={"text": "Восстановить меня"}).json()
    assert created["ok"], created
    nid = created["id"]
    deleted = client.delete(f"/api/notes/{nid}")
    assert deleted.status_code == 200 and deleted.json()["ok"]
    tid = deleted.json()["trash_id"]
    assert all(rec["id"] != nid for rec in json.loads(notes.read_text()))
    items = client.get("/api/trash").json()["items"]
    assert any(item["trash_id"] == tid for item in items)
    recovered = client.post(f"/api/trash/{tid}/restore")
    assert recovered.status_code == 200, recovered.text
    assert recovered.json()["id"] == nid
    assert any(rec["id"] == nid for rec in json.loads(notes.read_text()))
    assert client.get("/api/trash").json()["items"] == []


def test_trash_is_hidden_from_another_user(attachment_client):
    client, _, _, _, _, _ = attachment_client
    created = client.post("/api/notes", json={"text": "Только для владельца"}).json()
    tid = client.delete(f"/api/notes/{created['id']}").json()["trash_id"]
    client.headers["X-Telegram-Init-Data"] = "uid:333"
    assert client.get("/api/trash").json()["items"] == []
    response = client.post(f"/api/trash/{tid}/restore")
    assert response.status_code == 409


def test_restore_twice_returns_conflict(attachment_client):
    client, _, _, _, _, _ = attachment_client
    created = client.post("/api/notes", json={"text": "Раз"}).json()
    tid = client.delete(f"/api/notes/{created['id']}").json()["trash_id"]
    assert client.post(f"/api/trash/{tid}/restore").status_code == 200
    assert client.post(f"/api/trash/{tid}/restore").status_code == 409


def test_trash_restore_disables_legacy_undo(attachment_client):
    import dashboard as D
    client, _, _, _, _, _ = attachment_client
    created = client.post("/api/notes", json={"text": "Без дубликата"}).json()
    tid = client.delete(f"/api/notes/{created['id']}").json()["trash_id"]
    assert D._undo_slot(111)["kind"] == "note_delete"
    assert client.post(f"/api/trash/{tid}/restore").status_code == 200
    assert D._undo_slot(111)["kind"] is None

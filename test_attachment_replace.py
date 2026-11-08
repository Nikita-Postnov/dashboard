"""#НП: Проверки безопасной замены бинарных вложений без потери исходных записей."""
import json
import sqlite3
from pathlib import Path

import pytest

from test_creation_attachments import attachment_client, create


def replace(client, kind, rid, att, content=b"новый файл", name="новое.txt", **headers):
    values = {
        "X-NPCore-Attachment-Expected-Name": att["name"],
        "X-NPCore-Attachment-Expected-Size": str(att["size"]),
    }
    values.update(headers)
    return client.post(
        f"/api/{kind}/{rid}/attach/{att['id']}/replace",
        headers=values,
        files={"file": (name, content, "text/plain")},
    )


@pytest.mark.parametrize("kind", ["note", "todo", "reminder"])
def test_replace_attachment_keeps_record_and_replaces_binary(attachment_client, kind):
    client, notes, todos, directory, database, _ = attachment_client
    body_kind = {"note": "notes", "todo": "todos", "reminder": "reminders"}[kind]
    original = create(client, kind, text="Оставить запись", request_id="replace-record-000001")
    assert original.status_code == 200 and original.json()["ok"]
    initial = original.json()
    rid = initial["id"]
    old = initial["attachments"][0]
    second = initial["attachments"][1]
    payload = b"fresh-content-for-replacement"
    result = replace(client, body_kind, rid, old, content=payload)
    assert result.status_code == 200, result.text
    assert result.json()["ok"]
    new = result.json()["attachment"]
    assert new["id"] != old["id"]
    assert new["name"] == "новое.txt"
    assert new["size"] == len(payload)
    if kind == "note":
        items = json.loads(notes.read_text(encoding="utf-8"))
        record = next(x for x in items if x.get("id") == rid)
        folder = directory / str(rid)
    elif kind == "todo":
        items = json.loads(todos.read_text(encoding="utf-8"))
        record = items["111"]["Тестовый список"][0]
        folder = directory / f"todo_{rid}"
    else:
        with sqlite3.connect(database) as connection:
            row = connection.execute("SELECT text,attachments FROM reminders WHERE id=?", (rid,)).fetchone()
        assert row[0] == "Оставить запись"
        record = {"attachments": json.loads(row[1])}
        folder = directory / f"rem_{rid}"
    assert record["attachments"][0] == new
    assert record["attachments"][1] == second
    if kind != "reminder":
        assert record["text"] == "Оставить запись"
    assert (folder / (new["id"] + "_" + new["name"])).read_bytes() == payload
    assert not (folder / (old["id"] + "_" + old["name"])).exists()
    assert (folder / (second["id"] + "_" + second["name"])).exists()


@pytest.mark.parametrize("kind", ["note", "todo", "reminder"])
def test_replace_attachment_rejects_stale_or_foreign_user(attachment_client, kind):
    client, notes, todos, directory, database, _ = attachment_client
    api = {"note": "notes", "todo": "todos", "reminder": "reminders"}[kind]
    original = create(client, kind, text="Сохранить", request_id="replace-record-000002").json()
    rid = original["id"]
    att = original["attachments"][0]
    before = set(path for path in directory.rglob("*") if path.is_file())
    stale = replace(client, api, rid, att,
                    **{"X-NPCore-Attachment-Expected-Size": str(att["size"] + 1)})
    assert stale.status_code == 409
    client.headers["X-Telegram-Init-Data"] = "uid:333"
    foreign = replace(client, api, rid, att)
    assert foreign.status_code == 404
    after = set(path for path in directory.rglob("*") if path.is_file())
    assert before == after


@pytest.mark.parametrize("kind", ["note", "todo", "reminder"])
def test_replace_attachment_refuses_empty_content(attachment_client, kind):
    client, notes, todos, directory, database, _ = attachment_client
    api = {"note": "notes", "todo": "todos", "reminder": "reminders"}[kind]
    initial = create(client, kind, text="Сохранить", request_id="replace-record-000003").json()
    att = initial["attachments"][0]
    before = [p.read_bytes() for p in sorted(directory.rglob("*")) if p.is_file()]
    response = replace(client, api, initial["id"], att, content=b"")
    assert response.status_code == 413
    after = [p.read_bytes() for p in sorted(directory.rglob("*")) if p.is_file()]
    assert before == after


def test_replace_note_rolls_back_new_file_when_json_save_fails(attachment_client, monkeypatch):
    client, notes, todos, directory, database, _ = attachment_client
    initial = create(client, "note", text="Сохранить", request_id="replace-record-000004").json()
    att = initial["attachments"][0]
    original = notes.read_bytes()
    files = {p: p.read_bytes() for p in directory.rglob("*") if p.is_file()}
    import record_attachments
    def fail(*_args, **_kwargs):
        raise OSError("synthetic write failure")
    monkeypatch.setattr(record_attachments, "_write", fail)
    try:
        replace(client, "notes", initial["id"], att)
    except Exception:
        pass
    assert notes.read_bytes() == original
    assert {p: p.read_bytes() for p in directory.rglob("*") if p.is_file()} == files

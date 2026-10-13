"""Тест toggle-pin эндпоинта (логика напрямую, в обход HTTP/auth)."""
import json
import asyncio
import importlib


def _run(coro):
    return asyncio.run(coro)


def test_toggle_pin_flips(tmp_path, monkeypatch):
    import dashboard as D
    notes_path = tmp_path / "notes.json"
    notes_path.write_text(json.dumps([
        {"id": 1, "text": "a", "tags": [], "pinned": False},
        {"id": 2, "text": "b", "tags": [], "pinned": True},
    ]), encoding="utf-8")
    monkeypatch.setattr(D, "_NOTES_PATH", str(notes_path))

    # False -> True
    r = _run(D.api_note_toggle_pin(1))
    assert r["ok"] is True and r["pinned"] is True
    data = json.loads(notes_path.read_text(encoding="utf-8"))
    assert next(n for n in data if n["id"] == 1)["pinned"] is True
    # text/tags не тронуты
    assert next(n for n in data if n["id"] == 1)["text"] == "a"

    # True -> False (toggle обратно)
    r = _run(D.api_note_toggle_pin(1))
    assert r["pinned"] is False


def test_toggle_pin_not_found(tmp_path, monkeypatch):
    import dashboard as D
    notes_path = tmp_path / "notes.json"
    notes_path.write_text("[]", encoding="utf-8")
    monkeypatch.setattr(D, "_NOTES_PATH", str(notes_path))
    r = _run(D.api_note_toggle_pin(999))
    assert r["ok"] is False and r["error"] == "not found"


def test_toggle_pin_missing_field_defaults_false(tmp_path, monkeypatch):
    import dashboard as D
    notes_path = tmp_path / "notes.json"
    notes_path.write_text(json.dumps([{"id": 5, "text": "x", "tags": []}]), encoding="utf-8")
    monkeypatch.setattr(D, "_NOTES_PATH", str(notes_path))
    # нет поля pinned -> default False -> toggle -> True
    r = _run(D.api_note_toggle_pin(5))
    assert r["pinned"] is True

"""Isolated backend checks for Words, Vault, Spell and Translator tabs.

No live credentials or user records: the vault receives synthetic ciphertext
bytes in a temporary SQLite DB. Translator avoids remote provider calls.
"""
import base64
import json
import sqlite3

import pytest
from fastapi.testclient import TestClient

import dashboard as D


@pytest.fixture
def local_services(tmp_path, monkeypatch):
    owner = D._ADMIN_USER_ID
    path = tmp_path / "words.json"
    path.write_text("[]", encoding="utf-8")
    vault_path = tmp_path / "vault.sqlite"
    conn = sqlite3.connect(str(vault_path))
    conn.execute(
        "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT,"
        "user_id INTEGER NOT NULL, title TEXT NOT NULL, nonce BLOB NOT NULL,"
        "blob BLOB NOT NULL, created INTEGER NOT NULL, fav INTEGER NOT NULL DEFAULT 0)"
    )
    conn.commit()
    conn.close()
    monkeypatch.setattr(D, "_WORDS_PATH", str(path))
    monkeypatch.setattr(D, "VAULT_DB", str(vault_path))
    monkeypatch.setattr(D, "_verify_init_data",
                        lambda token: owner if token == "qa-owner" else
                        333 if token == "qa-guest" else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (owner, 333))
    with TestClient(D.app) as client:
        client.headers["X-Telegram-Init-Data"] = "qa-owner"
        yield client, path, vault_path


def test_words_create_read_edit_delete_and_owner_restriction(local_services):
    client, path, _ = local_services
    new = {"word": "Проверка", "definition": "Тестовое значение",
           "example": "Это пример.", "synonyms": ["испытание"]}
    created = client.post("/api/words", json=new)
    assert created.status_code == 200 and created.json()["ok"], created.text
    items = client.get("/api/words").json()["items"]
    assert len(items) == 1 and items[0]["word"] == "Проверка"
    assert items[0]["definition"] == "Тестовое значение"
    updated = client.post("/api/words/edit", json={
        "word": "Проверка", "definition": "Исправленное определение",
        "example": "Другое предложение",
    })
    assert updated.json()["ok"], updated.text
    assert client.get("/api/words").json()["items"][0]["definition"] == "Исправленное определение"
    denied = client.get("/api/words", headers={"X-Telegram-Init-Data": "qa-guest"})
    assert denied.status_code == 403
    deleted = client.post("/api/words/delete", json={"word": "Проверка"})
    assert deleted.json()["ok"], deleted.text
    assert client.get("/api/words").json()["items"] == []
    assert json.loads(path.read_text(encoding="utf-8")) == []


def test_vault_ciphertext_create_read_edit_delete_with_temp_db(local_services):
    client, _, vault_path = local_services
    first = {"title": "QA Зашифрованная запись",
             "nonce": base64.b64encode(b"123456789012").decode(),
             "blob": base64.b64encode(b"synthetic-ciphertext-1").decode()}
    added = client.post("/api/vault/item", json=first)
    assert added.status_code == 200 and added.json()["ok"], added.text
    item_id = added.json()["id"]
    rows = client.get("/api/vault/items").json()
    assert len(rows) == 1 and rows[0]["id"] == item_id
    assert rows[0]["blob"] == first["blob"]

    guest = {"X-Telegram-Init-Data": "qa-guest"}
    assert client.get("/api/vault/items", headers=guest).status_code == 403
    assert client.delete(f"/api/vault/item/{item_id}", headers=guest).status_code == 403

    changed = {**first, "title": "QA Изменено",
               "blob": base64.b64encode(b"synthetic-ciphertext-2").decode()}
    assert client.put(f"/api/vault/item/{item_id}", json=changed).json()["ok"]
    rows = client.get("/api/vault/items").json()
    assert len(rows) == 1 and rows[0]["title"] == "QA Изменено"
    assert rows[0]["blob"] == changed["blob"]
    assert client.delete(f"/api/vault/item/{item_id}").json()["ok"]
    assert client.get("/api/vault/items").json() == []
    with sqlite3.connect(str(vault_path)) as conn:
        assert conn.execute("SELECT count(*) FROM items").fetchone()[0] == 0


def test_spell_validation_without_external_provider(local_services):
    client, _, _ = local_services
    for text in ("", "  ", "1?!", "а" * 501):
        response = client.post("/api/spell", json={"text": text})
        assert response.status_code == 200, response.text
        assert response.json()["ok"] is False


def test_translator_language_catalog_and_local_same_language(local_services):
    client, _, _ = local_services
    languages = client.get("/api/translator/languages")
    assert languages.status_code == 200 and languages.json()["ok"]
    assert {x["code"] for x in languages.json()["languages"]} >= {"ru", "en"}
    response = client.post("/api/translator", json={
        "text": "Проверка перевода", "source": "ru", "target": "ru",
    })
    assert response.status_code == 200 and response.json()["ok"], response.text
    assert response.json()["text"] == "Проверка перевода"
    invalid = client.post("/api/translator", json={
        "text": "", "source": "ru", "target": "en",
    })
    assert invalid.status_code == 422 or invalid.status_code == 400

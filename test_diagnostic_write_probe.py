"""Тесты записи, чтения, удаления и изоляции диагностических SQLite-записей."""
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

import dashboard as D
import diagnostic_write_probe as P
from test_auth_signatures import keys, telegram  # noqa: F401


OWNER = D._ADMIN_USER_ID
OTHER = 333444
ROUTE = "/api/diagnostics/storage-write"


def signed(uid):
    return {"X-Telegram-Init-Data": telegram(user=json.dumps({"id": uid}))}


@pytest.fixture
def isolated_db(monkeypatch, tmp_path):
    path = tmp_path / "reminders.db"
    with sqlite3.connect(path) as conn:
        conn.execute(
            "CREATE TABLE reminders (id INTEGER PRIMARY KEY, user_id INTEGER, text TEXT)"
        )
        conn.execute(
            "INSERT INTO reminders (id,user_id,text) VALUES (?,?,?)",
            (1, OWNER, "PRIVATE REMINDER: keep this record"),
        )
        conn.execute(
            "INSERT INTO reminders (id,user_id,text) VALUES (?,?,?)",
            (2, OTHER, "OTHER PRIVATE REMINDER"),
        )
    users = tmp_path / "users.json"
    users.write_text(json.dumps({
        str(OWNER): {"role": "owner"},
        str(OTHER): {"role": "user"},
    }))
    monkeypatch.setattr(D, "_USERS_JSON_PATH", str(users))
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid in (OWNER, OTHER))
    monkeypatch.setattr(D, "DB_PATH", str(path))
    return path


def current_rows(path):
    with sqlite3.connect(path) as conn:
        reminders = conn.execute("SELECT id,user_id,text FROM reminders ORDER BY id").fetchall()
        diag = conn.execute("SELECT nonce,user_id,payload FROM npcore_storage_diagnostic_probe").fetchall()
    return reminders, diag


def test_real_commit_read_delete_and_user_data_untouched(isolated_db):
    path = isolated_db
    with sqlite3.connect(path) as db:
        before = db.execute("SELECT id,user_id,text FROM reminders ORDER BY id").fetchall()
    result = P.check_write_cycle(path, OWNER)
    assert result == {"write": True, "read": True, "delete": True}
    after, diag = current_rows(path)
    assert after == before
    assert diag == []


def test_commit_visible_to_independent_connection_before_cleanup(isolated_db):
    path = isolated_db
    milestones = []

    def checkpoint(stage):
        milestones.append(stage)
        if stage == "saved":
            with sqlite3.connect(path) as db:
                value = db.execute(
                    "SELECT payload FROM npcore_storage_diagnostic_probe WHERE user_id=?",
                    (OWNER,),
                ).fetchone()
            assert value is not None and len(value[0]) >= 24

    assert P.check_write_cycle(path, OWNER, checkpoint=checkpoint)["delete"]
    assert milestones == ["saved", "read", "deleted"]
    assert current_rows(path)[1] == []


@pytest.mark.parametrize("stage", ["saved", "read", "deleted"])
def test_cleanup_on_error_after_any_phase(isolated_db, stage):
    def checkpoint(current):
        if current == stage:
            raise RuntimeError("simulated failure")
    with pytest.raises(RuntimeError, match="simulated failure"):
        P.check_write_cycle(isolated_db, OWNER, checkpoint=checkpoint)
    assert current_rows(isolated_db)[1] == []


def test_diagnostic_only_cleans_own_old_entries(isolated_db):
    path = isolated_db
    with sqlite3.connect(path) as db:
        db.execute(P._SCHEMA)
        db.execute(
            "INSERT INTO npcore_storage_diagnostic_probe VALUES(?,?,?,?)",
            ("old-other", OTHER, "OTHER UNTOUCHED", 0),
        )
        db.execute(
            "INSERT INTO npcore_storage_diagnostic_probe VALUES(?,?,?,?)",
            ("old-owner", OWNER, "STALE", 0),
        )
    result = P.check_write_cycle(path, OWNER)
    assert result["delete"]
    _, leftovers = current_rows(path)
    assert leftovers == [("old-other", OTHER, "OTHER UNTOUCHED")]


def test_concurrent_users_get_independent_probes(isolated_db):
    users = [OWNER, OTHER] * 4
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda uid: P.check_write_cycle(isolated_db, uid), users))
    assert len(results) == len(users)
    assert all(result["write"] and result["read"] and result["delete"] for result in results)
    assert current_rows(isolated_db)[1] == []


def test_api_signed_users_receive_result_without_identity_or_payload(isolated_db):
    with TestClient(D.app) as client:
        for uid in (OWNER, OTHER):
            response = client.post(ROUTE, headers=signed(uid), json={
                "user_id": OTHER if uid == OWNER else OWNER,
                "text": "PRIVATE USER INPUT",
            })
            assert response.status_code == 200, response.text
            assert response.json() == {
                "ok": True, "write": True, "read": True, "delete": True,
            }
            assert response.headers["cache-control"] == "no-store"
            assert "PRIVATE" not in response.text
            assert str(uid) not in response.text
    assert current_rows(isolated_db)[1] == []


def test_api_rejects_unsigned_and_tampered_auth_without_touching_db(isolated_db):
    valid = signed(OTHER)["X-Telegram-Init-Data"]
    forged = valid.replace(str(OTHER), str(OWNER))
    with TestClient(D.app) as client:
        for headers in ({}, {"X-Telegram-Init-Data": forged}):
            response = client.post(ROUTE, headers=headers, json={})
            assert response.status_code == 403
    with sqlite3.connect(isolated_db) as db:
        tables = db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='npcore_storage_diagnostic_probe'"
        ).fetchall()
    assert tables == []


def test_revoked_user_cannot_run_probe(isolated_db, monkeypatch):
    monkeypatch.setattr(D, "_gate_uid_ok", lambda uid: uid == OWNER)
    with TestClient(D.app) as client:
        assert client.post(ROUTE, headers=signed(OTHER), json={}).status_code == 403
        assert client.post(ROUTE, headers=signed(OWNER), json={}).status_code == 200


def test_storage_failure_returns_sanitized_error(isolated_db, monkeypatch):
    def fail(*args, **kwargs):
        raise sqlite3.OperationalError("very-private-user-file.db is unavailable")
    monkeypatch.setattr(P, "check_write_cycle", fail)
    with TestClient(D.app) as client:
        result = client.post(ROUTE, headers=signed(OWNER))
    assert result.status_code == 503
    assert result.headers["cache-control"] == "no-store"
    assert result.json()["ok"] is False
    assert "very-private" not in result.text


def test_bad_database_does_not_leak_sqlite_details(tmp_path):
    path = tmp_path / "broken.db"
    path.write_bytes(b"not a database")
    with pytest.raises(sqlite3.DatabaseError):
        P.check_write_cycle(path, OWNER)


def test_invalid_user_id_fails_before_write(tmp_path):
    path = tmp_path / "unused.db"
    with pytest.raises(ValueError):
        P.check_write_cycle(path, 0)
    assert not path.exists()


def test_get_not_available_for_mutating_diagnostic(isolated_db):
    with TestClient(D.app) as client:
        result = client.get(ROUTE, headers=signed(OWNER))
    assert result.status_code == 405

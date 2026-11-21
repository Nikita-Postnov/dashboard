"""No-network safety tests for encrypted and organized Yandex backups."""
import asyncio
from datetime import datetime
import hashlib
import json
import os
import sqlite3
import stat
import subprocess
import sys
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from scripts import npcore_yandex_offsite as B


@pytest.fixture
def data(tmp_path, monkeypatch):
    base = tmp_path / "Data"
    base.mkdir()
    for name, value in (("notes.json", "[]"), ("todos.json", "{}"),
                        ("since_dates.json", "{}"), ("countdowns.json", "{}")):
        (base / name).write_text(value, encoding="utf-8")
    with sqlite3.connect(base / "reminders.db") as db:
        db.execute("create table reminders (id integer primary key, text text)")
        db.execute("insert into reminders (text) values ('test')")
    storage = base / "storage"
    storage.mkdir()
    (storage / "attachment.txt").write_text("file content", encoding="utf-8")
    (base / "backups").mkdir()
    (base / "backups" / "old.db").write_bytes(b"not-backup-material")
    monkeypatch.setattr(B, "DATA", base)
    return base


def test_full_encrypted_snapshot_and_restoration(data, tmp_path):
    staged = tmp_path / "staged"
    staged.mkdir()
    stats = B.snapshot_data(staged)
    assert stats["files"] == 6
    assert stats["databases"] == 1
    assert not (staged / "backups").exists()
    assert (staged / "storage" / "attachment.txt").read_text() == "file content"

    key = os.urandom(32)
    encrypted = tmp_path / "backup.tar.gz.enc"
    info = B.encrypt_snapshot(staged, encrypted, key)
    assert info["sha256"] == B.digest(encrypted)
    assert b"file content" not in encrypted.read_bytes()
    raw = tmp_path / "raw.tar.gz"
    assert B.decrypt_and_verify(encrypted, key, raw) == stats["files"]
    target = tmp_path / "restore"
    target.mkdir()
    B.restore_check(raw, target, stats["files"])
    recovered = target / "telegram_bot" / "Data"
    assert (recovered / "storage" / "attachment.txt").read_text() == "file content"
    with sqlite3.connect(recovered / "reminders.db") as db:
        assert db.execute("select text from reminders").fetchone() == ("test",)


def test_modified_ciphertext_or_wrong_key_fails(data, tmp_path):
    staged = tmp_path / "stage"
    staged.mkdir()
    B.snapshot_data(staged)
    key = os.urandom(32)
    encrypted = tmp_path / "copy.enc"
    B.encrypt_snapshot(staged, encrypted, key)
    with pytest.raises(Exception):
        B.decrypt_and_verify(encrypted, os.urandom(32), tmp_path / "wrong.tar.gz")
    changed = bytearray(encrypted.read_bytes())
    changed[60] ^= 1
    encrypted.write_bytes(changed)
    with pytest.raises(Exception):
        B.decrypt_and_verify(encrypted, key, tmp_path / "tampered.tar.gz")


def test_folders_by_date_not_filenames():
    moscow = ZoneInfo("Europe/Moscow")
    samples = (
        (datetime(2026, 11, 21, 3, tzinfo=moscow), "01_Ежедневные"),
        (datetime(2026, 11, 22, 3, tzinfo=moscow), "02_Еженедельные"),
        (datetime(2026, 12, 1, 3, tzinfo=moscow), "03_Ежемесячные"),
    )
    for when, expected in samples:
        rel, category = B.position(when)
        assert category == expected
        assert rel.startswith("NPCore/" + expected + "/" + when.strftime("%Y/%m/"))
        assert ".." not in rel


def test_private_key_is_not_overwritten(tmp_path, monkeypatch):
    key = tmp_path / "config" / "key"
    monkeypatch.setattr(B, "KEY", key)
    B.init_key()
    assert len(B.key_read()) == 32
    assert stat.S_IMODE(key.stat().st_mode) == 0o600
    first = B.key_read()
    with pytest.raises(FileExistsError):
        B.init_key()
    assert B.key_read() == first


def test_backup_does_not_modify_live_data(data, tmp_path, monkeypatch):
    key = tmp_path / "secret-key"
    key.write_bytes(os.urandom(32))
    key.chmod(0o600)
    monkeypatch.setattr(B, "KEY", key)
    monkeypatch.setattr(B, "STATUS", tmp_path / "backup-status.json")
    monkeypatch.setattr(B.Y, "load_config", lambda: "synthetic")
    seen = []

    async def fake_upload(rel, archive_path, manifest_path):
        seen.append(rel)
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        assert manifest["snapshot"]["files"] == 6
        assert B.digest(archive_path) == manifest["sha256"]
        assert manifest["key_fingerprint"] == hashlib.sha256(key.read_bytes()).hexdigest()[:16]

    monkeypatch.setattr(B, "upload_bundle", fake_upload)
    original = {p.relative_to(data): p.read_bytes() for p in data.rglob("*") if p.is_file()}
    asyncio.run(B.backup())
    after = {p.relative_to(data): p.read_bytes() for p in data.rglob("*") if p.is_file()}
    assert original == after
    assert len(seen) == 1
    status = json.loads((tmp_path / "backup-status.json").read_text(encoding="utf-8"))
    assert status["ok"] is True and status["path"] == seen[0]


def test_cli_direct_launch_from_other_working_directory(tmp_path):
    result = subprocess.run(
        [sys.executable, str(Path(B.__file__).resolve()), '--help'],
        cwd=tmp_path, capture_output=True, text=True, timeout=15,
    )
    assert result.returncode == 0, result.stderr
    assert '--init-folders' in result.stdout

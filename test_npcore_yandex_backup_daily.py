"""No-network safety and retry tests for the NPCore daily cloud backup."""
import asyncio
from datetime import datetime
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys

import pytest

from scripts import npcore_yandex_backup_daily as D


@pytest.fixture
def configured(tmp_path, monkeypatch):
    key = tmp_path / "config" / "backup.key"
    key.parent.mkdir()
    key.write_bytes(os.urandom(32))
    key.chmod(0o600)
    ready = tmp_path / "config" / "export-confirmed"
    ready.write_text(hashlib.sha256(key.read_bytes()).hexdigest()[:16] + "\n")
    ready.chmod(0o600)
    monkeypatch.setattr(D.B, "KEY", key)
    monkeypatch.setattr(D, "READY", ready)
    monkeypatch.setattr(D, "LOCK", tmp_path / "backup.lock")
    monkeypatch.setattr(D, "STATE", tmp_path / "daily.json")
    monkeypatch.setattr(D.B, "STATUS", tmp_path / "upload.json")
    moment = datetime.fromisoformat("2026-11-21T11:50:00+03:00")
    monkeypatch.setattr(D, "now", lambda: moment)
    alerts = []
    async def fake_alert():
        alerts.append("alert")
    monkeypatch.setattr(D, "notify_failure", fake_alert)
    return tmp_path, alerts


def upload_status(path, day="2026-11-21"):
    return {
        "ok": True, "ts": day + "T11:40:00+03:00",
        "path": "NPCore/01_Ежедневные/2026/11/example-abc",
        "sha256": "c" * 64, "files": 195, "encrypted_bytes": 200,
    }


def test_key_export_confirmation_requires_exact_key_and_private_file(configured):
    base, _ = configured
    assert D.is_armed()
    D.READY.write_text("incorrect")
    assert not D.is_armed()
    D.READY.write_text(D.key_fingerprint())
    D.READY.chmod(0o644)
    assert not D.is_armed()


def test_key_export_must_be_explicit(configured, monkeypatch):
    D.READY.unlink()
    with pytest.raises(RuntimeError, match="export"):
        asyncio.run(D.run())


def test_new_backup_verified_once_and_skipped_on_same_day(configured, monkeypatch):
    base, alerts = configured
    events = []
    async def fake_backup():
        events.append("upload")
        D.B.STATUS.write_text(json.dumps(upload_status(base)), encoding="utf-8")
    async def fake_verify(remote):
        events.append("verify")
        assert remote == upload_status(base)["path"]

    monkeypatch.setattr(D.B, "backup", fake_backup)
    monkeypatch.setattr(D.B, "verify_remote", fake_verify)
    asyncio.run(D.run())
    asyncio.run(D.run())
    assert events == ["upload", "verify"]
    daily = json.loads(D.STATE.read_text(encoding="utf-8"))
    assert daily["ok"] is True
    assert daily["last_success"]["date_msk"] == "2026-11-21"
    assert daily["last_success"]["files"] == 195
    assert stat.S_IMODE(D.STATE.stat().st_mode) == 0o600
    assert alerts == []


def test_uploaded_snapshot_is_reverified_after_failure_without_duplicate(configured, monkeypatch):
    base, alerts = configured
    D.B.STATUS.write_text(json.dumps(upload_status(base)), encoding="utf-8")
    events = []
    async def no_backup():
        raise AssertionError("Do not create another archive when today's upload exists")
    async def failed_verify(rel):
        events.append("failed")
        raise RuntimeError("synthetic cloud error")
    monkeypatch.setattr(D.B, "backup", no_backup)
    monkeypatch.setattr(D.B, "verify_remote", failed_verify)

    with pytest.raises(RuntimeError, match="synthetic cloud error"):
        asyncio.run(D.run())
    state = json.loads(D.STATE.read_text(encoding="utf-8"))
    assert state["ok"] is False
    assert len(alerts) == 1
    async def ok_verify(rel):
        events.append("passed")
    monkeypatch.setattr(D.B, "verify_remote", ok_verify)
    asyncio.run(D.run())
    assert events == ["failed", "passed"]
    assert json.loads(D.STATE.read_text(encoding="utf-8"))["ok"] is True


def test_failed_attempt_preserves_previous_success(configured, monkeypatch):
    previous = {
        "ok": True,
        "last_success": {
            "date_msk": "2026-11-20",
            "path": "NPCore/01_Ежедневные/2026/11/old",
        },
    }
    D.STATE.write_text(json.dumps(previous), encoding="utf-8")
    async def failed_backup():
        raise RuntimeError("temporary failure")
    monkeypatch.setattr(D.B, "backup", failed_backup)
    with pytest.raises(RuntimeError, match="temporary failure"):
        asyncio.run(D.run())
    state = json.loads(D.STATE.read_text(encoding="utf-8"))
    assert state["ok"] is False
    assert state["last_success"] == previous["last_success"]


def test_direct_cli_help_from_other_directory(tmp_path):
    result = subprocess.run(
        [sys.executable, str(Path(D.__file__).resolve()), "--help"],
        cwd=tmp_path, capture_output=True, text=True, timeout=15,
    )
    assert result.returncode == 0, result.stderr
    assert "--arm" in result.stdout
    assert "--run" in result.stdout


def test_systemd_retry_schedule_and_no_automatic_deletion():
    timer = Path(__file__).with_name("deploy") / "npcore-yandex-backup.timer"
    service = Path(__file__).with_name("deploy") / "npcore-yandex-backup.service"
    assert "Persistent=true" in timer.read_text(encoding="utf-8")
    assert "Europe/Moscow" in timer.read_text(encoding="utf-8")
    assert "03,09,15,21:30:00" in timer.read_text(encoding="utf-8")
    assert "--run" in service.read_text(encoding="utf-8")


def test_coverage_reconciles_excluded_backups_and_transient_files(configured, monkeypatch, capsys):
    base, _ = configured
    data = base / "Data"
    data.mkdir()
    (data / "notes.json").write_text("[]", encoding="utf-8")
    (data / "reminders.db").write_bytes(b"fixture")
    (data / "reminders.db-wal").write_bytes(b"journal")
    (data / "backups" / "year").mkdir(parents=True)
    (data / "backups" / "year" / "old.json").write_text("[]")
    (data / "__pycache__").mkdir()
    (data / "__pycache__" / "compiled.pyc").write_bytes(b"cache")
    monkeypatch.setattr(D.B, "DATA", data)
    D.coverage()
    output = capsys.readouterr().out
    assert "DATA_FILES= 5" in output
    assert "BACKUP_ELIGIBLE_FILES= 2" in output
    assert "EXCLUDED_PRIOR_BACKUPS= 1" in output
    assert "EXCLUDED_TRANSIENT_FILES= 1" in output
    assert "EXCLUDED_IGNORED_DIRS= 1" in output
    assert "COVERAGE_AUDIT=COMPLETED" in output


class _TerminalInput:
    """Interactive TTY that can deliver undecodable bytes to stdin."""
    def __init__(self, data):
        self.buffer = io.BytesIO(data)

    def isatty(self):
        return True


def test_arm_accepts_ascii_even_with_unusual_terminal_locale(configured, monkeypatch):
    D.READY.unlink()
    monkeypatch.setattr(sys, "stdin", _TerminalInput(b"YES\n"))
    D.arm()
    assert D.is_armed()


def test_arm_rejects_undecodable_tty_bytes_without_crashing(configured, monkeypatch):
    D.READY.unlink()
    monkeypatch.setattr(sys, "stdin", _TerminalInput(b"\xd0\x81\xff\n"))
    with pytest.raises(RuntimeError, match="not confirmed"):
        D.arm()
    assert not D.READY.exists()


def test_arm_cannot_be_confirmed_by_noninteractive_stdin(configured, monkeypatch):
    D.READY.unlink()

    class _NonInteractive(_TerminalInput):
        def isatty(self):
            return False

    monkeypatch.setattr(sys, "stdin", _NonInteractive(b"YES\n"))
    with pytest.raises(RuntimeError, match="interactive terminal"):
        D.arm()
    assert not D.READY.exists()

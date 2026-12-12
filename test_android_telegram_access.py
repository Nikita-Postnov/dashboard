import asyncio
import os
from types import SimpleNamespace
import pytest
from fastapi import HTTPException

import android_telegram_access as A


@pytest.mark.parametrize("value", [1, True, "", "0", "-0", "01", "+1", "1.5", "1e3",
                                   " 1", "١", str(2**63), str(-(2**63)-1), None])
def test_bad_peer(value):
    with pytest.raises(ValueError):
        A.peer_id(value)


@pytest.mark.parametrize("value", ["1", "-1001234567890", "9007199254740993",
                                   str(2**63-1), str(-(2**63))])
def test_valid_peer(value):
    assert A.peer_id(value) == value


@pytest.mark.parametrize("uid,status", [(42, None), (43, 403), (None, 403), (True, 403)])
def test_owner_gate(monkeypatch, uid, status):
    async def verified(request, ns):
        return uid
    monkeypatch.setattr(A.android, "full_web_uid", verified)
    ns = {"_ADMIN_USER_ID": 42, "_gate_uid_ok": lambda x: x in (42,43)}
    if status:
        with pytest.raises(HTTPException) as exc:
            asyncio.run(A.require_owner(SimpleNamespace(), ns))
        assert exc.value.status_code == status
    else:
        assert asyncio.run(A.require_owner(SimpleNamespace(), ns)) == 42


def test_revoked_session_propagates(monkeypatch):
    async def revoked(request, ns):
        raise HTTPException(401, "revoked")
    monkeypatch.setattr(A.android, "full_web_uid", revoked)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(A.require_owner(SimpleNamespace(), {}))
    assert exc.value.status_code == 401


@pytest.mark.parametrize("actual", [43, None, True, "42"])
def test_account_mismatch(tmp_path, actual):
    with pytest.raises(HTTPException):
        A.Selection(42, actual, tmp_path / "private")
    assert not (tmp_path / "private").exists()


def test_selection_lifecycle(tmp_path):
    directory = tmp_path / "private"
    a = A.Selection(42, 42, directory)
    b = A.Selection(43, 43, directory)
    assert a.list() == []
    with pytest.raises(HTTPException):
        a.add("12", {"11"})
    with pytest.raises(HTTPException):
        a.require_selected("12")
    a.add("11", {"11"})
    a.add("11", {"11"})
    assert a.list() == [{"peer_id": "11", "notifications": True}]
    assert b.list() == []
    with pytest.raises(HTTPException):
        b.require_selected("11")
    with pytest.raises(HTTPException):
        b.notifications("11", False)
    b.remove("11")
    assert a.require_selected("11") == "11"
    a.notifications("11", False)
    a.add("11", {"11"})
    assert A.Selection(42, 42, directory).list() == [{"peer_id": "11", "notifications": False}]
    with pytest.raises(ValueError):
        a.notifications("11", 1)
    a.remove("11")
    assert a.list() == []
    with pytest.raises(HTTPException):
        a.require_selected("11")
    assert directory.stat().st_mode & 0o077 == 0
    assert a.path.stat().st_mode & 0o077 == 0


def test_insecure_storage(tmp_path):
    directory = tmp_path / "public"
    directory.mkdir(mode=0o755)
    directory.chmod(0o755)
    with pytest.raises(OSError):
        A.Selection(42, 42, directory).list()
    directory.chmod(0o700)
    outside = tmp_path / "outside"
    outside.write_text("unchanged")
    (directory / "selected.sqlite3").symlink_to(outside)
    with pytest.raises(OSError):
        A.Selection(42, 42, directory).list()
    assert outside.read_text() == "unchanged"


def test_draft_persistence_and_scope(tmp_path):
    directory = tmp_path / "private"
    a = A.Selection(42, 42, directory)
    b = A.Selection(43, 43, directory)
    a.add("11", {"11"})
    a.save_draft("11", "unsent")
    assert A.Selection(42, 42, directory).drafts() == {"11": "unsent"}
    assert b.drafts() == {}
    with pytest.raises(HTTPException):
        b.save_draft("11", "denied")
    with pytest.raises(ValueError):
        a.save_draft("11", "x" * 4097)
    a.remove("11")
    a.add("11", {"11"})
    assert a.drafts() == {}

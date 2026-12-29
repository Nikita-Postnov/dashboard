"""Authenticated long wait observes both API and cross-process SQLite writes."""
from concurrent.futures import ThreadPoolExecutor
import sqlite3
import time

import pytest
import dashboard as D
from test_shared_api import cl, _setup, O, M, X


def changes(lid, rev):
    return f"/api/shared/{lid}/changes?rev={rev}"


def revision(cl, lid):
    return cl(O, "GET", f"/api/shared/{lid}")[1]["rev"]


def wait_admission(uid):
    until = time.monotonic() + 2
    while time.monotonic() < until:
        with D._shared_wait_lock:
            if D._shared_waiters.get(uid):
                return
        time.sleep(.005)
    pytest.fail("wait never admitted")


def test_live_revision_auth_and_idle_heartbeat(cl, monkeypatch):
    lid = _setup(cl)
    rev = revision(cl, lid)
    monkeypatch.setattr(D, "_SHARED_WAIT_SECONDS", .15)
    monkeypatch.setattr(D, "_SHARED_WAIT_TICK", .03)
    assert cl(None, "GET", changes(lid, rev))[0] == 403
    assert cl(X, "GET", changes(lid, rev))[0] == 403
    assert cl(O, "POST", f"/api/shared/{lid}/invite", {"uid": X})[1]["ok"]
    assert cl(X, "GET", changes(lid, rev))[0] == 403
    rev = revision(cl, lid)
    start = time.monotonic()
    assert cl(M, "GET", changes(lid, rev)) == (200, {"ok": True, "rev": rev})
    assert time.monotonic() - start >= .12
    assert cl(M, "GET", changes(lid, rev - 1)) == (200, {"ok": True, "rev": rev})
    assert cl(M, "GET", changes(lid, -1))[0] == 422
    assert not D._shared_waiters


def test_live_update_from_other_member_and_independent_writer(cl, monkeypatch):
    lid = _setup(cl)
    monkeypatch.setattr(D, "_SHARED_WAIT_SECONDS", 3)
    # Exercise the actual production interval, not an accelerated test poll.
    with ThreadPoolExecutor(max_workers=1) as pool:
        rev = revision(cl, lid)
        future = pool.submit(cl, M, "GET", changes(lid, rev))
        wait_admission(M)
        item = cl(O, "POST", f"/api/shared/{lid}/items", {"text": "Хлеб"})[1]["ids"][0]
        assert future.result(timeout=3) == (200, {"ok": True, "rev": rev + 1})
        assert cl(M, "GET", f"/api/shared/{lid}")[1]["items"][0]["text"] == "Хлеб"
        rev = revision(cl, lid)
        future = pool.submit(cl, M, "GET", changes(lid, rev))
        wait_admission(M)
        # Separate SQLite connection (as used in the bot process), not a
        # Dashboard route or in-process notification.
        with sqlite3.connect(D.DB_PATH) as c:
            c.execute("UPDATE shared_items SET quantity=? WHERE id=?", ("2", item))
            c.execute("UPDATE shared_lists SET rev=rev+1 WHERE id=?", (lid,))
        assert future.result(timeout=3) == (200, {"ok": True, "rev": rev + 1})
        assert cl(M, "GET", f"/api/shared/{lid}")[1]["items"][0]["quantity"] == "2"
    assert not D._shared_waiters


def test_live_membership_revoked_while_waiting(cl, monkeypatch):
    lid = _setup(cl)
    monkeypatch.setattr(D, "_SHARED_WAIT_SECONDS", 3)
    monkeypatch.setattr(D, "_SHARED_WAIT_TICK", .05)
    rev = revision(cl, lid)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(cl, M, "GET", changes(lid, rev))
        wait_admission(M)
        assert cl(O, "DELETE", f"/api/shared/{lid}/members/{M}")[1]["ok"]
        assert future.result(timeout=3) == (403, {"ok": False})
    assert not D._shared_waiters


def test_live_connection_budget_has_fallback(cl, monkeypatch):
    lid = _setup(cl)
    rev = revision(cl, lid)
    monkeypatch.setattr(D, "_shared_waiters", {O: 3})
    assert cl(O, "GET", changes(lid, rev))[0] == 429
    assert cl(O, "GET", f"/api/shared/{lid}")[0] == 200
    assert D._shared_waiters == {O: 3}

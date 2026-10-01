"""Подписки в Mini App (/api/subs): CRUD, действия, валидация, изоляция по uid."""
import sys, os, tempfile, asyncio
from types import SimpleNamespace

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi import HTTPException

A, B = 111, 222


def _req(uid):
    return SimpleNamespace(state=SimpleNamespace(uid=uid))


def run(coro):
    return asyncio.run(coro)


@pytest.fixture(autouse=True)
def env():
    fd, path = tempfile.mkstemp(suffix=".db"); os.close(fd)
    saved = (D.DB_PATH, D._subs_mod)
    D.DB_PATH, D._subs_mod = path, None
    yield path
    D.DB_PATH, D._subs_mod = saved
    os.unlink(path)


def _create(uid=A, **kw):
    body = {"name": "Яндекс Плюс", "amount": 399, "currency": "RUB",
            "period": "month", "anchor_day": 15, "remind_before": 2}
    body.update(kw)
    return run(D.api_subs_create(body, _req(uid)))


def test_routes_bound():
    r = {}
    for rt in D.app.routes:
        for m in getattr(rt, "methods", None) or ():
            r[(m, rt.path)] = rt.endpoint.__name__
    assert r[("GET", "/api/subs")] == "api_subs_list"
    assert r[("POST", "/api/subs")] == "api_subs_create"
    assert r[("POST", "/api/subs/parse")] == "api_subs_parse"
    assert r[("PATCH", "/api/subs/{sub_id}")] == "api_subs_edit"
    assert r[("POST", "/api/subs/{sub_id}/action")] == "api_subs_action"
    assert r[("DELETE", "/api/subs/{sub_id}")] == "api_subs_delete"


def test_no_uid_is_403():
    with pytest.raises(HTTPException) as e:
        run(D.api_subs_list(SimpleNamespace(state=SimpleNamespace())))
    assert e.value.status_code == 403


def test_create_and_list_with_totals():
    assert _create()["ok"]
    assert _create(name="iCloud", amount=1200, period="year", anchor_day=12, anchor_month=3)["ok"]
    d = run(D.api_subs_list(_req(A)))
    assert d["ok"] and d["active"] == 2
    assert "totals" not in d and "totals_label" not in d     # никакого «в месяц»
    assert d["next"]["name"] in ("Яндекс Плюс", "iCloud")
    assert d["next"]["amount_label"] in ("399 ₽", "1 200 ₽")
    assert d["upcoming_days"] == 30 and d["upcoming_label"]
    assert "monthly" not in d["items"][0]
    it = d["items"][0]
    assert {"next_label", "amount_label", "period_label", "days_left"} <= set(it)
    assert "uid" not in it


def test_isolation():
    sid = _create()["id"]
    assert run(D.api_subs_list(_req(B)))["items"] == []
    assert run(D.api_subs_delete(sid, _req(B)))["ok"] is False
    assert run(D.api_subs_action(sid, {"action": "pause"}, _req(B)))["ok"] is False
    assert run(D.api_subs_edit(sid, {"amount": 1}, _req(B)))["ok"] is False
    it = run(D.api_subs_list(_req(A)))["items"][0]
    assert it["status"] == "active" and it["amount"] == 399


@pytest.mark.parametrize("bad", [
    {"name": ""}, {"name": "x" * 81}, {"amount": 0}, {"amount": "abc"},
    {"currency": "BTC"}, {"period": "fortnight"}, {"period": "days:0"},
    {"anchor_day": 32}, {"remind_before": 31},
    {"period": "year", "anchor_month": 13},
])
def test_validation(bad):
    r = _create(**bad)
    assert r["ok"] is False and r["error"]


def test_days_period_ok():
    assert _create(period="days:14", anchor_day=None)["ok"]


def test_actions_cycle():
    sid = _create()["id"]
    assert run(D.api_subs_action(sid, {"action": "pause"}, _req(A)))["ok"]
    assert run(D.api_subs_list(_req(A)))["items"][0]["status"] == "paused"
    d = run(D.api_subs_list(_req(A)))
    assert d["next"] is None and d["upcoming"] == {} and d["upcoming_label"] == "0 ₽"
    assert run(D.api_subs_action(sid, {"action": "resume"}, _req(A)))["ok"]
    before = run(D.api_subs_list(_req(A)))["items"][0]["next_charge"]
    r = run(D.api_subs_action(sid, {"action": "paid"}, _req(A)))
    assert r["ok"] and r["next_label"]
    after = run(D.api_subs_list(_req(A)))["items"][0]["next_charge"]
    assert after > before
    assert run(D.api_subs_action(sid, {"action": "cancel"}, _req(A)))["ok"]
    assert run(D.api_subs_list(_req(A)))["items"] == []
    assert run(D.api_subs_action(sid, {"action": "nope"}, _req(A)))["ok"] is False


def test_edit_and_delete():
    sid = _create()["id"]
    assert run(D.api_subs_edit(sid, {"name": "Плюс", "amount": "449,5", "remind_before": 5}, _req(A)))["ok"]
    it = run(D.api_subs_list(_req(A)))["items"][0]
    assert (it["name"], it["amount"], it["remind_before"]) == ("Плюс", 449.5, 5)
    assert run(D.api_subs_edit(sid, {"amount": -1}, _req(A)))["ok"] is False
    assert run(D.api_subs_delete(sid, _req(A)))["ok"]
    assert run(D.api_subs_list(_req(A)))["items"] == []


def test_parse_preview():
    r = run(D.api_subs_parse({"text": "icloud 149 в год 12.03"}, _req(A)))
    assert r["ok"] and r["item"]["period"] == "year" and r["item"]["anchor_month"] == 3
    assert r["next_label"].startswith("12 мар")
    assert run(D.api_subs_parse({"text": "просто текст"}, _req(A)))["ok"] is False


# ── «оплачено до» ─────────────────────────────────────────────────────

def _today():
    return D._subs().today_for(A)


def test_create_with_paid_until():
    t = _today()
    nc = t.replace(year=t.year + 2).isoformat()
    sid = _create(name="iCloud", amount=1490, period="year", anchor_day=None, next_charge=nc)["id"]
    it = run(D.api_subs_list(_req(A)))["items"][0]
    assert it["id"] == sid and it["next_charge"] == nc
    assert str(t.year + 2) in it["next_label"]          # год виден, раз не текущий


def test_paid_until_bad_dates_rejected():
    t = _today()
    from datetime import timedelta
    assert _create(next_charge=(t - timedelta(days=1)).isoformat())["ok"] is False
    assert _create(next_charge=t.replace(year=t.year + 16).isoformat())["ok"] is False
    assert _create(next_charge="31-12-2028")["ok"] is False


def test_edit_paid_until():
    t = _today()
    sid = _create()["id"]
    nc = t.replace(year=t.year + 1).isoformat()
    assert run(D.api_subs_edit(sid, {"next_charge": nc}, _req(A)))["ok"]
    assert run(D.api_subs_list(_req(A)))["items"][0]["next_charge"] == nc
    from datetime import timedelta
    r = run(D.api_subs_edit(sid, {"next_charge": (t - timedelta(days=3)).isoformat()}, _req(A)))
    assert r["ok"] is False


def test_parse_paid_until_text():
    t = _today()
    r = run(D.api_subs_parse({"text": f"icloud 1490 в год оплачено до 12.03.{t.year + 2}"}, _req(A)))
    assert r["ok"] and r["item"]["next_charge"] == f"{t.year + 2}-03-12"
    assert r["next_label"] == f"12 мар {t.year + 2}"

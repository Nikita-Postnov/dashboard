"""💱 Конвертер валют: /api/fx (ЦБ РФ → зеркало → exchangerate-api) и память блоков «Сегодня»."""
import json
import os
import sys
from types import SimpleNamespace as NS

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

O, X = D._ADMIN_USER_ID, 333

CBR_XML = """<?xml version="1.0" encoding="windows-1251"?>
<ValCurs Date="05.10.2026" name="Foreign Currency Market">
<Valute ID="R01235"><NumCode>840</NumCode><CharCode>USD</CharCode><Nominal>1</Nominal><Name>Доллар США</Name><Value>81,2345</Value></Valute>
<Valute ID="R01239"><NumCode>978</NumCode><CharCode>EUR</CharCode><Nominal>1</Nominal><Name>Евро</Name><Value>95,5</Value></Valute>
<Valute ID="R01335"><NumCode>398</NumCode><CharCode>KZT</CharCode><Nominal>100</Nominal><Name>Казахстанских тенге</Name><Value>16,8</Value></Valute>
<Valute ID="R01XXX"><NumCode>999</NumCode><CharCode>XDR</CharCode><Nominal>1</Nominal><Name>СДР</Name><Value>110,0</Value></Valute>
</ValCurs>""".encode("cp1251")


class Resp:
    def __init__(self, content=b"", js=None):
        self.content, self._js = content, js

    def json(self):
        return self._js


@pytest.fixture
def cl(monkeypatch, tmp_path):
    D._FX_CACHE.update(ts=0, data=None)
    monkeypatch.setattr(D, "_UI_PREFS_PATH", str(tmp_path / "ui_prefs.json"))
    monkeypatch.setattr(D, "_verify_init_data", lambda s: int(s[4:]) if s.startswith("uid:") else None)
    monkeypatch.setattr(D, "_gate_uid_ok", lambda u: u in (O, X))
    c = TestClient(D.app)

    def call(uid, method, path, body=None):
        r = c.request(method, path, json=body, headers={"X-Telegram-Init-Data": f"uid:{uid}"})
        return r.status_code, r.json()
    return call


def test_cbr_xml_primary(cl, monkeypatch):
    calls = []

    def get(url, proxy=False, timeout=8):
        calls.append(url)
        if "XML_daily" in url:
            return Resp(CBR_XML)
        raise AssertionError("резервные не нужны")
    monkeypatch.setattr(D, "_fx_get", get)
    st, d = cl(X, "GET", "/api/fx")                                 # гостю тоже можно
    assert st == 200 and d["ok"] and d["source"] == "ЦБ РФ" and d["date"] == "05.10.2026"
    assert d["rates"]["RUB"] == 1 and d["rates"]["USD"] == pytest.approx(81.2345)
    assert d["rates"]["KZT"] == pytest.approx(0.168)                # номинал 100 учтён
    assert "XDR" not in d["rates"]                                  # не из нашего списка
    assert list(d["rates"])[:3] == ["RUB", "USD", "EUR"] and d["names"]["USD"] == "Доллар США"
    cl(O, "GET", "/api/fx")
    assert len(calls) == 1                                          # кэш


def test_fallbacks_and_stale(cl, monkeypatch):
    def mirror(url, proxy=False, timeout=8):
        if "cbr-xml-daily" in url:
            return Resp(js={"Date": "2026-10-04T11:30:00+03:00",
                            "Valute": {"USD": {"Nominal": 1, "Value": 80.0, "Name": "Доллар США"}}})
        raise OSError("нет сети")
    monkeypatch.setattr(D, "_fx_get", mirror)
    d = D._fx_fetch(force=True)
    assert d["ok"] and d["date"] == "04.10.2026" and d["rates"]["USD"] == 80.0

    def erapi(url, proxy=False, timeout=8):
        if "exchangerate" in url and proxy:
            return Resp(js={"date": "2026-10-05", "rates": {"RUB": 1, "USD": 0.0125, "CNY": 0.0875}})
        raise OSError("нет сети")
    monkeypatch.setattr(D, "_fx_get", erapi)
    d = D._fx_fetch(force=True)
    assert d["source"] == "exchangerate-api" and d["rates"]["USD"] == pytest.approx(80.0) \
        and d["rates"]["CNY"] == pytest.approx(11.428571, rel=1e-5) and d["names"]["CNY"] == "Китайский юань"

    monkeypatch.setattr(D, "_fx_get", lambda *a, **k: (_ for _ in ()).throw(OSError("всё лежит")))
    d = D._fx_fetch(force=True)
    assert d["ok"] and d.get("stale") and d["rates"]["USD"] == pytest.approx(80.0)   # последний удачный
    D._FX_CACHE.update(ts=0, data=None)
    d = D._fx_fetch(force=True)
    assert d == {"ok": False, "error": "Курсы сейчас недоступны"}


def test_details_and_fx_prefs_per_user(cl):
    st, d = cl(O, "POST", "/api/ui_prefs/details", {"id": "fx-box", "open": True})
    assert d["ok"]
    cl(O, "POST", "/api/ui_prefs/details", {"id": "quiet-box", "open": False})
    st, d = cl(O, "POST", "/api/ui_prefs/fx", {"from": "usd", "to": "RUB", "amount": "250"})
    assert d["ok"]
    st, d = cl(O, "GET", "/api/ui_prefs")
    assert d["details"] == {"fx-box": True, "quiet-box": False}
    assert d["fx"] == {"from": "USD", "to": "RUB", "amount": "250"}
    st, d = cl(X, "GET", "/api/ui_prefs")
    assert d["details"] == {} and d["fx"] == {}                    # у гостя своё
    cl(O, "POST", "/api/ui_prefs/details", {"id": "fx-box", "open": False})
    assert cl(O, "GET", "/api/ui_prefs")[1]["details"]["fx-box"] is False
    # мусор не принимаем
    for b in ({"id": "../x", "open": True}, {"id": "fx-box", "open": "1"}, {"id": 5, "open": True}):
        assert not cl(O, "POST", "/api/ui_prefs/details", b)[1]["ok"]
    assert not cl(O, "POST", "/api/ui_prefs/fx", {"from": "XXX", "to": "RUB"})[1]["ok"]
    # порядок вкладок не потерялся рядом с новыми ключами
    cl(O, "POST", "/api/ui_prefs/tab_order", {"order": ["notes", "today"]})
    d = cl(O, "GET", "/api/ui_prefs")[1]
    assert d["tab_order"] == ["notes", "today"] and d["details"]["quiet-box"] is False


def test_vault_fav_only_pref(cl):
    """VAULTFAV v1: фильтр «только избранные» хранится на сервере, у каждого свой."""
    assert cl(O, "GET", "/api/ui_prefs")[1]["vault"] == {}
    assert cl(O, "POST", "/api/ui_prefs/vault", {"fav_only": True})[1]["ok"]
    assert cl(O, "GET", "/api/ui_prefs")[1]["vault"] == {"fav_only": True}
    assert cl(X, "GET", "/api/ui_prefs")[1]["vault"] == {}               # у гостя своё
    for b in ({"fav_only": "1"}, {"fav_only": 1}, {}):
        assert not cl(O, "POST", "/api/ui_prefs/vault", b)[1]["ok"]
    assert cl(O, "GET", "/api/ui_prefs")[1]["vault"] == {"fav_only": True}  # мусор не затёр
    cl(O, "POST", "/api/ui_prefs/fx", {"from": "USD", "to": "RUB", "amount": "1"})
    assert cl(O, "POST", "/api/ui_prefs/vault", {"fav_only": False})[1]["ok"]
    d = cl(O, "GET", "/api/ui_prefs")[1]
    assert d["vault"] == {"fav_only": False} and d["fx"]["from"] == "USD"   # соседние ключи целы

"""Regression: NPCore monitors Browsec after retiring AdGuard VPN."""
import inspect

import dashboard as D
import system_center as SC


def _overview(services):
    return SC.overview(
        services,
        {"tg": {"ok": True}},
        {"state": "ok", "message": "backup ok"},
        {"state": "ok", "current": "abcdef123456"},
    )


def test_system_center_uses_browsec_not_adguard():
    report = _overview([
        {"name": "dashboard", "active": True},
        {"name": "united_bot", "active": True},
        {"name": "cron", "active": True},
        {"name": "adguardvpn", "active": False},
        {"name": "npcore-browsec-proxy", "active": True},
    ])
    vpn = next(item for item in report["items"] if item["key"] == "vpn")
    assert vpn["label"] == "Browsec VPN"
    assert vpn["state"] == "ok"


def test_system_center_warns_when_browsec_is_down():
    report = _overview([
        {"name": "dashboard", "active": True},
        {"name": "united_bot", "active": True},
        {"name": "cron", "active": True},
        {"name": "adguardvpn", "active": True},
        {"name": "npcore-browsec-proxy", "active": False},
    ])
    vpn = next(item for item in report["items"] if item["key"] == "vpn")
    assert vpn["state"] == "warning"


def test_service_inventory_and_watchdog_ignore_retired_vpn():
    assert "npcore-browsec-proxy" in D.SERVICES
    assert "adguardvpn" not in D.SERVICES
    check_source = inspect.getsource(D._watch_collect)
    assert '"npcore-browsec-proxy"' in check_source
    assert '"adguardvpn"' not in check_source
    events_source = inspect.getsource(SC.service_events)
    assert '"npcore-browsec-proxy"' in events_source
    assert '"adguardvpn"' not in events_source

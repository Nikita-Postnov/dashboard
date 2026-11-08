"""Проверка живого API ресурсов системы без кеша."""
import asyncio
import json

import dashboard as D


def test_system_resources_read_on_every_request_and_disable_cache(monkeypatch):
    calls = []

    async def fake_system():
        used, total, pct = ("14G", "20G", 70) if not calls else ("14G", "30G", 47)
        calls.append(total)
        return {
            "cpu": "1.0",
            "cpu_pct": 1.0,
            "mem": "1500/2907",
            "mem_pct": 52,
            "disk": f"{used}/{total} ({pct}%)",
            "disk_pct": pct,
            "load": "0.01 0.02 0.03",
            "uptime": "up 1 day",
            "uptime_short": "1д",
        }

    monkeypatch.setattr(D, "get_system", fake_system)
    first = asyncio.run(D.api_system_resources())
    second = asyncio.run(D.api_system_resources())

    assert calls == ["20G", "30G"]
    assert first.status_code == 200
    assert first.headers["cache-control"].startswith("no-store")
    assert second.headers["cache-control"].startswith("no-store")
    a, b = json.loads(first.body), json.loads(second.body)
    assert a["system"]["disk"] == "14G/20G (70%)"
    assert b["system"]["disk"] == "14G/30G (47%)"
    assert b["system"]["disk_pct"] == 47
    assert b["ts"]


def test_resources_endpoint_is_inside_existing_owner_auth_scope():
    assert "/api/system".startswith(D._OWNER_ONLY_PREFIXES)

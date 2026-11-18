"""«Последняя проверка» в Системе — итог, а не служебная строка разбора («tool read_log(...)»)."""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D

NOW = time.mktime(time.strptime("2026-10-04 20:01:00", "%Y-%m-%d %H:%M:%S"))


def _log(tmp_path, *lines):
    f = tmp_path / "ai_ops.log"
    f.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return f


def test_mid_run_shows_incident_and_busy(tmp_path):
    f = _log(tmp_path, "2026-10-04 19:50:00 ok", "2026-10-04 20:00:00 incident: vpn_down",
             '2026-10-04 20:00:05 tool read_log({"lines": 50, "source": "vpn"}) -> og.service - AdGuard VPN')
    last, busy = D._aiops_last(f, NOW)
    assert last.endswith("incident: vpn_down") and busy


def test_finished_run_not_busy(tmp_path):
    f = _log(tmp_path, "2026-10-04 20:00:00 incident: vpn_down", "2026-10-04 20:00:05 tool read_log({}) -> x",
             "2026-10-04 20:00:40 done: actions=1, left=0")
    assert D._aiops_last(f, NOW) == ("2026-10-04 20:00:40 done: actions=1, left=0", False)


def test_old_tool_lines_not_busy_and_noise_skipped(tmp_path):
    f = _log(tmp_path, "2026-10-04 18:00:00 ok", "2026-10-04 18:10:00 tool read_log({}) -> x",
             "2026-10-04 18:10:01 tg_send fail: 502", "мусор без даты")
    assert D._aiops_last(f, NOW) == ("2026-10-04 18:00:00 ok", False)


def test_no_file(tmp_path):
    assert D._aiops_last(tmp_path / "nope.log", NOW) == ("", False)

def test_aiops_status_separates_infrastructure_ai_and_external_warning(monkeypatch, tmp_path):
    import asyncio
    import json
    async def active(_cmd):
        return "active"
    monkeypatch.setattr(D, "_run", active)
    monkeypatch.setattr(D, "_AIOPS_DIR", tmp_path)
    state = {
        "pending": ["groq:403", "health:dashboard", "ai:unavailable"],
        "providers": {
            "checked_at": 1795000000,
            "groq_http": "403",
            "openrouter_http": "200",
            "active": "openrouter",
            "external_warnings": ["Groq: HTTP 403 — внешний отказ в доступе"]
        }
    }
    (tmp_path / "state.json").write_text(json.dumps(state), encoding="utf-8")
    result = asyncio.run(D.api_aiops_status())
    assert result["components"]["infrastructure"]["problem_count"] == 1
    assert result["components"]["infrastructure"]["problems"] == ["health:dashboard"]
    assert result["components"]["ai"]["active"] == "openrouter"
    assert result["components"]["ai"]["openrouter_http"] == "200"
    assert len(result["components"]["external"]["warnings"]) == 1


def test_aiops_status_legacy_missing_provider_data_is_unknown(monkeypatch, tmp_path):
    import asyncio
    import json
    async def active(_cmd):
        return "active"
    monkeypatch.setattr(D, "_run", active)
    monkeypatch.setattr(D, "_AIOPS_DIR", tmp_path)
    (tmp_path / "state.json").write_text(json.dumps({"pending": []}), encoding="utf-8")
    result = asyncio.run(D.api_aiops_status())
    assert result["components"]["ai"]["active"] == "unknown"
    assert result["components"]["ai"]["checked_at"] == 0

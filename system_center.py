"""Безопасная сводка NPCore: архивы, версии, события и прогноз диска."""
from __future__ import annotations

import json
import math
import re
import sqlite3
import shutil
import tempfile
import subprocess
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

BACKUPS = Path("/root/telegram_bot/Data/backups")
DEPLOY = Path("/var/lib/npcore/deployments")
REPO = Path("/root/dashboard")
METRICS = Path("/root/telegram_bot/Data/metrics.jsonl")
AIOPS_REPORTS = Path("/root/ai_ops/reports.jsonl")
HEX_SHA = re.compile(r"^[0-9a-f]{40}$")


def _json_file(path, default):
    try:
        raw = path.read_text(encoding="utf-8")
        if len(raw) > 1_000_000:
            return default
        result = json.loads(raw)
        return result if isinstance(result, type(default)) else default
    except (OSError, ValueError):
        return default


def _json_lines(path, limit=30):
    try:
        with path.open(encoding="utf-8") as stream:
            lines = deque(stream, maxlen=limit)
    except OSError:
        return []
    result = []
    for line in lines:
        try:
            value = json.loads(line)
            if isinstance(value, dict):
                result.append(value)
        except ValueError:
            continue
    return result


def backup_info(now=None, backup_dir=BACKUPS):
    now = now or datetime.now(timezone.utc)
    latest = _json_file(backup_dir / "archive_backup_status.json", {})
    history = _json_lines(backup_dir / "archive_backup_history.jsonl", 30)
    valid = [row for row in history if row.get("status") in ("success", "failed")]
    last_success = next((x for x in reversed(valid) if x["status"] == "success"), None)
    state = "warning"
    explanation = "Проверенная доставка архива ещё не зафиксирована"
    if latest.get("status") == "failed":
        state = "error"
        explanation = "Последняя отправка завершилась ошибкой"
    elif latest.get("status") == "success":
        try:
            sent = datetime.fromisoformat(latest["finished_at"])
            age_h = (now - sent.astimezone(timezone.utc)).total_seconds() / 3600
            state = "ok" if 0 <= age_h <= 26 else "warning"
            explanation = ("Последний архив доставлен и подтверждён" if state == "ok"
                           else "Последняя подтверждённая копия старше 26 часов")
        except (ValueError, TypeError, KeyError):
            explanation = "Неизвестное время последнего архива"
    return {
        "state": state, "message": explanation,
        "latest": {key: latest.get(key) for key in
                   ("started_at", "finished_at", "date", "status", "size_bytes",
                    "file_count", "telegram_message_id", "sha256", "omitted", "error")},
        "last_success": {key: last_success.get(key) for key in
                         ("finished_at", "date", "size_bytes")} if last_success else None,
        "history": [
            {key: x.get(key) for key in ("finished_at", "date", "status", "file_count",
                                        "size_bytes", "telegram_message_id", "omitted", "error")}
            for x in reversed(valid[-20:])
        ],
    }


def _git(args, repo=REPO):
    try:
        result = subprocess.run(
            ["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=4,
            check=False,
        )
        if result.returncode == 0:
            return result.stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        pass
    return ""


def release_info(repo=REPO, deploy=DEPLOY):
    actual = _git(["rev-parse", "HEAD"], repo)
    recorded = ""
    try:
        recorded = (deploy / "dashboard.sha").read_text(encoding="utf-8").strip()
    except OSError:
        pass
    if not HEX_SHA.fullmatch(actual or ""):
        actual = ""
    if not HEX_SHA.fullmatch(recorded or ""):
        recorded = ""
    out = _git(["log", "-n", "10", "--format=%H%x09%aI%x09%s"], repo)
    commits = []
    for line in out.splitlines():
        parts = line.split("\t", 2)
        if len(parts) == 3 and HEX_SHA.fullmatch(parts[0]):
            commits.append({"sha": parts[0], "time": parts[1],
                            "title": parts[2][:130]})
    previous = ""
    try:
        cron = subprocess.run(["crontab", "-l"], text=True,
                              capture_output=True, timeout=3)
        archive_cron = cron.returncode == 0 and (
            "/root/dashboard/archive_backup_scheduler.py" in cron.stdout)
        candidates = list(deploy.glob("dashboard-before-*.sha"))
        candidates.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        recent = {entry["sha"] for entry in commits}
        for path in candidates:
            val = path.read_text(encoding="utf-8").strip()
            if not HEX_SHA.fullmatch(val) or val == actual or val not in recent:
                continue
            if archive_cron:
                compatible = subprocess.run(
                    ["git", "-C", str(repo), "cat-file", "-e",
                     val + ":archive_backup_scheduler.py"],
                    capture_output=True, timeout=4)
                if compatible.returncode != 0:
                    continue
            previous = val
            break
    except (OSError, subprocess.TimeoutExpired):
        pass
    return {
        "current": actual, "deployed": recorded,
        "state": "ok" if actual and actual == recorded else "warning",
        "previous": previous, "history": commits,
    }


def disk_forecast(path=METRICS, now=None):
    now = now or time.time()
    rows = []
    for point in _json_lines(path, 1500):
        try:
            ts, value = float(point["ts"]), float(point["disk"])
            if now - 10 * 86400 <= ts <= now and 0 <= value <= 100:
                rows.append((ts, value))
        except (ValueError, TypeError, KeyError):
            pass
    if len(rows) < 24:
        return {"state": "unknown", "message": "Недостаточно данных"}
    rows.sort()
    days = (rows[-1][0] - rows[0][0]) / 86400
    if days < 2:
        return {"state": "unknown", "message": "Нужно минимум два дня наблюдений"}
    xs = [(ts - rows[0][0]) / 86400 for ts, _ in rows]
    ys = [y for _, y in rows]
    mean_x, mean_y = sum(xs) / len(xs), sum(ys) / len(ys)
    denom = sum((x - mean_x) ** 2 for x in xs)
    if not denom:
        return {"state": "unknown", "message": "Недостаточно изменений"}
    slope = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys)) / denom
    fitted = [mean_y + slope * (x - mean_x) for x in xs]
    total = sum((y - mean_y) ** 2 for y in ys)
    r2 = 1 - sum((y - fit) ** 2 for y, fit in zip(ys, fitted)) / total if total else 1
    last = ys[-1]
    if last >= 90:
        return {"state": "error", "message": "Диск заполнен на 90% или больше",
                "disk_pct": last}
    if slope <= 0.05 or r2 < 0.35:
        return {"state": "ok", "message": "Устойчивого роста заполнения нет",
                "disk_pct": last}
    until = (90 - last) / slope
    return {"state": "warning" if until <= 14 else "ok",
            "message": "Прогноз достижения 90%%: примерно %.0f дн." % max(0, until),
            "disk_pct": last, "days_to_90": round(max(0, until), 1),
            "rate_pct_day": round(slope, 2)}



def verify_restore_sample(backup_dir=BACKUPS):
    """Проверка восстановления копии БД в изолированный временный каталог."""
    try:
        candidates = [p for p in backup_dir.iterdir()
                      if p.is_dir() and not p.is_symlink() and
                      re.fullmatch(r"\d{4}-\d{2}-\d{2}", p.name)]
    except OSError:
        return {"ok": False, "message": "Нет доступных локальных копий"}
    for folder in sorted(candidates, reverse=True):
        source = folder / "reminders.db"
        if not source.is_file() or source.is_symlink():
            continue
        try:
            with tempfile.TemporaryDirectory(prefix="npcore-restore-check-") as tmp:
                dest = Path(tmp) / "reminders.db"
                shutil.copy2(source, dest)
                with sqlite3.connect("file:" + str(dest) + "?mode=ro", uri=True,
                                     timeout=3) as conn:
                    conn.execute("PRAGMA query_only = ON")
                    if conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                        raise ValueError("SQLite integrity_check failed")
                    count = conn.execute(
                        "SELECT COUNT(*) FROM sqlite_master WHERE type='table'").fetchone()[0]
                    if count <= 0:
                        raise ValueError("В копии нет таблиц")
                return {"ok": True, "message": "Копия БД открывается и проходит integrity_check",
                        "date": folder.name}
        except (OSError, sqlite3.Error, ValueError):
            return {"ok": False,
                    "message": "Копия БД не проходит проверку восстановления",
                    "date": folder.name}
    return {"ok": False, "message": "Нет подходящих локальных копий reminders.db"}


def service_events(hours=48):
    """Только события управления unit; не возвращаем произвольный текст журналов."""
    names = ("dashboard", "united_bot", "npcore-browsec-proxy")
    cmd = ["journalctl"]
    for name in names:
        cmd.extend(["-u", name + ".service"])
    cmd.extend(["--since", str(hours) + " hours ago", "-n", "300", "-o", "json", "--no-pager"])
    try:
        result = subprocess.run(cmd, text=True, capture_output=True, timeout=6)
    except (OSError, subprocess.TimeoutExpired):
        return []
    if result.returncode not in (0,):
        return []
    events = []
    descriptions = (
        ("Started ", "Сервис запущен", "ok"),
        ("Stopped ", "Сервис остановлен", "warning"),
        ("Failed ", "Ошибка сервиса", "error"),
        ("Main process exited", "Процесс сервиса завершился", "warning"),
    )
    for line in result.stdout.splitlines():
        try:
            row = json.loads(line)
            message = row.get("MESSAGE", "")
            ident = row.get("SYSLOG_IDENTIFIER", "")
            unit = row.get("_SYSTEMD_UNIT") or row.get("UNIT", "")
            when = int(row.get("__REALTIME_TIMESTAMP", "0")) / 1_000_000
            if ident != "systemd" or not when or not isinstance(message, str):
                continue
            if not any(unit == name + ".service" for name in names):
                continue
            matched = next((x for x in descriptions if message.startswith(x[0])), None)
            if matched is None:
                continue
            events.append({
                "time": datetime.fromtimestamp(when, tz=timezone.utc).isoformat(),
                "kind": "service", "level": matched[2],
                "title": matched[1] + ": " + unit.replace(".service", ""),
            })
        except (ValueError, TypeError, KeyError):
            continue
    return events[-30:]


def recent_events(backup, releases, aiops=AIOPS_REPORTS, include_services=False):
    events = []
    for row in backup.get("history", []):
        status = row.get("status")
        events.append({
            "time": row.get("finished_at") or "",
            "kind": "backup", "level": "ok" if status == "success" else "error",
            "title": ("Архив отправлен и подтверждён" if status == "success"
                      else "Ошибка резервного копирования"),
        })
    for row in _json_lines(aiops, 20):
        stamp = row.get("ts")
        if not isinstance(stamp, (int, float)):
            continue
        events.append({
            "time": datetime.fromtimestamp(stamp, tz=timezone.utc).isoformat(),
            "kind": "aiops", "level": "warning" if row.get("now") else "ok",
            "title": "AI-Ops: " + (
                "обнаружены проблемы" if row.get("now") else "проверка завершена"),
        })
    for row in releases.get("history", [])[:6]:
        events.append({
            "time": row["time"], "kind": "git", "level": "info",
            "title": "Коммит: " + row["title"][:100],
        })
    if include_services:
        events.extend(service_events())
    return sorted(events, key=lambda x: x["time"], reverse=True)[:40]


def overview(services, heartbeats, backup, releases):
    by_name = {s.get("name"): s for s in services}
    dashboard = by_name.get("dashboard", {}).get("active") is True
    bot = by_name.get("united_bot", {}).get("active") is True
    heartbeat = heartbeats.get("tg", {}).get("ok") is True
    vpn = by_name.get("npcore-browsec-proxy", {}).get("active") is True
    cron = by_name.get("cron", {}).get("active") is True
    states = [
        {"key": "server", "label": "Dashboard",
         "state": "ok" if dashboard else "error",
         "detail": "Сервис работает" if dashboard else "Сервис неактивен"},
        {"key": "bot", "label": "Telegram-бот",
         "state": "ok" if bot and heartbeat else "error",
         "detail": "Сервис и heartbeat" if bot and heartbeat
                   else "Проверить сервис и heartbeat"},
        {"key": "vpn", "label": "Browsec VPN",
         "state": "ok" if vpn else "warning",
         "detail": "Сервис активен" if vpn else "Статус сервиса требует проверки"},
        {"key": "cron", "label": "Расписание",
         "state": "ok" if cron else "error",
         "detail": "cron активен" if cron else "cron неактивен"},
        {"key": "backup", "label": "Резервная копия",
         "state": backup["state"], "detail": backup["message"]},
        {"key": "version", "label": "Версия",
         "state": releases["state"],
         "detail": (releases["current"][:8] if releases["current"] else "Неизвестна")},
    ]
    rank = {"ok": 0, "warning": 1, "error": 2}
    overall = max(states, key=lambda x: rank.get(x["state"], 1))["state"]
    return {"state": overall, "items": states}

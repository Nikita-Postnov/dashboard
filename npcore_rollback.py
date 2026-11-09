"""Контролируемый откат Dashboard из SSH с обязательной проверкой и подтверждением."""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

REPO = Path("/root/dashboard")
DEPLOY = Path("/var/lib/npcore/deployments")
HEX = re.compile(r"^[a-f0-9]{40}$")


def run_command(*args, timeout=12):
    result = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    return result.returncode, (result.stdout or "").strip()


def current_commit(repo=REPO):
    status, sha = run_command("git", "-C", str(repo), "rev-parse", "HEAD")
    if status != 0 or not HEX.fullmatch(sha):
        raise RuntimeError("Не удалось определить версию Dashboard")
    return sha


def validate(target, repo=REPO, deploy=DEPLOY):
    if not HEX.fullmatch(target):
        raise ValueError("Нужен полный SHA из 40 символов")
    if os.geteuid() != 0:
        raise PermissionError("Запускать только root в SSH")
    current = current_commit(repo)
    if current == target:
        raise ValueError("Указанная версия уже установлена")
    if run_command("git", "-C", str(repo), "status", "--porcelain")[1]:
        raise RuntimeError("Есть незакоммиченные или неизвестные файлы; откат запрещён")
    if run_command("git", "-C", str(repo), "merge-base", "--is-ancestor", target, current)[0] != 0:
        raise RuntimeError("Версия не является предком текущего коммита")
    cron_rc, cron_text = run_command("crontab", "-l")
    if cron_rc != 0:
        raise RuntimeError("Не удалось проверить расписание cron")
    if "/root/dashboard/archive_backup_scheduler.py" in cron_text:
        if run_command("git", "-C", str(repo), "cat-file", "-e",
                       target + ":archive_backup_scheduler.py")[0] != 0:
            raise RuntimeError("Целевая версия не содержит действующий планировщик архива")
    if not (repo / "dashboard.py").is_file():
        raise RuntimeError("Не найдены файлы Dashboard")
    allowed = False
    for checkpoint in deploy.glob("dashboard-before-*.sha"):
        try:
            if checkpoint.read_text(encoding="utf-8").strip() == target:
                allowed = True
                break
        except OSError:
            pass
    if not allowed:
        raise RuntimeError("Версия не находится в контрольных точках развёртывания")
    if run_command("systemctl", "is-active", "--quiet", "dashboard")[0] != 0:
        raise RuntimeError("Dashboard уже неактивен; автоматический откат запрещён")
    recorded = ""
    try:
        recorded = (deploy / "dashboard.sha").read_text(encoding="utf-8").strip()
    except OSError:
        pass
    if recorded != current:
        raise RuntimeError("Установленный SHA не совпадает с записью развёртывания")
    return current


def healthcheck():
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open("http://127.0.0.1:8081/api/health", timeout=3) as response:
            return response.status == 200 and json.loads(response.read(4096)).get("ok") is True
    except (OSError, ValueError):
        return False


def wait_health(seconds=25):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if healthcheck():
            return True
        time.sleep(2)
    return False


def atomic_text(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temp = tempfile.mkstemp(prefix=".rollback-", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            out.write(value + "\n")
            out.flush()
            os.fsync(out.fileno())
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def rollback(target, repo=REPO, deploy=DEPLOY):
    deploy.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock = deploy / "dashboard-rollback.lock"
    with lock.open("a+b") as fd:
        fcntl.flock(fd.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        original = validate(target, repo, deploy)
        if not healthcheck():
            raise RuntimeError("HTTP здоровье Dashboard не подтверждено; откат запрещён")
        print("Откат", original[:12], "→", target[:12])
        changed = False
        try:
            subprocess.run(["git", "-C", str(repo), "reset", "--hard", target], check=True, timeout=30)
            changed = True
            subprocess.run(["systemctl", "restart", "dashboard"], check=True, timeout=15)
            if not wait_health():
                raise RuntimeError("Dashboard не прошёл проверку здоровья")
            atomic_text(deploy / "dashboard.sha", target)
            atomic_text(deploy / "dashboard-before-rollback.sha", original)
            print("УСПЕХ: Dashboard работает на", target)
        except Exception:
            if changed:
                print("Ошибка отката. Восстанавливаю прежнюю версию...", file=sys.stderr)
                subprocess.run(["git", "-C", str(repo), "reset", "--hard", original],
                               check=True, timeout=30)
                subprocess.run(["systemctl", "restart", "dashboard"], check=True, timeout=15)
                if not wait_health():
                    raise RuntimeError("КРИТИЧНО: прежняя версия не восстановила здоровье Dashboard")
            raise


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--target", required=True)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--check", action="store_true")
    group.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        current = validate(args.target)
        if args.check:
            print("ПРОВЕРКА УСПЕШНА:", current[:12], "→", args.target[:12])
            print("Для фактического отката потребуется --apply и подтверждение в SSH")
            return 0
        print("ВНИМАНИЕ: откат перезапустит только Dashboard и изменит версию Git.")
        print("Текущая:", current, "Целевая:", args.target)
        if input('Введите слово ОТКАТ для подтверждения: ').strip() != "ОТКАТ":
            print("Отменено")
            return 1
        rollback(args.target)
        return 0
    except Exception as exc:
        print("ОШИБКА:", str(exc), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

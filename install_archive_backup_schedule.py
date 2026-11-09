"""Safely migrate the old 03:00 tar.gz cron entry to a configured scheduler.

This changes only the matching archive job, preserving all other root cron jobs.
Use --check for a read-only report or --apply to install with a private rollback copy.
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

OLD_JOB = "0 3 * * * /root/telegram_bot/backup.sh >> /root/telegram_bot/Data/backups/backup.log 2>&1"
NEW_JOB = "* * * * * /usr/bin/python3 /root/dashboard/archive_backup_scheduler.py >> /root/telegram_bot/Data/backups/archive_schedule.log 2>&1"
BACKUP_FOLDER = Path("/var/lib/npcore/deployments")
SCHEDULER = Path("/root/dashboard/archive_backup_scheduler.py")


def _current_crontab():
    result = subprocess.run(["crontab", "-l"], text=True, capture_output=True)
    if result.returncode:
        raise RuntimeError("root crontab unavailable; refusing to alter schedule")
    return result.stdout


def _review(cron):
    lines = cron.splitlines()
    old = [i for i, line in enumerate(lines) if line.strip() == OLD_JOB]
    new = [i for i, line in enumerate(lines) if line.strip() == NEW_JOB]
    foreign = [line for line in lines
               if not line.lstrip().startswith("#") and
               ("/root/telegram_bot/backup.sh" in line or
                "/root/dashboard/archive_backup_scheduler.py" in line) and
               line.strip() not in (OLD_JOB, NEW_JOB)]
    if foreign or len(old) > 1 or len(new) > 1 or (old and new):
        raise RuntimeError("unknown or duplicated archive cron entries; refusing automatic change")
    if not old and not new:
        raise RuntimeError("legacy archive cron entry not found; manual review required")
    return lines, bool(old), bool(new)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="Only inspect cron")
    parser.add_argument("--apply", action="store_true", help="Install replacement")
    args = parser.parse_args()
    if args.check == args.apply:
        parser.error("Specify exactly one of --check or --apply")
    if os.geteuid() != 0:
        raise RuntimeError("Run as root to manage root crontab")
    cron = _current_crontab()
    lines, old, new = _review(cron)
    print("Legacy 03:00 cron:", "present" if old else "absent")
    print("Configurable archive cron:", "present" if new else "absent")
    if args.check or new:
        return 0
    if not SCHEDULER.is_file():
        raise RuntimeError("Archive scheduler is missing")
    if subprocess.run(["systemctl", "is-active", "--quiet", "cron"]).returncode:
        raise RuntimeError("cron service is inactive; no changes made")

    # Initialize state first: prevent duplicate delivery on migration day.
    subprocess.run([sys.executable, str(SCHEDULER), "--prime"], check=True)
    BACKUP_FOLDER.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = BACKUP_FOLDER / ("root-crontab-before-archive-schedule-" + stamp + ".bak")
    fd = os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fp:
        fp.write(cron)
        fp.flush()
        os.fsync(fp.fileno())

    updated = "\n".join(NEW_JOB if line.strip() == OLD_JOB else line for line in lines) + "\n"
    if updated.count(NEW_JOB) != 1:
        raise RuntimeError("unexpected cron replacement count")
    try:
        subprocess.run(["crontab", "-"], input=updated, text=True,
                       capture_output=True, check=True)
        actual = _current_crontab()
        _, old_after, new_after = _review(actual)
        if old_after or not new_after or actual != updated:
            raise RuntimeError("cron verification mismatch")
    except Exception:
        subprocess.run(["crontab", str(backup)], check=True)
        raise
    print("Configurable archive cron installed; all unrelated jobs retained")
    print("Rollback copy:", backup)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print("cron installer error: %s: %s" % (type(exc).__name__, exc),
              file=sys.stderr)
        sys.exit(1)

"""Daily archive backup trigger driven by NPCore's separate archive time (MSK).

Run every minute through root cron, instead of a hard-coded 03:00 entry.
No Telegram tokens are read by this scheduler; the existing backup.sh is used.
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

CONFIG = Path("/root/telegram_bot/Data/sysnotify_config.json")
BACKUP_SCRIPT = Path("/root/telegram_bot/backup.sh")
BACKUP_DIR = Path("/root/telegram_bot/Data/backups")
LOCK_FILE = BACKUP_DIR / ".archive_schedule.lock"
STATE_FILE = BACKUP_DIR / ".archive_schedule_state.json"
MOSCOW = ZoneInfo("Europe/Moscow")
DEFAULT_TIME = "03:00"


def valid_time(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{2}:[0-9]{2}", value):
        return False
    hour, minute = map(int, value.split(":"))
    return 0 <= hour < 24 and 0 <= minute < 60


def configured_time(path=CONFIG):
    try:
        config = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return DEFAULT_TIME
    if not isinstance(config, dict):
        raise ValueError("sysnotify_config.json is not an object")
    value = config.get("archive_backup_time", DEFAULT_TIME)
    if not valid_time(value):
        raise ValueError("archive_backup_time is invalid")
    return value


def _read_state(path):
    if not path.exists():
        return None
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("last_date"), str):
        raise ValueError("archive scheduler state file is invalid")
    return data


def _write_state(path, date_str, planned_time):
    fd, temp = tempfile.mkstemp(prefix=".archive-schedule-", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fp:
            json.dump({"last_date": date_str, "planned_time": planned_time}, fp)
            fp.write("\n")
            fp.flush()
            os.fsync(fp.fileno())
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def run(now=None, config_path=CONFIG, state_path=STATE_FILE,
        lock_path=LOCK_FILE, backup_script=BACKUP_SCRIPT, prime_only=False):
    now = now or datetime.now(MOSCOW)
    if now.tzinfo is None:
        raise ValueError("Expected a timezone-aware datetime")
    today = now.astimezone(MOSCOW).date().isoformat()
    clock = now.astimezone(MOSCOW).strftime("%H:%M")
    planned = configured_time(config_path)

    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a+b") as lock:
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return "already running"

        state = _read_state(state_path)
        if state is None:
            # Avoid replaying a past 03:00 archive at migration time.
            initial_date = today if clock >= planned else ""
            _write_state(state_path, initial_date, planned)
            state = {"last_date": initial_date, "planned_time": planned}
            if initial_date:
                print("Archive schedule activated; today's past run will not be repeated")
        elif state.get("planned_time") != planned:
            # A new time already passed today must not trigger an immediate archive.
            # Preserve a completed run when moving the time to later today.
            adjusted_date = today if clock >= planned else state["last_date"]
            _write_state(state_path, adjusted_date, planned)
            state = {"last_date": adjusted_date, "planned_time": planned}
        if prime_only:
            return "primed"

        if clock < planned or state["last_date"] == today:
            return "not due"
        if not backup_script.is_file():
            raise FileNotFoundError(str(backup_script))

        print("Running daily archive backup for", today, "at", clock, "MSK")
        completed = subprocess.run(
            ["/bin/bash", str(backup_script)],
            timeout=1800,
            check=False,
        )
        if completed.returncode != 0:
            raise RuntimeError("backup.sh failed (exit %d)" % completed.returncode)
        _write_state(state_path, today, planned)
        return "completed"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--prime", action="store_true",
                        help="Initialize scheduling state without running a backup")
    args = parser.parse_args()
    try:
        result = run(prime_only=args.prime)
        if result not in ("not due", "already running"):
            print(result)
    except Exception as exc:
        print("archive scheduler error: %s: %s" % (type(exc).__name__, exc),
              file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

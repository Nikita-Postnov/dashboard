#!/usr/bin/env python3
"""One verified NPCore Yandex backup per Moscow calendar day, with safe retries.

This scheduler never deletes cloud snapshots. It only runs when the operator has
confirmed that the encryption key has been copied away from the VPS.
"""
from __future__ import annotations

import argparse
import asyncio
from datetime import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
import tempfile

# Support direct execution from /root/dashboard/scripts under systemd.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import npcore_yandex_offsite as B

LOCK = Path('/run/lock/npcore-yandex-offsite.lock')
READY = Path('/root/.config/npcore/backup-key-exported.confirmed')
STATE = Path('/root/ai_ops/yandex_daily_backup_status.json')
BOT_TOKEN = Path('/root/telegram_bot/Data/bot_token.txt')
ALERT_CHAT_ID = '507121583'
MAX_AGE_HOURS = 30


def now():
    return datetime.now(B.TZ)


def read_json(path):
    try:
        value = json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as exc:
        raise RuntimeError('Invalid backup status: ' + str(path)) from exc
    if not isinstance(value, dict):
        raise RuntimeError('Invalid backup status type: ' + str(path))
    return value


def atomic_json(path, value):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(
            'w', encoding='utf-8', dir=path.parent,
            prefix='.yandex-daily-', delete=False,
        ) as file:
            temporary = Path(file.name)
            os.fchmod(file.fileno(), 0o600)
            json.dump(value, file, ensure_ascii=False)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, path)
        fd = os.open(path.parent, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def key_fingerprint():
    return hashlib.sha256(B.key_read()).hexdigest()[:16]


def is_armed():
    try:
        if READY.is_symlink() or not READY.is_file():
            return False
        s = READY.stat()
        if not stat.S_ISREG(s.st_mode) or s.st_mode & 0o077:
            return False
        return READY.read_text(encoding='ascii').strip() == key_fingerprint()
    except (OSError, UnicodeError, RuntimeError, ValueError):
        return False


def arm():
    """Requires an operator at an interactive terminal; never prints the key."""
    if not sys.stdin.isatty():
        raise RuntimeError('Run --arm in an interactive terminal after exporting the key')
    fingerprint = key_fingerprint()
    print('Encryption key fingerprint:', fingerprint)
    print('Copy the ORIGINAL 32-byte encryption key to storage outside VPS and Yandex Disk.')
    print('Do NOT paste the key into this terminal or into chat.')
    # Read raw ASCII confirmation. Some remote TTYs/proxy wrappers corrupt
    # multibyte UTF-8 input and Python's input() raises UnicodeDecodeError.
    # Raw bytes avoid a locale-dependent decoder and do not reveal the key.
    print('If an independent copy is securely saved, enter YES: ', end='', flush=True)
    answer = sys.stdin.buffer.readline(128).strip()
    if answer != b'YES':
        raise RuntimeError('Key export not confirmed; scheduled backups remain disarmed')
    READY.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(READY, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    with os.fdopen(fd, 'w', encoding='ascii') as f:
        f.write(fingerprint + '\n')
        f.flush()
        os.fsync(f.fileno())
    dirfd = os.open(READY.parent, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
    try:
        os.fsync(dirfd)
    finally:
        os.close(dirfd)
    print('KEY_EXPORT_CONFIRMED=True')


def success_today(last, today):
    success = last.get('last_success')
    return (isinstance(success, dict)
            and success.get('date_msk') == today
            and isinstance(success.get('path'), str)
            and success['path'].startswith('NPCore/'))


def original_uploaded_today(upload, today):
    ts = upload.get('ts')
    rel = upload.get('path')
    try:
        date = datetime.fromisoformat(ts).astimezone(B.TZ).date().isoformat()
    except (TypeError, ValueError, AttributeError):
        return False
    return (upload.get('ok') is True and date == today and
            isinstance(rel, str) and rel.startswith('NPCore/') and
            isinstance(upload.get('sha256'), str))


async def notify_failure():
    """Best-effort Telegram alert. Errors never mask the backup failure."""
    try:
        import httpx
        token = BOT_TOKEN.read_text(encoding='utf-8').strip()
        if not token:
            return
        async with httpx.AsyncClient(trust_env=False, timeout=10) as client:
            response = await client.post(
                'https://api.telegram.org/bot' + token + '/sendMessage',
                data={
                    'chat_id': ALERT_CHAT_ID,
                    'text': '⚠️ NPCore: автоматическое резервирование на Яндекс Диск не удалось. '
                            'Проверьте systemctl status npcore-yandex-backup и журнал сервиса.'
                },
            )
            response.raise_for_status()
        print('TELEGRAM_ALERT=SENT')
    except Exception:
        print('TELEGRAM_ALERT=UNAVAILABLE', file=sys.stderr)


async def run():
    if not is_armed():
        raise RuntimeError('Backup encryption key must be exported independently; run --arm')
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    with LOCK.open('a+b') as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('BACKUP=ALREADY_RUNNING')
            return

        today = now().date().isoformat()
        previous = read_json(STATE)
        if success_today(previous, today):
            print('BACKUP=ALREADY_VERIFIED_TODAY')
            print('REMOTE_FOLDER=Backups/' + previous['last_success']['path'])
            return

        try:
            existing = read_json(B.STATUS)
            if original_uploaded_today(existing, today):
                remote = existing['path']
                print('BACKUP=VERIFY_EXISTING_UPLOAD')
            else:
                await B.backup()
                existing = read_json(B.STATUS)
                if not original_uploaded_today(existing, today):
                    raise RuntimeError('New upload status does not match today')
                remote = existing['path']

            # Re-download encrypted bytes + manifest; decrypt, restore and check all
            # JSON/SQLite in separate scratch space before recording success.
            await B.verify_remote(remote)
            current = {
                'ok': True,
                'last_success': {
                    'date_msk': today,
                    'verified_at_msk': now().isoformat(),
                    'path': remote,
                    'sha256': existing.get('sha256'),
                    'files': existing.get('files'),
                    'encrypted_bytes': existing.get('encrypted_bytes'),
                }
            }
            atomic_json(STATE, current)
            print('DAILY_BACKUP=VERIFIED')
        except Exception as exc:
            failed = {
                'ok': False,
                'last_success': previous.get('last_success'),
                'last_failure_at_msk': now().isoformat(),
                'last_failure_type': type(exc).__name__,
            }
            atomic_json(STATE, failed)
            await notify_failure()
            raise


def status():
    state = read_json(STATE)
    success = state.get('last_success') or {}
    print('READY=', is_armed())
    print('KEY_EXISTS=', B.KEY.is_file())
    print('YANDEX_CONNECTED=', bool(B.Y.load_config()))
    print('LAST_CHECK_OK=', state.get('ok'))
    print('LAST_VERIFIED_FOLDER=', success.get('path'))
    verified = success.get('verified_at_msk')
    if verified:
        try:
            age = (now() - datetime.fromisoformat(verified).astimezone(B.TZ)).total_seconds() / 3600
            print('LAST_VERIFIED_AGE_H=', round(age, 2))
            print('LAST_VERIFIED_STALE=', age > MAX_AGE_HOURS)
        except (TypeError, ValueError):
            print('LAST_VERIFIED_AGE_H=INVALID')
    else:
        print('LAST_VERIFIED_AGE_H=NONE')
    print('CLOUD_RETENTION=NO_DELETIONS')



def coverage():
    """Privacy-safe audit of live files included and deliberately skipped."""
    totals = {
        'all_regular': 0, 'eligible': 0, 'old_backups': 0,
        'temporary': 0, 'ignored_dirs': 0, 'symlinks': 0,
    }
    for path in B.DATA.rglob('*'):
        if path.is_symlink():
            totals['symlinks'] += 1
            continue
        if not path.is_file():
            continue
        totals['all_regular'] += 1
        rel = path.relative_to(B.DATA)
        if rel.parts[0] == 'backups':
            totals['old_backups'] += 1
        elif any(part in B.SKIP_DIRS for part in rel.parts[:-1]):
            totals['ignored_dirs'] += 1
        elif (path.name in B.SKIP_FILES
              or path.name.endswith(('-wal', '-shm', '-journal', '.quick.lock'))
              or path.name.startswith(('.json-save-', '.id-save-'))):
            totals['temporary'] += 1
        else:
            totals['eligible'] += 1
    if totals['all_regular'] != sum(totals[k] for k in (
            'eligible', 'old_backups', 'temporary', 'ignored_dirs')):
        raise RuntimeError('Backup coverage accounting does not balance')
    print('DATA_FILES=', totals['all_regular'])
    print('BACKUP_ELIGIBLE_FILES=', totals['eligible'])
    print('EXCLUDED_PRIOR_BACKUPS=', totals['old_backups'])
    print('EXCLUDED_TRANSIENT_FILES=', totals['temporary'])
    print('EXCLUDED_IGNORED_DIRS=', totals['ignored_dirs'])
    print('EXCLUDED_SYMLINKS=', totals['symlinks'])
    print('COVERAGE_AUDIT=COMPLETED')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    options = parser.add_mutually_exclusive_group(required=True)
    options.add_argument('--run', action='store_true')
    options.add_argument('--status', action='store_true')
    options.add_argument('--arm', action='store_true')
    options.add_argument('--coverage', action='store_true')
    args = parser.parse_args()
    if args.arm:
        arm()
    elif args.status:
        status()
    elif args.coverage:
        coverage()
    else:
        try:
            asyncio.run(run())
        except Exception as exc:
            # The exit status is intentionally nonzero for systemd monitoring.
            print('DAILY_BACKUP=FAILED: ' + type(exc).__name__ + ': ' + str(exc), file=sys.stderr)
            raise SystemExit(1) from None


if __name__ == '__main__':
    main()

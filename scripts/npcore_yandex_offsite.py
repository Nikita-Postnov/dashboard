#!/usr/bin/env python3
"""Encrypted, organized NPCore data backups to the Yandex Disk application folder.

No production mutations; local sources are read-only. Upload is opt-in.
The backup encryption key MUST be saved outside the VPS before scheduling.
"""
from __future__ import annotations

import argparse
import asyncio
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import secrets
import sys
import shutil
import sqlite3
import stat
import tarfile
import tempfile
from urllib.parse import quote
from zoneinfo import ZoneInfo

# Allow both 'python3 -m scripts.npcore_yandex_offsite' and direct script execution.
# The Yandex Disk integration lives one directory above this standalone CLI.
if __package__ in (None, ''):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import yandex_disk as Y

DATA = Path('/root/telegram_bot/Data')
KEY = Path('/root/.config/npcore/backup-encryption.key')
STATUS = Path('/root/ai_ops/yandex_backup_status.json')
ROOT = 'NPCore'
KINDS = ('01_Ежедневные', '02_Еженедельные', '03_Ежемесячные')
MAGIC = b'NPCORE-AES256-GCM-v1\0'
SKIP_DIRS = {'__pycache__', '.git'}
SKIP_FILES = {'.DS_Store'}
DB_EXT = {'.db', '.sqlite', '.sqlite3'}
TZ = ZoneInfo('Europe/Moscow')


def digest(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def key_read():
    fd = os.open(KEY, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
    with os.fdopen(fd, 'rb') as f:
        st = os.fstat(f.fileno())
        if not stat.S_ISREG(st.st_mode) or (st.st_mode & 0o077):
            raise RuntimeError('Encryption key must be a regular file with mode 0600')
        value = f.read(64)
    if len(value) != 32:
        raise RuntimeError('Encryption key must be exactly 32 bytes')
    return value


def init_key():
    KEY.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(KEY, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(secrets.token_bytes(32))
        f.flush()
        os.fsync(f.fileno())
    print('ENCRYPTION_KEY=CREATED')
    print('KEY_FINGERPRINT=', hashlib.sha256(key_read()).hexdigest()[:16])
    print('IMPORTANT=Export the key to an offline password manager; do not paste it into chat')


def _is_sqlite(path):
    with open(path, 'rb') as f:
        return f.read(16) == b'SQLite format 3\x00'


def snapshot_data(destination):
    """Copy stable regular files; make transactionally consistent SQLite backups."""
    if not DATA.is_dir() or DATA.is_symlink():
        raise RuntimeError('Data directory missing or unsafe')
    count = 0
    databases = 0
    bytes_total = 0
    for base, dirs, names in os.walk(DATA, followlinks=False):
        source_dir = Path(base)
        rel_dir = source_dir.relative_to(DATA)
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not (source_dir == DATA and d == 'backups') and not (source_dir / d).is_symlink()]
        for name in sorted(names):
            source = source_dir / name
            if (name in SKIP_FILES or name.endswith(('-wal', '-shm', '-journal', '.quick.lock'))
                    or name.startswith(('.json-save-', '.id-save-')) or source.is_symlink()):
                continue
            st = source.stat()
            if not stat.S_ISREG(st.st_mode):
                continue
            target = destination / rel_dir / name
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            if source.suffix.lower() in DB_EXT and _is_sqlite(source):
                uri = 'file:' + quote(str(source), safe='/') + '?mode=ro'
                with sqlite3.connect(uri, uri=True, timeout=30) as original:
                    with sqlite3.connect(target) as copy:
                        original.backup(copy)
                        if copy.execute('PRAGMA quick_check(1)').fetchone() != ('ok',):
                            raise RuntimeError('SQLite snapshot failed verification')
                databases += 1
            else:
                with open(source, 'rb') as src, open(target, 'xb') as dst:
                    shutil.copyfileobj(src, dst, 1024 * 1024)
                after = source.stat()
                if (st.st_ino, st.st_size, st.st_mtime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns):
                    raise RuntimeError('A source file changed during snapshot; retry later')
            os.chmod(target, 0o600)
            count += 1
            bytes_total += target.stat().st_size
    if not count:
        raise RuntimeError('Refusing to publish an empty backup')
    for mandatory in ('notes.json', 'todos.json', 'since_dates.json', 'countdowns.json', 'reminders.db'):
        if not (destination / mandatory).is_file():
            raise RuntimeError('Essential data source missing: ' + mandatory)
    return {'files': count, 'databases': databases, 'source_bytes': bytes_total}


class EncryptedOutput:
    def __init__(self, target, key):
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
        self.file = open(target, 'xb')
        self.nonce = secrets.token_bytes(12)
        self.file.write(MAGIC + self.nonce)
        self.encryptor = Cipher(algorithms.AES(key), modes.GCM(self.nonce)).encryptor()
        self.encryptor.authenticate_additional_data(MAGIC)
        self.closed = False

    def write(self, content):
        encrypted = self.encryptor.update(content)
        self.file.write(encrypted)
        return len(content)

    def flush(self):
        self.file.flush()

    def close(self):
        if not self.closed:
            self.file.write(self.encryptor.finalize())
            self.file.write(self.encryptor.tag)
            self.file.flush()
            os.fsync(self.file.fileno())
            self.file.close()
            self.closed = True


def encrypt_snapshot(snapshot, target, key):
    stream = EncryptedOutput(target, key)
    try:
        with tarfile.open(fileobj=stream, mode='w|gz') as archive:
            archive.add(snapshot, arcname='telegram_bot/Data', recursive=True)
        stream.close()
    finally:
        if not stream.closed:
            stream.file.close()
    return {'sha256': digest(target), 'size': target.stat().st_size}


def decrypt_and_verify(source, key, output):
    """Authenticated decryption followed by full gzip/tar CRC and member checks."""
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    size = source.stat().st_size
    if size <= len(MAGIC) + 12 + 16:
        raise RuntimeError('Encrypted archive is truncated')
    with open(source, 'rb') as src:
        if src.read(len(MAGIC)) != MAGIC:
            raise RuntimeError('Not an NPCore encrypted archive')
        nonce = src.read(12)
        src.seek(-16, os.SEEK_END)
        tag = src.read(16)
        src.seek(len(MAGIC) + 12)
        decryptor = Cipher(algorithms.AES(key), modes.GCM(nonce, tag)).decryptor()
        decryptor.authenticate_additional_data(MAGIC)
        left = size - len(MAGIC) - 12 - 16
        with open(output, 'xb') as dst:
            while left:
                block = src.read(min(left, 1024 * 1024))
                if not block:
                    raise RuntimeError('Unexpected end of archive')
                dst.write(decryptor.update(block))
                left -= len(block)
            dst.write(decryptor.finalize())
    members = 0
    with tarfile.open(output, 'r:gz') as archive:
        for member in archive:
            path = Path(member.name)
            if member.name.startswith('/') or '..' in path.parts or not (member.isfile() or member.isdir()):
                raise RuntimeError('Unsafe member found in archive')
            if member.isfile():
                stream = archive.extractfile(member)
                if stream is None:
                    raise RuntimeError('Archive member is unreadable')
                for _ in iter(lambda: stream.read(1024 * 1024), b''):
                    pass
                members += 1
    if not members:
        raise RuntimeError('Archive contains no files')
    return members


class BackupDisk(Y.Disk):
    def path(self, rel):
        rel = Y.relative(rel)
        return self.root + '/Backups' + ('/' + rel if rel else '')


class AsyncReader:
    def __init__(self, file):
        self.file = file

    async def read(self, size):
        return await asyncio.to_thread(self.file.read, size)


def position(now):
    if now.day == 1:
        kind = KINDS[2]
    elif now.weekday() == 6:
        kind = KINDS[1]
    else:
        kind = KINDS[0]
    stamp = now.strftime('%Y-%m-%d_%H-%M-%S_MSK') + '_' + secrets.token_hex(3)
    return f'{ROOT}/{kind}/{now:%Y}/{now:%m}/{stamp}', kind


async def ensure_dir(disk, rel):
    await disk.locate()
    await disk.mkdir(disk.path(''), exist_ok=True)
    path = ''
    for part in rel.split('/'):
        path += ('/' if path else '') + part
        await disk.mkdir(disk.path(path), exist_ok=True)


async def check_remote(disk, rel, filename, path):
    meta = await disk.api('GET', '/resources', path=disk.path(rel + '/' + filename))
    if meta.get('type') != 'file' or meta.get('size') != path.stat().st_size or meta.get('sha256') != digest(path):
        raise RuntimeError('Remote backup verification failed')


async def upload_bundle(rel, archive_path, manifest_path):
    token = Y.load_config()
    if not token:
        raise RuntimeError('Yandex Disk is not connected')
    async with Y.client() as http:
        disk = BackupDisk(token, http)
        await ensure_dir(disk, rel)
        quota = await disk.quota()
        required = archive_path.stat().st_size + manifest_path.stat().st_size
        if required > min(Y.UPLOAD_LIMIT, quota['free_for_upload']):
            raise RuntimeError('Not enough Yandex Disk space for this backup')
        for path in (archive_path, manifest_path):
            with path.open('rb') as stream:
                outcome = await disk.upload(rel, path.name, AsyncReader(stream), path.stat().st_size)
            if outcome['name'] != path.name:
                raise RuntimeError('Name collision: backup was not placed at its expected path')
            await check_remote(disk, rel, path.name, path)


def write_status(data):
    STATUS.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile('w', dir=STATUS.parent, prefix='.yandex-backup-', delete=False, encoding='utf-8') as f:
        temp = Path(f.name)
        json.dump(data, f, ensure_ascii=False)
        f.flush()
        os.fchmod(f.fileno(), 0o600)
        os.fsync(f.fileno())
    os.replace(temp, STATUS)
    directory = os.open(STATUS.parent, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


async def doctor():
    print('SOURCE_EXISTS=', DATA.is_dir())
    print('KEY_EXISTS=', KEY.is_file())
    if KEY.is_file():
        print('KEY_FINGERPRINT=', hashlib.sha256(key_read()).hexdigest()[:16])
    token = Y.load_config()
    print('YANDEX_CONNECTED=', bool(token))
    if token:
        async with Y.client() as http:
            quota = await BackupDisk(token, http).quota()
            print('YANDEX_FREE_GB=', round(quota['free_for_upload'] / 1024**3, 2))
            print('YANDEX_TOTAL_GB=', round(quota['disk_total'] / 1024**3, 2))
    if STATUS.exists():
        status = json.loads(STATUS.read_text(encoding='utf-8'))
        print('LAST_SUCCESS=', status.get('ok'))
        print('LAST_BACKUP_AT=', status.get('ts'))
    print('LAYOUT=', 'Backups/NPCore/{daily,weekly,monthly}/YYYY/MM/timestamp')


async def create_folders():
    token = Y.load_config()
    if not token:
        raise RuntimeError('Yandex Disk is not connected')
    async with Y.client() as http:
        disk = BackupDisk(token, http)
        help_folder = ROOT + '/00_Инструкция'
        await ensure_dir(disk, help_folder)
        guide_name = 'README.txt'
        existing = await disk.optional_meta(disk.path(help_folder + '/' + guide_name))
        if existing is None:
            guide = (
                'NPCore — зашифрованные резервные копии\n\n'
                '01_Ежедневные / 02_Еженедельные / 03_Ежемесячные\n'
                'Внутри: ГОД/МЕСЯЦ/ДАТА_ВРЕМЯ_MSK_КОД\n'
                'npcore-data.tar.gz.enc — AES-256-GCM, manifest.json — контроль SHA-256.\n'
                'Ключ расшифровки хранится отдельно от Яндекс Диска и VPS.\n'
                'Восстановление: scripts/npcore_yandex_offsite.py --verify-remote ПУТЬ\n'
                'Никогда не удаляйте последнюю проверенную копию.\n'
            ).encode('utf-8')
            with tempfile.TemporaryDirectory(prefix='npcore-readme-', dir='/var/tmp') as temp:
                path = Path(temp) / guide_name
                path.write_bytes(guide)
                with path.open('rb') as stream:
                    await disk.upload(help_folder, guide_name, AsyncReader(stream), len(guide))
        for kind in KINDS:
            await ensure_dir(disk, ROOT + '/' + kind)
    print('FOLDERS_CREATED=4')


async def backup():
    key = key_read()
    if not Y.load_config():
        raise RuntimeError('Yandex Disk is not connected')
    now = datetime.now(TZ)
    rel, kind = position(now)
    with tempfile.TemporaryDirectory(prefix='npcore-yandex-', dir='/var/tmp') as temp:
        temp = Path(temp)
        snapshot = temp / 'data'
        snapshot.mkdir(mode=0o700)
        stats = snapshot_data(snapshot)
        archive_path = temp / 'npcore-data.tar.gz.enc'
        encrypted = encrypt_snapshot(snapshot, archive_path, key)
        raw_archive = temp / 'validation.tar.gz'
        checked_count = decrypt_and_verify(archive_path, key, raw_archive)
        if checked_count != stats['files']:
            raise RuntimeError('Archive file count does not match snapshot')
        raw_archive.unlink()
        manifest = {
            'schema': 1, 'product': 'NPCore', 'source': 'telegram_bot/Data',
            'created_msk': now.isoformat(), 'category': kind,
            'encrypted_archive': archive_path.name, 'sha256': encrypted['sha256'],
            'encrypted_bytes': encrypted['size'],
            'snapshot': stats,
            'key_fingerprint': hashlib.sha256(key).hexdigest()[:16],
            'excluded': ['Data/backups', 'symlinks', 'SQLite WAL/SHM files', 'temporary files'],
        }
        manifest_path = temp / 'manifest.json'
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
        print('SNAPSHOT_FILES=', stats['files'])
        print('SNAPSHOT_SQLITE=', stats['databases'])
        print('ENCRYPTED_MB=', round(encrypted['size'] / 1024**2, 2))
        await upload_bundle(rel, archive_path, manifest_path)
        write_status({'ok': True, 'ts': now.isoformat(), 'path': rel,
                      'sha256': encrypted['sha256'], 'files': stats['files'],
                      'encrypted_bytes': encrypted['size']})
        print('UPLOAD_VERIFIED=True')
        print('REMOTE_FOLDER=', 'Backups/' + rel)
        print('BACKUP=COMPLETE')


def restore_check(targz, destination, expected_count):
    """Restore into disposable scratch space, then validate JSON and SQLite."""
    root = destination.resolve()
    count = 0
    with tarfile.open(targz, 'r:gz') as archive:
        for item in archive:
            path = Path(item.name)
            if (item.name.startswith('/') or '..' in path.parts
                    or not (item.isfile() or item.isdir())
                    or path.parts[:2] != ('telegram_bot', 'Data')):
                raise RuntimeError('Archive contains an unsafe path or entry')
            target = destination.joinpath(*path.parts)
            if not target.resolve().is_relative_to(root):
                raise RuntimeError('Unsafe restore target')
            if item.isdir():
                target.mkdir(mode=0o700, parents=True, exist_ok=True)
            else:
                target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                with archive.extractfile(item) as source, target.open('xb') as output:
                    shutil.copyfileobj(source, output, 1024 * 1024)
                os.chmod(target, 0o600)
                count += 1
    if count != expected_count:
        raise RuntimeError('Restore count differs from snapshot manifest')
    data = destination / 'telegram_bot' / 'Data'
    json_ok, db_ok = 0, 0
    for path in data.rglob('*'):
        if not path.is_file():
            continue
        if path.suffix == '.json':
            with path.open(encoding='utf-8') as f:
                json.load(f)
            json_ok += 1
        if path.suffix.lower() in DB_EXT and _is_sqlite(path):
            with sqlite3.connect('file:' + quote(str(path), safe='/') + '?mode=ro', uri=True) as db:
                if db.execute('PRAGMA quick_check(1)').fetchone() != ('ok',):
                    raise RuntimeError('Restored SQLite failed quick_check')
            db_ok += 1
    print('RESTORED_FILES=', count)
    print('RESTORED_JSON_OK=', json_ok)
    print('RESTORED_SQLITE_OK=', db_ok)


async def verify_remote(rel):
    """Download remote ciphertext and manifest and test restoration in /var/tmp."""
    Y.relative(rel)
    if not rel.startswith(ROOT + '/'):
        raise RuntimeError('Only NPCore backup folders can be restored')
    key = key_read()
    token = Y.load_config()
    if not token:
        raise RuntimeError('Yandex Disk is not connected')
    async with Y.client() as http:
        disk = BackupDisk(token, http)
        with tempfile.TemporaryDirectory(prefix='npcore-restore-test-', dir='/var/tmp') as temp:
            temporary = Path(temp)
            for name in ('manifest.json', 'npcore-data.tar.gz.enc'):
                metadata, response = await disk.download(rel + '/' + name)
                target = temporary / name
                try:
                    with target.open('xb') as dst:
                        async for chunk in response.aiter_raw():
                            dst.write(chunk)
                finally:
                    await response.aclose()
                if target.stat().st_size != metadata.get('size') or digest(target) != metadata.get('sha256'):
                    raise RuntimeError('Downloaded copy differs from Yandex Disk metadata')
            manifest = json.loads((temporary / 'manifest.json').read_text(encoding='utf-8'))
            encrypted = temporary / 'npcore-data.tar.gz.enc'
            if (manifest.get('sha256') != digest(encrypted)
                    or manifest.get('key_fingerprint') != hashlib.sha256(key).hexdigest()[:16]):
                raise RuntimeError('Backup manifest or decryption key does not match')
            plain = temporary / 'restored.tar.gz'
            members = decrypt_and_verify(encrypted, key, plain)
            if members != manifest.get('snapshot', {}).get('files'):
                raise RuntimeError('Archive and manifest file counts differ')
            recovered = temporary / 'recovered'
            recovered.mkdir(mode=0o700)
            restore_check(plain, recovered, members)
    print('REMOTE_RESTORE_TEST=PASS')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--doctor', action='store_true', help='Read-only prerequisites and quota')
    mode.add_argument('--init-key', action='store_true', help='Create private 256-bit key, never print it')
    mode.add_argument('--init-folders', action='store_true', help='Create organized backup directories')
    mode.add_argument('--backup', action='store_true', help='Create, encrypt and upload a verified snapshot')
    mode.add_argument('--verify-remote', metavar='FOLDER', help='Download a remote backup and test restore safely')
    args = parser.parse_args()
    if args.init_key:
        init_key()
    elif args.doctor:
        asyncio.run(doctor())
    elif args.init_folders:
        asyncio.run(create_folders())
    elif args.verify_remote:
        asyncio.run(verify_remote(args.verify_remote))
    else:
        asyncio.run(backup())


if __name__ == '__main__':
    main()
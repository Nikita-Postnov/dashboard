"""Owner-only, verified file moves between local storage and Yandex app folder."""
from __future__ import annotations

import asyncio
import hashlib
import os
from pathlib import Path
import stat
import tempfile

import httpx
from fastapi import Request

import yandex_disk as Y

TRANSFER_LIMIT = 512 * 1024 * 1024
_transfer_lock = asyncio.Lock()


def _fingerprint(st):
    return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)


def _local_path(context, rel):
    """Reject symlink components before accessing a path inside the server store."""
    root = context["STORAGE_ROOT"]
    if root.is_symlink():
        raise Y.failure(400, "Ссылки в хранилище недоступны для переноса")
    target = root
    for component in rel.split("/"):
        if component:
            target = target / component
            if target.is_symlink():
                raise Y.failure(400, "Ссылки в хранилище недоступны для переноса")
    context["_storage_resolve"](rel)
    return target


def _file_hash(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _metadata(meta):
    try:
        size, sha = meta["size"], meta["sha256"]
        if isinstance(size, int) and not isinstance(size, bool) and size > TRANSFER_LIMIT:
            raise Y.failure(413, "Перенос файлов больше 512 МБ пока недоступен")
        if (not isinstance(size, int) or isinstance(size, bool) or size < 0
                or not isinstance(sha, str)
                or len(sha) != 64 or any(c not in "0123456789abcdef" for c in sha)):
            raise ValueError()
        return size, sha
    except (ValueError, KeyError, TypeError):
        raise Y.failure(502, "Яндекс Диск не подтвердил размер и SHA-256 файла") from None


def _partial(name, destination, dest_path, detail):
    return {"ok": True, "moved": False, "copied": True, "name": name,
            "destination": destination, "dest_path": dest_path,
            "warning": "Копия проверена; удаление исходника не подтверждено: " + detail}


class _Reader:
    def __init__(self, stream):
        self.stream = stream

    async def read(self, count):
        return await asyncio.to_thread(self.stream.read, count)


async def _server_to_disk(context, disk, rel, dest_path):
    source = _local_path(context, rel)
    if source.is_symlink() or not source.is_file():
        raise Y.failure(404, "Исходный файл не найден")
    descriptor = None
    try:
        descriptor = os.open(source, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        with os.fdopen(descriptor, "rb") as stream:
            descriptor = None
            initial = os.fstat(stream.fileno())
            if not stat.S_ISREG(initial.st_mode):
                raise Y.failure(400, "Выберите обычный файл")
            if initial.st_size > TRANSFER_LIMIT:
                raise Y.failure(413, "Перенос файлов больше 512 МБ пока недоступен")
            outcome = await disk.upload(dest_path, source.name, _Reader(stream), initial.st_size)
            same_handle = _fingerprint(os.fstat(stream.fileno())) == _fingerprint(initial)
        chosen = outcome["name"]
        target_path = (dest_path + "/" if dest_path else "") + chosen
        # Verify the published remote object independently of the upload receipt.
        remote = await disk.api("GET", "/resources", path=disk.path(target_path))
        remote_size, remote_sha = _metadata(remote)
        unchanged = False
        try:
            unchanged = (same_handle and not source.is_symlink()
                         and _fingerprint(source.stat()) == _fingerprint(initial)
                         and remote_size == initial.st_size
                         and await asyncio.to_thread(_file_hash, source) == remote_sha
                         and _fingerprint(source.stat()) == _fingerprint(initial))
        except OSError:
            unchanged = False
        if not unchanged:
            return _partial(chosen, "yandex", target_path, "файл на сервере изменился во время переноса")
        try:
            source.unlink()
        except OSError:
            return _partial(chosen, "yandex", target_path, "не удалось удалить файл на сервере")
        return {"ok": True, "moved": True, "copied": True, "name": chosen,
                "destination": "yandex", "dest_path": target_path}
    except OSError:
        raise Y.failure(503, "Не удалось прочитать файл на сервере") from None
    finally:
        if descriptor is not None:
            os.close(descriptor)


async def _disk_to_server(context, disk, rel, dest_path):
    if not dest_path:
        context["STORAGE_ROOT"].mkdir(parents=True, exist_ok=True)
    parent = _local_path(context, dest_path)
    if not parent.is_dir():
        raise Y.failure(404, "Папка на сервере не найдена")
    remote, response = await disk.download(rel)
    temporary = None
    try:
        if remote.get("type") != "file":
            raise Y.failure(400, "Выберите файл")
        size, digest_expected = _metadata(remote)
        if size > context["_storage_free_for_upload"]():
            raise Y.failure(507, "Недостаточно свободного места на сервере с учётом резерва")
        name = Y.relative(rel.rsplit("/", 1)[-1], single=True)
        fd, temporary = tempfile.mkstemp(prefix=".npcore-move-", dir=parent)
        digest = hashlib.sha256()
        count = 0
        with os.fdopen(fd, "wb") as stream:
            try:
                async for chunk in response.aiter_raw():
                    count += len(chunk)
                    if count > size or count > TRANSFER_LIMIT:
                        raise Y.failure(502, "Размер скачанного файла не совпадает с исходным")
                    digest.update(chunk)
                    await asyncio.to_thread(stream.write, chunk)
            except httpx.HTTPError:
                raise Y.failure(503, "Не удалось скачать файл с Яндекс Диска") from None
            stream.flush()
            os.fsync(stream.fileno())
        if count != size or digest.hexdigest() != digest_expected:
            raise Y.failure(502, "SHA-256 скачанного файла не совпадает с исходным")
        # The remote file must still be the one we downloaded.
        current = await disk.api("GET", "/resources", path=disk.path(rel))
        if current.get("type") != "file" or _metadata(current) != (size, digest_expected):
            raise Y.failure(409, "Исходный файл на Яндекс Диске изменился")
        if (remote.get("resource_id") and current.get("resource_id")
                and remote["resource_id"] != current["resource_id"]):
            raise Y.failure(409, "Исходный файл на Яндекс Диске был заменён")
        stem, ext = os.path.splitext(name)
        chosen = None
        for index in range(100):
            candidate = name if index == 0 else stem + " (" + str(index) + ")" + ext
            Y.relative(candidate, single=True)
            path = _local_path(context, (dest_path + "/" if dest_path else "") + candidate)
            try:
                # Hardlink makes publication atomic and refuses to overwrite existing files.
                os.link(temporary, path, follow_symlinks=False)
                chosen = candidate
                break
            except FileExistsError:
                continue
        if chosen is None:
            raise Y.failure(409, "Слишком много файлов с одинаковым именем")
        # The filename itself must be durable before removing the cloud source.
        directory_fd = os.open(parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
        target_path = (dest_path + "/" if dest_path else "") + chosen
        try:
            await disk.api("DELETE", "/resources", path=disk.path(rel), permanently="false")
        except Exception:
            return _partial(chosen, "server", target_path, "не удалось подтвердить удаление на Яндекс Диске")
        return {"ok": True, "moved": True, "copied": True, "name": chosen,
                "destination": "server", "dest_path": target_path}
    finally:
        await response.aclose()
        if temporary:
            Path(temporary).unlink(missing_ok=True)


def register(app, context):
    @app.post("/api/storage/transfer")
    async def transfer(request: Request):
        context["_require_owner"](request)
        try:
            body = await request.json()
            source, destination = body["source"], body["destination"]
            rel, dest_path = Y.relative(body["path"]), Y.relative(body["dest_path"])
        except (KeyError, TypeError, AttributeError, ValueError):
            raise Y.failure(400, "Некорректные параметры переноса") from None
        if (source not in ("server", "yandex") or destination not in ("server", "yandex")
                or source == destination or not rel):
            raise Y.failure(400, "Выберите файл и другое хранилище")
        token = Y.load_config()
        if not token:
            raise Y.failure(503, "Яндекс Диск ещё не подключён на сервере")
        async with _transfer_lock:
            async with Y.client() as http:
                disk = Y.Disk(token, http)
                if source == "server":
                    return await _server_to_disk(context, disk, rel, dest_path)
                return await _disk_to_server(context, disk, rel, dest_path)

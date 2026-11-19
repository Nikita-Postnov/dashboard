"""Безопасный мост загрузки PNG из привязанного NP Screenshot в личный Диск.

Desktop token проверяется отдельно от initData. Любой файл попадает
исключительно в существующее хранилище владельца; гостевые устройства
не получают прав на загрузку и чтение снимков.
"""
from __future__ import annotations

import asyncio
import os
from pathlib import Path
import struct
import tempfile
import uuid

import yandex_disk as Y

from fastapi import File, HTTPException, Request, UploadFile
from PIL import Image, UnidentifiedImageError

import desk_link

_UPLOAD_MAX_BYTES = 15 * 1024 * 1024
_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_FOLDER = "Скриншоты/NP Screenshot"


def _png_header_ok(data: bytes) -> bool:
    """Проверяем PNG IHDR и ограничиваем декодируемую геометрию."""
    if len(data) < 33 or not data.startswith(_PNG_SIGNATURE):
        return False
    if data[12:16] != b"IHDR" or data[8:12] != b"\x00\x00\x00\r":
        return False
    width, height = struct.unpack(">II", data[16:24])
    if not (1 <= width <= 12000 and 1 <= height <= 40000):
        return False
    if width * height > 50_000_000:
        return False
    return (data[24] in (1, 2, 4, 8, 16) and
            data[25] in (0, 2, 3, 4, 6) and
            data[26] == 0 and data[27] == 0 and data[28] in (0, 1))


def register(app, ctx):
    """ctx содержит контекст dashboard: учётку владельца, Storage и Store."""
    from fastapi.responses import JSONResponse

    def owner_id(request: Request):
        value = request.headers.get("Authorization", "")
        token = value[7:] if value.startswith("Bearer ") else ""
        uid = desk_link.token_uid(
            desk_link.Store(
                Path(ctx["_NOTES_PATH"]).parent / "desk_link.db",
                legacy=Path(ctx["_NOTES_PATH"]).parent / "nicholas_desktop.db"),
            token, ctx["_gate_uid_ok"])
        if uid != ctx["_ADMIN_USER_ID"]:
            raise HTTPException(status_code=403,
                                detail="Загрузка снимков разрешена только владельцу")
        return uid

    @app.post("/api/desk/screenshots/upload")
    async def desktop_screenshot_upload(request: Request, file: UploadFile = File(...)):
        await asyncio.to_thread(owner_id, request)
        name = file.filename or ""
        if (not isinstance(name, str) or not name.lower().endswith(".png") or
                len(name) > 180):
            raise HTTPException(status_code=400, detail="Разрешены только PNG-файлы")
        temporary = None
        used = 0
        try:
            with tempfile.NamedTemporaryFile(
                    prefix=".np_upload_", suffix=".tmp", delete=False) as stream:
                temporary = Path(stream.name)
                header = await file.read(33)
                if not _png_header_ok(header):
                    raise HTTPException(status_code=400,
                                        detail="Некорректный PNG-файл")
                used = len(header)
                stream.write(header)
                while True:
                    chunk = await file.read(1024 * 1024)
                    if not chunk:
                        break
                    used += len(chunk)
                    if used > _UPLOAD_MAX_BYTES:
                        raise HTTPException(
                            status_code=413,
                            detail="Изображение слишком велико (максимум 15 МБ)")
                    stream.write(chunk)
                stream.flush()
                os.fsync(stream.fileno())
            try:
                with Image.open(temporary) as picture:
                    if picture.format != "PNG":
                        raise ValueError("not PNG")
                    picture.verify()
            except (UnidentifiedImageError, OSError, ValueError, SyntaxError,
                    Image.DecompressionBombError):
                raise HTTPException(
                    status_code=400, detail="PNG повреждён или неполный") from None

            token = Y.load_config()
            if not token:
                raise Y.failure(503, "Яндекс Диск ещё не подключён на сервере")
            class Reader:
                def __init__(self, path):
                    self.stream = open(path, "rb")

                async def read(self, count):
                    return await asyncio.to_thread(self.stream.read, count)

                def close(self):
                    self.stream.close()

            reader = Reader(temporary)
            try:
                async with Y.client() as http:
                    disk = Y.Disk(token, http)
                    await disk.locate()
                    target_folder = disk.path(_FOLDER)
                    folder_meta = await disk.api("GET", "/resources", path=target_folder)
                    if folder_meta.get("type") != "dir":
                        raise Y.failure(409, "Папка скриншотов на Яндекс Диске недоступна")
                    result = await disk.upload(_FOLDER, "NP_" + uuid.uuid4().hex + ".png",
                                               reader, used)
            finally:
                reader.close()
            entry = {
                "name": result["name"],
                "rel": _FOLDER + "/" + result["name"],
                "size": used,
                "preview": "image",
                "is_dir": False,
            }
            return {"ok": True, "entry": entry, "folder": _FOLDER,
                    "message": "Снимок сохранён на Яндекс Диске"}
        finally:
            await file.close()
            if temporary is not None:
                try:
                    temporary.unlink(missing_ok=True)
                except OSError:
                    pass

    @app.get("/api/desk/screenshots/list")
    async def desktop_screenshots_list(request: Request):
        await asyncio.to_thread(owner_id, request)
        token = Y.load_config()
        if not token:
            raise Y.failure(503, "Яндекс Диск ещё не подключён на сервере")
        async with Y.client() as http:
            disk = Y.Disk(token, http)
            await disk.locate()
            meta = await disk.optional_meta(disk.path(_FOLDER))
            if meta is None:
                return {"ok": True, "folder": _FOLDER, "files": []}
            if meta.get("type") != "dir":
                raise Y.failure(409, "Папка скриншотов на Яндекс Диске недоступна")
            files = []
            offset = 0
            while True:
                page = await disk.listing(_FOLDER, offset, lambda name, mime: "image" if mime.startswith("image/") else "file")
                files.extend(item for item in page["files"] if item["name"].lower().endswith(".png"))
                offset = page["next_offset"]
                if offset is None:
                    break
            files.sort(key=lambda item: item.get("modified") or item.get("created") or "", reverse=True)
            return {"ok": True, "folder": _FOLDER, "files": files[:40]}

"""Безопасный мост загрузки PNG из привязанного NP Screenshot в личный Диск.

Desktop token проверяется отдельно от initData. Любой файл попадает
исключительно в существующее хранилище владельца; гостевые устройства
не получают прав на загрузку и чтение снимков.
"""
from __future__ import annotations

import asyncio
import os
from pathlib import Path
import re
import struct
import tempfile
import uuid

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
        available = ctx["_storage_free_for_upload"]()
        if available < 1:
            raise HTTPException(status_code=507, detail="Нет свободного места")
        max_size = min(available, _UPLOAD_MAX_BYTES)
        folder = ctx["_storage_resolve"](_FOLDER)
        folder.mkdir(parents=True, exist_ok=True)

        # Имя генерируется сервером; клиент не управляет путём.
        destination = folder / ("NP_" + uuid.uuid4().hex + ".png")
        temporary = None
        used = 0
        try:
            with tempfile.NamedTemporaryFile(
                    prefix=".np_upload_", suffix=".tmp",
                    dir=str(folder), delete=False) as stream:
                temporary = Path(stream.name)
                header = await file.read(33)
                if not _png_header_ok(header):
                    raise HTTPException(status_code=400,
                                        detail="Некорректный PNG-файл")
                used = len(header)
                if used > max_size:
                    raise HTTPException(
                        status_code=413, detail="Недостаточно места для снимка")
                stream.write(header)
                while True:
                    chunk = await file.read(1024 * 1024)
                    if not chunk:
                        break
                    used += len(chunk)
                    if used > max_size:
                        raise HTTPException(
                            status_code=413,
                            detail="Изображение слишком велико (максимум 15 МБ)")
                    stream.write(chunk)
                stream.flush()
                os.fsync(stream.fileno())
            # Проверка не только IHDR, но и CRC/целостности реального PNG.
            # Никаких SVG, ZIP и повреждённых маскирующихся файлов.
            try:
                with Image.open(temporary) as picture:
                    if picture.format != "PNG":
                        raise ValueError("not PNG")
                    picture.verify()
            except (UnidentifiedImageError, OSError, ValueError, SyntaxError,
                    Image.DecompressionBombError):
                raise HTTPException(
                    status_code=400, detail="PNG повреждён или неполный") from None
            os.replace(temporary, destination)
            temporary = None
            entry = ctx["_storage_entry"](destination)
            return {"ok": True, "entry": entry, "folder": _FOLDER,
                    "message": "Снимок сохранён в личном Диске NPCore"}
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
        folder = ctx["_storage_resolve"](_FOLDER)
        if not folder.is_dir():
            return {"ok": True, "folder": _FOLDER, "files": []}
        paths = sorted((p for p in folder.iterdir()
                        if p.is_file() and p.suffix.lower() == ".png"),
                       key=lambda p: p.stat().st_mtime, reverse=True)[:40]
        return {"ok": True, "folder": _FOLDER,
                "files": [ctx["_storage_entry"](p) for p in paths]}

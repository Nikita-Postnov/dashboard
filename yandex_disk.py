"""Owner-only Yandex application-folder storage. OAuth stays on the VPS.

Run ``python3 yandex_disk.py --configure`` in a terminal, never in a heredoc.
"""
from __future__ import annotations

import argparse
import asyncio
import getpass
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import secrets
import stat
import tempfile
from urllib.parse import quote, urljoin, urlsplit

import httpx
from fastapi import HTTPException, Request, UploadFile, File
from fastapi.responses import JSONResponse, StreamingResponse

CONFIG_PATH = Path("/root/.config/npcore/yandex-disk.json")
API = "https://cloud-api.yandex.net/v1/disk"
ROOT = "app:"
LEGACY_ROOT = "app:/NPCore"
# Постнов Никита
# Предельный размер одного файла на Яндекс.Диске — 2 ГиБ.
UPLOAD_LIMIT = 2 * 1024 * 1024 * 1024
PAGE_SIZE = 100


def failure(status=503, message="Яндекс Диск недоступен. Попробую позже."):
    return HTTPException(status_code=status, detail=message)


def relative(value: str, *, single=False) -> str:
    if not isinstance(value, str) or len(value) > 4000:
        raise failure(400, "Некорректный путь")
    if value and (any(ord(c) < 32 or ord(c) == 127 for c in value)
                  or any(c in value for c in "\\:")
                  or any(p in ("", ".", "..") or len(p) > 255 for p in value.split("/"))
                  or (single and "/" in value)):
        raise failure(400, "Некорректное имя файла или папки")
    return value


def load_config():
    try:
        fd = os.open(CONFIG_PATH, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except FileNotFoundError:
        return None
    except OSError:
        raise failure(503, "Не удалось прочитать настройки Яндекс Диска") from None
    with os.fdopen(fd, "r", encoding="utf-8") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_size > 8192:
            raise failure(503, "Настройки Яндекс Диска должны быть обычным файлом с правами 600")
        try:
            data = json.load(stream)
        except (ValueError, UnicodeError):
            raise failure(503, "Не удалось прочитать настройки Яндекс Диска") from None
    token = data.get("token") if isinstance(data, dict) else None
    if not isinstance(token, str) or not token or len(token) > 4096 or any(c.isspace() or ord(c) < 32 for c in token):
        raise failure(503, "Некорректные настройки Яндекс Диска")
    return token


def media_url(url):
    """Signed upload/download links never become an arbitrary server-side proxy."""
    try:
        parsed = urlsplit(url)
        host = (parsed.hostname or "").lower()
        valid = (parsed.scheme == "https" and not parsed.username and not parsed.password
                 and parsed.port in (None, 443) and not parsed.fragment
                 and any(host.endswith("." + domain) for domain in ("yandex.net", "yandex.ru")))
    except (TypeError, ValueError):
        valid = False
    if not valid:
        raise failure(502, "Яндекс Диск вернул некорректную ссылку")
    return url


def client():
    # Avoid forwarding OAuth through an unrelated environment proxy.
    return httpx.AsyncClient(trust_env=False, follow_redirects=False,
                             timeout=httpx.Timeout(60, connect=15))


class Disk:
    def __init__(self, token, transport):
        self.token, self.http = token, transport
        self.root, self.located = ROOT, False

    def path(self, rel):
        rel = relative(rel)
        return self.root + "/Files" + ("/" + rel if rel else "")

    async def optional_meta(self, path, **params):
        try:
            return await self.api("GET", "/resources", path=path, **params)
        except HTTPException as exc:
            if exc.status_code == 404:
                return None
            raise

    async def locate(self):
        if self.located:
            return
        flat = await self.optional_meta(ROOT + "/Files")
        old = await self.optional_meta(LEGACY_ROOT + "/Files")
        if flat is not None and old is not None:
            raise failure(409, "Есть две папки Files. Сначала проверю их на Яндекс Диске; ничего не перезаписываю.")
        chosen = flat if flat is not None else old
        if chosen is not None and chosen.get("type") != "dir":
            raise failure(409, "Имя папки Files занято файлом")
        self.root = LEGACY_ROOT if old is not None else ROOT
        self.located = True

    async def staging(self):
        # An interrupted flatten may have moved staging before the data folder.
        if self.root == LEGACY_ROOT and await self.optional_meta(LEGACY_ROOT + "/.uploads") is not None:
            return LEGACY_ROOT + "/.uploads"
        return ROOT + "/.uploads"

    async def api(self, method, endpoint="", **params):
        try:
            response = await self.http.request(method, API + endpoint, params=params,
                                               headers={"Authorization": "OAuth " + self.token})
        except httpx.HTTPError:
            raise failure() from None
        status = response.status_code
        if status >= 300:
            messages = {401: "Нужно заново подключить Яндекс Диск на сервере",
                        403: "У приложения нет доступа к папке на Яндекс Диске",
                        404: "Файл или папка не найдены", 409: "Имя уже занято",
                        413: "Файл слишком большой", 429: "Яндекс Диск занят. Попробую позже.",
                        507: "На Яндекс Диске закончилось место"}
            raise failure(status if status in messages else 502, messages.get(status, "Ошибка Яндекс Диска"))
        try:
            result = response.json() if response.content else {}
        except ValueError:
            raise failure(502, "Некорректный ответ Яндекс Диска") from None
        if not isinstance(result, dict):
            raise failure(502, "Некорректный ответ Яндекс Диска")
        if status == 202:
            await self.operation(result.get("href", ""))
        return result

    async def operation(self, href):
        parsed = urlsplit(href)
        if (parsed.scheme != "https" or parsed.netloc != "cloud-api.yandex.net"
                or not parsed.path.startswith("/v1/disk/operations/") or parsed.query or parsed.fragment):
            raise failure(502, "Некорректный ответ Яндекс Диска")
        for _ in range(40):
            result = await self.api("GET", parsed.path[len("/v1/disk"):])
            if result.get("status") == "success":
                return
            if result.get("status") == "failed":
                raise failure(502, "Яндекс Диск не выполнил действие")
            await asyncio.sleep(.5)
        raise failure(504, "Яндекс Диск ещё выполняет действие. Проверю список перед повтором.")

    async def mkdir(self, path, exist_ok=False):
        try:
            await self.api("PUT", "/resources", path=path)
        except HTTPException as exc:
            if not exist_ok or exc.status_code != 409:
                raise
            meta = await self.api("GET", "/resources", path=path)
            if meta.get("type") != "dir":
                raise failure(409, "Имя папки уже занято файлом")

    async def prepare(self):
        await self.locate()
        for path in (self.path(""), await self.staging()):
            await self.mkdir(path, exist_ok=True)

    async def quota(self):
        info = await self.api("GET")
        try:
            total, used = int(info["total_space"]), int(info["used_space"])
        except (KeyError, TypeError, ValueError):
            raise failure(502, "Не удалось узнать свободное место") from None
        return {"ok": True, "connected": True, "disk_total": total, "disk_used": used,
                "free_for_upload": max(0, total - used), "upload_limit": UPLOAD_LIMIT}

    async def listing(self, rel, offset, preview):
        relative(rel)
        await self.locate()
        data = await self.api("GET", "/resources", path=self.path(rel), limit=PAGE_SIZE,
                              offset=offset, sort="name")
        if data.get("type") != "dir":
            raise failure(400, "Это не папка")
        embedded = data.get("_embedded", {})
        items = embedded.get("items", [])
        if not isinstance(items, list):
            raise failure(502, "Некорректный список файлов")
        dirs, files = [], []
        for item in items:
            name = relative(item.get("name", ""), single=True)
            if not name or item.get("type") not in ("dir", "file"):
                raise failure(502, "Некорректный список файлов")
            mime = item.get("mime_type") or mimetypes.guess_type(name)[0] or "application/octet-stream"
            entry = {"name": name, "rel": (rel + "/" if rel else "") + name,
                     "is_dir": item["type"] == "dir", "size": item.get("size", 0),
                     "mime": mime, "preview": preview(name, mime),
                     "created": item.get("created"),
                     "modified": item.get("modified")}
            (dirs if entry["is_dir"] else files).append(entry)
        total = embedded.get("total", offset + len(items))
        next_offset = offset + len(items) if items and offset + len(items) < total else None
        return {"ok": True, "path": rel, "dirs": dirs, "files": files,
                "offset": offset, "next_offset": next_offset}

    async def upload(self, rel, name, source, size):
        name = relative(name, single=True)
        if not name:
            raise failure(400, "Нет имени файла")
        relative(rel)
        quota = await self.quota()
        if size is None or size < 0 or size > min(UPLOAD_LIMIT, quota["free_for_upload"]):
            raise failure(413, "Недостаточно места или файл больше 2 ГБ")
        await self.locate()
        parent = await self.api("GET", "/resources", path=self.path(rel))
        if parent.get("type") != "dir":
            raise failure(400, "Папка для загрузки недоступна")
        # Unique staging name prevents a failed upload from replacing a real file.
        staging = await self.staging()
        await self.mkdir(staging, exist_ok=True)
        stage = staging + "/" + secrets.token_hex(20)
        digest, count = hashlib.sha256(), 0
        async def chunks():
            nonlocal count
            while True:
                chunk = await source.read(1024 * 1024)
                if not chunk:
                    break
                count += len(chunk)
                if count > size:
                    raise failure(413, "Размер файла изменился")
                digest.update(chunk)
                yield chunk
        try:
            link = await self.api("GET", "/resources/upload", path=stage, overwrite="false")
            try:
                response = await self.http.put(media_url(link.get("href")), content=chunks(),
                                               headers={"Content-Length": str(size)})
            except httpx.HTTPError:
                raise failure() from None
            if response.status_code not in (201, 202):
                raise failure(507 if response.status_code == 507 else 502, "Не удалось загрузить файл на Яндекс Диск")
            if count != size:
                raise failure(502, "Файл загрузился не полностью")
            verified = False
            for _ in range(20):
                try:
                    meta = await self.api("GET", "/resources", path=stage)
                except HTTPException as exc:
                    if exc.status_code != 404:
                        raise
                else:
                    if meta.get("size") == size and meta.get("sha256") == digest.hexdigest():
                        verified = True
                        break
                await asyncio.sleep(.5)
            if not verified:
                raise failure(502, "Не удалось проверить загруженный файл")
            # Preserve an existing file, including races between concurrent uploads.
            base, extension = os.path.splitext(name)
            for number in range(100):
                chosen = name if not number else base + " (" + str(number) + ")" + extension
                relative(chosen, single=True)
                target = self.path((rel + "/" if rel else "") + chosen)
                try:
                    await self.api("POST", "/resources/move", **{"from": stage, "path": target, "overwrite": "false"})
                except HTTPException as exc:
                    if exc.status_code == 409:
                        try:
                            await self.api("GET", "/resources", path=target)
                        except HTTPException as conflict:
                            if conflict.status_code == 404:
                                raise failure(409, "Папка изменилась. Обновлю список перед загрузкой.") from None
                            raise
                        else:
                            continue
                    # A lost acknowledgement must not trigger another copy.
                    if exc.status_code >= 500:
                        try:
                            final = await self.api("GET", "/resources", path=target)
                            missing = False
                            try:
                                await self.api("GET", "/resources", path=stage)
                            except HTTPException as absent:
                                missing = absent.status_code == 404
                            if missing and final.get("size") == size and final.get("sha256") == digest.hexdigest():
                                return {"ok": True, "name": chosen}
                        except HTTPException:
                            pass
                        raise failure(504, "Ответ о загрузке не пришёл. Проверю список перед повтором.") from None
                    raise
                return {"ok": True, "name": chosen}
            raise failure(409, "Слишком много файлов с таким именем")
        finally:
            try:
                await self.api("DELETE", "/resources", path=stage, permanently="true")
            except HTTPException:
                pass

    async def download(self, rel, range_header=None):
        relative(rel)
        if not rel:
            raise failure(400, "Нужно выбрать файл")
        await self.locate()
        path = self.path(rel)
        meta = await self.api("GET", "/resources", path=path)
        if meta.get("type") != "file":
            raise failure(400, "Это не файл")
        link = await self.api("GET", "/resources/download", path=path)
        url = media_url(link.get("href"))
        headers = {"Authorization": "OAuth " + self.token, "Accept-Encoding": "identity"}
        if range_header:
            import re
            if not re.fullmatch(r"bytes=(?:\d+-\d*|-\d+)", range_header):
                raise failure(416, "Некорректный диапазон файла")
            headers["Range"] = range_header
        for _ in range(4):
            try:
                response = await self.http.send(self.http.build_request("GET", url, headers=headers), stream=True)
            except httpx.HTTPError:
                raise failure() from None
            if response.status_code in (301, 302, 303, 307, 308):
                location = response.headers.get("location", "")
                await response.aclose()
                url = media_url(urljoin(url, location))
                continue
            if response.status_code not in (200, 206):
                status = response.status_code
                await response.aclose()
                raise failure(416 if status == 416 else 502, "Не удалось скачать файл")
            return meta, response
        raise failure(502, "Слишком много перенаправлений Яндекс Диска")


def register(app, context):
    def token(request):
        context["_require_owner"](request)
        value = load_config()
        if not value:
            raise failure(503, "Яндекс Диск ещё не подключён на сервере")
        return value

    @app.get("/api/storage/yandex/quota")
    async def quota(request: Request):
        context["_require_owner"](request)
        value = load_config()
        if not value:
            return JSONResponse({"ok": True, "connected": False}, headers={"Cache-Control": "no-store"})
        async with client() as http:
            result = await Disk(value, http).quota()
        return JSONResponse(result, headers={"Cache-Control": "no-store"})

    @app.get("/api/storage/yandex/list")
    async def listing(request: Request, path: str = "", offset: int = 0):
        value = token(request)
        relative(path)
        if offset < 0 or offset > 1000000:
            raise failure(400, "Некорректная страница")
        async with client() as http:
            result = await Disk(value, http).listing(path, offset, context["_storage_preview_kind"])
        return JSONResponse(result, headers={"Cache-Control": "no-store"})

    @app.post("/api/storage/yandex/mkdir")
    async def mkdir(request: Request):
        value = token(request)
        try:
            body = await request.json()
            parent, name = relative(body["path"]), relative(body["name"], single=True)
        except (ValueError, KeyError, TypeError):
            raise failure(400, "Нужно указать имя папки") from None
        if not name:
            raise failure(400, "Нужно указать имя папки")
        async with client() as http:
            disk = Disk(value, http)
            await disk.locate()
            await disk.mkdir(disk.path((parent + "/" if parent else "") + name))
        return {"ok": True}

    @app.post("/api/storage/yandex/upload")
    async def upload(request: Request, path: str = "", file: UploadFile = File(...)):
        value = token(request)
        relative(path)
        async with client() as http:
            return await Disk(value, http).upload(path, file.filename, file, file.size)

    @app.delete("/api/storage/yandex/delete")
    async def delete(request: Request, path: str):
        value = token(request)
        if not relative(path):
            raise failure(400, "Нельзя удалить корневую папку")
        async with client() as http:
            disk = Disk(value, http)
            await disk.locate()
            # Default deletion is reversible in Yandex Disk's trash.
            await disk.api("DELETE", "/resources", path=disk.path(path), permanently="false")
        return {"ok": True}

    @app.get("/api/storage/yandex/raw")
    async def raw(request: Request, path: str, download: int = 0):
        value = token(request)
        relative(path)
        http = client()
        try:
            meta, response = await Disk(value, http).download(path, request.headers.get("range"))
        except BaseException:
            await http.aclose()
            raise
        headers = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                   "Content-Security-Policy": "sandbox", "Referrer-Policy": "no-referrer"}
        for name in ("content-length", "content-range", "accept-ranges", "content-encoding"):
            if name in response.headers:
                headers[name] = response.headers[name]
        headers["Content-Disposition"] = ("attachment" if download else "inline") + "; filename*=UTF-8''" + quote(path.rsplit("/", 1)[-1], safe="")
        mime = mimetypes.guess_type(path)[0] or "application/octet-stream"
        async def content():
            try:
                async for chunk in response.aiter_raw():
                    yield chunk
            finally:
                await response.aclose()
                await http.aclose()
        from starlette.background import BackgroundTask
        async def close():
            await response.aclose()
            await http.aclose()
        return StreamingResponse(content(), media_type=mime, status_code=response.status_code,
                                 headers=headers, background=BackgroundTask(close))


async def flatten(token):
    """Move legacy directories on Disk itself, without copying or overwriting files.

    The CLI requires a stopped dashboard. Every step is resumable after failure.
    """
    async with client() as http:
        disk = Disk(token, http)
        old = await disk.optional_meta(LEGACY_ROOT, limit=100)
        if old is None:
            await disk.prepare()
            return False
        embedded = old.get("_embedded", {})
        items = embedded.get("items") if isinstance(embedded, dict) else None
        if (old.get("type") != "dir" or not isinstance(items, list)
                or any(not isinstance(item, dict) or not isinstance(item.get("name"), str) for item in items)
                or embedded.get("total") != len(items)):
            raise failure(409, "Не удалось проверить внутреннюю папку NPCore")
        names = [item.get("name") for item in items]
        if len(set(names)) != len(names) or any(name not in ("Files", ".uploads") for name in names):
            raise failure(409, "Внутри NPCore есть другие файлы или папки. Перенос остановлен, данные сохранены.")
        # Preflight the entire transfer, so an existing destination causes no changes.
        for item in items:
            if item.get("type") != "dir" or await disk.optional_meta(ROOT + "/" + item["name"]) is not None:
                raise failure(409, "Наверху уже есть " + item["name"] + ". Ничего не перезаписываю.")
        for name in (".uploads", "Files"):
            if name not in names:
                continue
            source, target = LEGACY_ROOT + "/" + name, ROOT + "/" + name
            meta = await disk.api("GET", "/resources", path=source)
            try:
                await disk.api("POST", "/resources/move", **{"from": source, "path": target, "overwrite": "false"})
            except HTTPException as exc:
                if exc.status_code < 500:
                    raise
                # Resolve a lost acknowledgement only with the same resource identity.
                moved = await disk.optional_meta(target)
                remaining = await disk.optional_meta(source)
                if (not meta.get("resource_id") or moved is None or remaining is not None
                        or moved.get("resource_id") != meta["resource_id"]):
                    raise failure(504, "Ответ о переносе не пришёл. Файлы не удалены; команду можно повторить.") from None
            final = await disk.optional_meta(target)
            if final is None or final.get("type") != "dir" or await disk.optional_meta(source) is not None:
                raise failure(502, "Не удалось подтвердить перенос папки. Данные не удалены.")
            if meta.get("resource_id") and final.get("resource_id") != meta["resource_id"]:
                raise failure(502, "Не удалось подтвердить целостность переноса папки")
        # Never delete a nonempty legacy folder, including unexpected concurrent writes.
        empty = await disk.api("GET", "/resources", path=LEGACY_ROOT, limit=1)
        content = empty.get("_embedded", {})
        if empty.get("type") != "dir" or content.get("total") != 0 or content.get("items") != []:
            raise failure(409, "Внутренняя NPCore ещё не пуста. Оставляю её и все файлы.")
        await disk.api("DELETE", "/resources", path=LEGACY_ROOT, permanently="false")
        if await disk.optional_meta(LEGACY_ROOT) is not None:
            raise failure(502, "Яндекс Диск ещё не убрал пустую папку NPCore")
        await disk.prepare()
        return True


async def check(token):
    """Exercise the exact app-folder upload, download and deletion permissions."""
    from starlette.datastructures import UploadFile as StarletteFile
    import io
    async with client() as http:
        disk = Disk(token, http)
        quota = await disk.quota()
        await disk.prepare()
        name = ".connection-check-" + secrets.token_hex(12) + ".txt"
        content = secrets.token_bytes(64)
        uploaded_name = None
        try:
            result = await disk.upload("", name, StarletteFile(io.BytesIO(content), size=len(content), filename=name), len(content))
            uploaded_name = result["name"]
            _, response = await disk.download(result["name"])
            try:
                saved = await response.aread()
                if saved != content:
                    raise failure(502, "Скачанный файл не совпадает с загруженным")
            finally:
                await response.aclose()
        finally:
            if uploaded_name:
                await disk.api("DELETE", "/resources", path=disk.path(uploaded_name), permanently="true")
        return quota


def save_config(token):
    CONFIG_PATH.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if CONFIG_PATH.parent.is_symlink():
        raise failure(503, "Папка настроек не должна быть ссылкой")
    os.chmod(CONFIG_PATH.parent, 0o700)
    fd, temporary = tempfile.mkstemp(prefix=".yandex-", dir=CONFIG_PATH.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump({"token": token}, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, CONFIG_PATH)
    finally:
        Path(temporary).unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description="Подключение папки NPCore на Яндекс Диске")
    options = parser.add_mutually_exclusive_group(required=True)
    options.add_argument("--configure", action="store_true")
    options.add_argument("--check", action="store_true")
    options.add_argument("--flatten", action="store_true", help="Убрать второй уровень NPCore, сохранив файлы")
    args = parser.parse_args()
    try:
        if args.flatten:
            import subprocess
            try:
                service = subprocess.run(["systemctl", "is-active", "dashboard"], capture_output=True,
                                         text=True, timeout=10)
            except (OSError, subprocess.TimeoutExpired):
                raise failure(409, "Не удалось проверить dashboard. Сначала останови сервис.") from None
            if service.stdout.strip() not in ("inactive", "failed"):
                raise failure(409, "Сначала останови dashboard: systemctl stop dashboard")
        if args.configure:
            if not os.isatty(0):
                raise failure(400, "Запусти --configure отдельно в интерактивном терминале")
            token = getpass.getpass("OAuth-токен Яндекс Диска (ввод скрыт): ").strip()
            if not token or len(token) > 4096 or any(c.isspace() or ord(c) < 32 for c in token):
                raise failure(400, "Некорректный токен")
        else:
            token = load_config()
            if not token:
                raise failure(400, "Сначала запусти python3 yandex_disk.py --configure")
        if args.flatten:
            moved = asyncio.run(flatten(token))
            print("Лишняя NPCore убрана. Файлы: Приложения → NPCore → Files." if moved
                  else "Уже используется путь Приложения → NPCore → Files.")
            return 0
        quota = asyncio.run(check(token))
        if args.configure:
            save_config(token)
        print("Яндекс Диск подключён. Загрузка, скачивание и удаление проверены.")
        print("Свободно: %.2f ГБ из %.2f ГБ" % (quota["free_for_upload"] / 1024**3, quota["disk_total"] / 1024**3))
    except (HTTPException, OSError) as exc:
        print("Ошибка: " + (str(exc.detail) if isinstance(exc, HTTPException) else "Не удалось сохранить настройки"))
        return 1
    except KeyboardInterrupt:
        print("Подключение отменено")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

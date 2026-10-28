"""Выдача актуального Nicholas.py владельцу через защищённый десктопный API NPCore."""
from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path
import threading
import time
import urllib.error
import urllib.request

from fastapi import HTTPException

GITHUB_CONTENTS_URL = (
    "https://api.github.com/repos/Nikita-Postnov/Nicholas/contents/Nicholas.py?ref=main"
)
TOKEN_FILE = Path("/root/.config/npcore/nicholas_github_token")
MAX_RESPONSE_BYTES = 2_000_000
MAX_SOURCE_BYTES = 1_250_000
_CACHE_SECONDS = 90
_lock = threading.Lock()
_cached_at = 0.0
_cached = None


def _read_server_token() -> str:
    file = Path(os.environ.get("NPCORE_NICHOLAS_GITHUB_TOKEN_FILE") or TOKEN_FILE)
    try:
        if not file.is_file():
            raise OSError("token not found")
        if os.name != "nt" and (file.stat().st_mode & 0o077):
            raise OSError("token file permissions must be 0600")
        token = file.read_text(encoding="utf-8").strip()
        if not token or any(c.isspace() for c in token):
            raise ValueError("invalid token")
        return token
    except (OSError, ValueError):
        raise HTTPException(status_code=503, detail="Источник обновлений Nicholas ещё не настроен на сервере")


def _git_blob_sha(content: bytes) -> str:
    return hashlib.sha1(b"blob " + str(len(content)).encode("ascii") + b"\0" + content).hexdigest()


def _parse_release(raw: bytes) -> dict:
    try:
        info = json.loads(raw.decode("utf-8"))
        encoded = info["content"]
        if info.get("encoding") != "base64" or not isinstance(encoded, str):
            raise ValueError("unexpected encoding")
        source = base64.b64decode(encoded, validate=False)
        if not 100_000 <= len(source) <= MAX_SOURCE_BYTES:
            raise ValueError("source size out of range")
        if _git_blob_sha(source) != info["sha"]:
            raise ValueError("blob digest mismatch")
        decoded = source.decode("utf-8-sig")
        if ('APP_NAME = "Nicholas"' not in decoded or
                "class NicholasApp(QObject):" not in decoded or
                'if __name__ == "__main__":' not in decoded):
            raise ValueError("unexpected Python file")
        compile(decoded, "Nicholas.py", "exec")
        return {"ok": True, "encoding": "base64", "sha": info["sha"],
                "content": base64.b64encode(source).decode("ascii")}
    except (ValueError, KeyError, TypeError, SyntaxError, UnicodeError):
        raise HTTPException(status_code=502, detail="GitHub вернул некорректный Nicholas.py")


def fetch_nicholas_release() -> dict:
    global _cached_at, _cached
    with _lock:
        if _cached is not None and time.monotonic() - _cached_at < _CACHE_SECONDS:
            return _cached
        token = _read_server_token()
        request = urllib.request.Request(
            GITHUB_CONTENTS_URL,
            headers={
                "Authorization": "Bearer " + token,
                "Accept": "application/vnd.github+json",
                "User-Agent": "NPCore-Nicholas-Updater",
                "X-GitHub-Api-Version": "2022-11-28",
            },
            method="GET",
        )
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                payload = response.read(MAX_RESPONSE_BYTES + 1)
            if len(payload) > MAX_RESPONSE_BYTES:
                raise HTTPException(status_code=502, detail="Слишком большой ответ GitHub")
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 403, 404):
                raise HTTPException(status_code=503, detail="Доступ сервера к приватному Nicholas не настроен") from exc
            raise HTTPException(status_code=502, detail="Ошибка загрузки Nicholas из GitHub") from exc
        except (OSError, TimeoutError, urllib.error.URLError) as exc:
            raise HTTPException(status_code=502, detail="GitHub временно недоступен") from exc
        _cached = _parse_release(payload)
        _cached_at = time.monotonic()
        return _cached

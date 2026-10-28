"""Выдача актуального Nicholas.py через уже настроенный SSH-доступ NPCore к GitHub."""
from __future__ import annotations

import base64
import hashlib
from pathlib import Path
import os
import subprocess
import tempfile
import threading
import time

from fastapi import HTTPException

#НП: Адрес репозитория и ветка фиксированы на сервере, клиент не выбирает источник.
NICHOLAS_SSH_REPO = "git@github.com:Nikita-Postnov/Nicholas.git"
MAX_SOURCE_BYTES = 1_250_000
_CACHE_SECONDS = 90
_lock = threading.Lock()
_cached_at = 0.0
_cached = None


def _git_blob_sha(content: bytes) -> str:
    return hashlib.sha1(b"blob " + str(len(content)).encode("ascii") + b"\0" + content).hexdigest()


def _release_from_source(source: bytes) -> dict:
    try:
        if not 100_000 <= len(source) <= MAX_SOURCE_BYTES:
            raise ValueError("Unexpected source size")
        decoded = source.decode("utf-8-sig")
        if ('APP_NAME = "Nicholas"' not in decoded or
                "class NicholasApp(QObject):" not in decoded or
                'if __name__ == "__main__":' not in decoded):
            raise ValueError("Unexpected Python module")
        compile(decoded, "Nicholas.py", "exec")
        return {
            "ok": True,
            "encoding": "base64",
            "sha": _git_blob_sha(source),
            "content": base64.b64encode(source).decode("ascii"),
        }
    except (ValueError, SyntaxError, UnicodeError) as exc:
        raise HTTPException(status_code=502, detail="GitHub вернул некорректный Nicholas.py") from exc


def _fetch_release_via_ssh() -> dict:
    #НП: Используется только существующий SSH-ключ VPS; токенов, gh и CLI на клиенте нет.
    environment = os.environ.copy()
    environment["GIT_TERMINAL_PROMPT"] = "0"
    environment["GIT_SSH_COMMAND"] = (
        "ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8"
    )
    with tempfile.TemporaryDirectory(prefix="npcore-nicholas-update-") as temp:
        checkout = Path(temp) / "repo"
        command = [
            "git", "-c", "core.hooksPath=/dev/null",
            "clone", "--quiet", "--depth", "1", "--single-branch", "--no-tags",
            "--branch", "main", NICHOLAS_SSH_REPO, str(checkout),
        ]
        try:
            result = subprocess.run(
                command, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                timeout=40, env=environment, check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise HTTPException(
                status_code=503, detail="Не удалось подключиться к приватному Nicholas по SSH"
            ) from exc
        if result.returncode != 0:
            raise HTTPException(
                status_code=503, detail="Нет доступа VPS к приватному Nicholas по SSH"
            )
        target = checkout / "Nicholas.py"
        try:
            if target.is_symlink() or not target.is_file():
                raise ValueError("Invalid Nicholas.py")
            with target.open("rb") as f:
                source = f.read(MAX_SOURCE_BYTES + 1)
        except (OSError, ValueError) as exc:
            raise HTTPException(
                status_code=502, detail="Не удалось прочитать Nicholas.py из GitHub"
            ) from exc
        return _release_from_source(source)


def fetch_nicholas_release() -> dict:
    global _cached_at, _cached
    with _lock:
        if _cached is not None and time.monotonic() - _cached_at < _CACHE_SECONDS:
            return _cached
        release = _fetch_release_via_ssh()
        _cached = release
        _cached_at = time.monotonic()
        return release

import fcntl
import json
import os
import shutil
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path


BASE = Path("/root/npcore-stt-lab")
PYTHON = BASE / "venv-ready/bin/python"
MODEL = BASE / "models/vosk-model-small-ru-0.22"
WORKER = Path(__file__).resolve()
EXTENSIONS = {"wav", "webm", "ogg", "mp3", "mp4", "m4a", "flac", "aac"}
MAX_BYTES = 8 * 1024 * 1024
MAX_SECONDS = 45


def _error(code):
    messages = {
        "local_audio": "Локальное распознавание не приняло аудиозапись",
        "local_empty": "Локальный Vosk не распознал речь",
        "local_busy": "Локальное распознавание занято другим запросом",
        "local_missing": "Локальное распознавание Vosk не настроено",
        "local_timeout": "Локальное распознавание превысило время ожидания",
        "local_unavailable": "Локальное распознавание временно недоступно",
    }
    return {"ok": False, "code": code, "error": messages[code]}


def transcribe(raw, filename):
    if not isinstance(raw, bytes) or not raw or len(raw) > MAX_BYTES:
        return _error("local_audio")
    extension = str(filename).rsplit(".", 1)[-1].lower()
    if extension not in EXTENSIONS:
        return _error("local_audio")
    if not PYTHON.is_file() or not (MODEL / "am/final.mdl").is_file():
        return _error("local_missing")
    if not shutil.which("systemd-run"):
        return _error("local_missing")
    try:
        with (BASE / ".vosk-stt.lock").open("a+b") as lock:
            try:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return _error("local_busy")
            with tempfile.TemporaryDirectory(prefix="vosk-", dir=BASE) as directory:
                path = Path(directory) / ("audio." + extension)
                path.write_bytes(raw)
                command = [
                    "systemd-run", "--quiet", "--wait", "--pipe", "--collect",
                    "--unit=npcore-vosk-" + uuid.uuid4().hex[:12],
                    "-p", "MemoryMax=650M",
                    "-p", "CPUQuota=70%",
                    "-p", "RuntimeMaxSec=75s",
                    str(PYTHON), str(WORKER), "--worker", str(path),
                ]
                result = subprocess.run(
                    command,
                    capture_output=True,
                    text=True,
                    timeout=85,
                    check=False,
                )
            if result.returncode != 0:
                return _error("local_unavailable")
            try:
                output = json.loads(result.stdout.strip())
            except (ValueError, TypeError):
                return _error("local_unavailable")
            if not isinstance(output, dict) or not isinstance(output.get("ok"), bool):
                return _error("local_unavailable")
            if output["ok"]:
                text = output.get("text")
                if not isinstance(text, str) or not text.strip():
                    return _error("local_empty")
                return {"ok": True, "text": text.strip(), "provider": "vosk"}
            code = output.get("code")
            return _error(code if code in {
                "local_audio", "local_empty", "local_timeout", "local_unavailable"
            } else "local_unavailable")
    except subprocess.TimeoutExpired:
        return _error("local_timeout")
    except (OSError, ValueError):
        return _error("local_unavailable")


def _worker(audio_path):
    decoded = subprocess.run(
        [
            "/usr/bin/ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
            "-threads", "1", "-i", str(audio_path), "-map", "0:a:0",
            "-ac", "1", "-ar", "16000", "-f", "s16le",
            "-t", str(MAX_SECONDS + 1), "pipe:1",
        ],
        capture_output=True,
        timeout=30,
        check=False,
    )
    if decoded.returncode != 0:
        return _error("local_audio")
    pcm = decoded.stdout
    if len(pcm) > MAX_SECONDS * 16000 * 2:
        return _error("local_audio")
    if len(pcm) < 16000:
        return _error("local_empty")
    from vosk import KaldiRecognizer, Model, SetLogLevel

    SetLogLevel(-1)
    model = Model(str(MODEL))
    recognizer = KaldiRecognizer(model, 16000)
    phrases = []
    for offset in range(0, len(pcm), 8000):
        if recognizer.AcceptWaveform(pcm[offset:offset + 8000]):
            data = json.loads(recognizer.Result())
            fragment = data.get("text", "")
            if isinstance(fragment, str) and fragment.strip():
                phrases.append(fragment.strip())
    last = json.loads(recognizer.FinalResult()).get("text", "")
    if isinstance(last, str) and last.strip():
        phrases.append(last.strip())
    text = " ".join(phrases).strip()
    if not text:
        return _error("local_empty")
    return {"ok": True, "text": text, "provider": "vosk"}


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "--worker":
        raise SystemExit(2)
    try:
        answer = _worker(sys.argv[2])
    except subprocess.TimeoutExpired:
        answer = _error("local_timeout")
    except Exception:
        answer = _error("local_unavailable")
    print(json.dumps(answer, ensure_ascii=False, separators=(",", ":")), flush=True)

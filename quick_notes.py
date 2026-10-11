import hashlib
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import threading
import record_history
from contextlib import contextmanager
from datetime import datetime, timezone


class NoteConflict(ValueError):
    pass


class NoteStorageError(RuntimeError):
    pass


_APPEND_ACTION = r"(?:допиши(?:те)?|дописать|добавь(?:те)?|добавить)"
_APPEND_PATTERNS = [
    re.compile(r"^\s*" + _APPEND_ACTION + r"\s+(?:текст\s+)?в\s+заметку\s+(.+?)\s*:\s*([\s\S]*)$", re.I),
    re.compile(r"^\s*в\s+заметку\s+(.+?)\s+" + _APPEND_ACTION + r"\s*:\s*([\s\S]*)$", re.I),
]
_APPEND_PREFIX = re.compile(r"^\s*(?:" + _APPEND_ACTION + r"\s+(?:текст\s+)?в\s+заметку\b|в\s+заметку\b[\s\S]*?\b" + _APPEND_ACTION + r"\b)", re.I)
_WRITE_LOCK = threading.Lock()


def parse_command(text):
    for pattern in _APPEND_PATTERNS:
        match = pattern.fullmatch(text)
        if not match:
            continue
        target, addition = match.groups()
        addition = addition.strip()
        if not addition:
            raise ValueError("После двоеточия нужен текст, который дописать")
        number = re.fullmatch(r"(?:№|#|номер(?:ом)?|id\s*[:=]?)?\s*(\d+)", target.strip(), re.I)
        if number and int(number.group(1)) > 0:
            return {"note_id": int(number.group(1)), "text": addition}
        tag = re.fullmatch(r"с\s+тегом\s+(.+)", target.strip(), re.I)
        if tag:
            value = tag.group(1).strip().strip('«»"\'').lstrip("#").strip()
            if value:
                return {"tag": value, "text": addition}
        raise ValueError("Укажи номер заметки: «Допиши в заметку №123: текст»")
    if _APPEND_PREFIX.search(text):
        raise ValueError("Напиши «Допиши в заметку №123: текст» или выбери заметку по тегу")
    return None


def _read(path):
    try:
        raw = Path(path).read_bytes()
    except FileNotFoundError:
        return b"", []
    except OSError as failure:
        raise NoteStorageError("Не удалось прочитать заметки") from failure
    try:
        notes = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeError) as failure:
        raise NoteStorageError("Файл заметок повреждён; изменения не сохранены") from failure
    if not isinstance(notes, list):
        raise NoteStorageError("Неверный формат заметок; изменения не сохранены")
    return raw, notes


def version(note):
    payload = json.dumps(note, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _preview(note):
    tags = note.get("tags")
    return {
        "id": note["id"], "preview": str(note.get("text") or "")[:500],
        "tags": [tag for tag in tags if isinstance(tag, str)][:20] if isinstance(tags, list) else [],
        "version": version(note),
    }


def targets(path, uid, owned, note_id=None, tag=None):
    if (note_id is None) == (not tag):
        raise ValueError("Укажи номер заметки или тег")
    if note_id is not None and (type(note_id) is not int or note_id <= 0):
        raise ValueError("Нужен положительный номер заметки")
    wanted_tag = str(tag or "").strip().lstrip("#").casefold()
    if note_id is None and not wanted_tag:
        raise ValueError("Нужен тег")
    _, notes = _read(path)
    found = []
    for note in notes:
        if not owned(note, uid) or type(note.get("id")) is not int:
            continue
        if note_id is not None:
            matched = note["id"] == note_id
        else:
            tags = note.get("tags")
            matched = any(isinstance(value, str) and value.strip().lstrip("#").casefold() == wanted_tag
                          for value in (tags if isinstance(tags, list) else []))
        if matched:
            found.append(_preview(note))
    if note_id is not None and len(found) > 1:
        raise NoteConflict("Номер заметки дублируется в данных; нужен разбор записей")
    found.sort(key=lambda note: note["id"], reverse=True)
    return {"items": found[:100], "total": len(found)}


@contextmanager
def _locked(path):
    with _WRITE_LOCK:
        with open(str(path) + ".quick.lock", "a+b") as handle:
            if os.name == "nt":
                import msvcrt
                if os.fstat(handle.fileno()).st_size == 0:
                    handle.write(b"\0")
                    handle.flush()
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
                try:
                    yield
                finally:
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
                try:
                    yield
                finally:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _write(path, raw, notes):
    path = Path(path)
    record_history.prepare(path, raw, notes)
    metadata = path.stat()
    descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix=".quick-note-", suffix=".tmp")
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(notes, handle, ensure_ascii=False, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, stat.S_IMODE(metadata.st_mode))
        if hasattr(os, "chown"):
            os.chown(temporary, metadata.st_uid, metadata.st_gid)
        if path.read_bytes() != raw:
            raise NoteConflict("Заметки изменились во время сохранения. Обнови предпросмотр")
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def append(path, uid, owned, note_id, text, expected_version, request_id):
    if type(note_id) is not int or note_id <= 0:
        raise ValueError("Нужен положительный номер заметки")
    if not isinstance(text, str) or not text.strip() or len(text) > 3000:
        raise ValueError("Добавляемый текст: от 1 до 3000 символов")
    if not isinstance(expected_version, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_version):
        raise ValueError("Сначала проверь выбранную заметку")
    if not isinstance(request_id, str) or not re.fullmatch(r"[a-zA-Z0-9-]{16,64}", request_id):
        raise ValueError("Неверный идентификатор сохранения")
    addition = text.strip()
    addition_hash = hashlib.sha256(addition.encode("utf-8")).hexdigest()
    with _locked(path):
        raw, notes = _read(path)
        matches = [note for note in notes if owned(note, uid) and type(note.get("id")) is int and note["id"] == note_id]
        if not matches:
            return {"ok": False, "error": "Заметка не найдена или недоступна"}
        if len(matches) != 1:
            raise NoteConflict("Номер заметки дублируется в данных")
        note = matches[0]
        history = note.get("_quick_append_requests")
        history = [entry for entry in history if isinstance(entry, dict)] if isinstance(history, list) else []
        previous = next((entry for entry in history if entry.get("id") == request_id), None)
        if previous:
            if previous.get("text_hash") != addition_hash:
                raise NoteConflict("Этот запрос уже использован для другого текста")
            return {"ok": True, "id": note_id, "duplicate": True}
        if version(note) != expected_version:
            raise NoteConflict("Заметка изменилась после предпросмотра. Проверь её ещё раз")
        current = str(note.get("text") or "")
        note["text"] = current + ("\n" if current and not current.endswith("\n") else "") + addition
        note["edited_at"] = datetime.now(timezone.utc).isoformat()
        note["_quick_append_requests"] = (history + [{"id": request_id, "text_hash": addition_hash}])[-64:]
        _write(path, raw, notes)
        return {"ok": True, "id": note_id}

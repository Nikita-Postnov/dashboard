import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import tempfile
import time
import uuid

import quick_notes
import task_fields
import record_history


MAX_FILES = 10
MAX_BYTES = 20 * 1024 * 1024
MAX_TOTAL_BYTES = 50 * 1024 * 1024


def normalize(record):
    if not isinstance(record, dict) or record.get("type") not in ("note", "todo", "reminder"):
        raise ValueError("Вложения доступны для заметки, задачи или напоминания")
    request_id = record.get("request_id")
    if not isinstance(request_id, str) or not re.fullmatch(r"[a-zA-Z0-9-]{16,64}", request_id):
        raise ValueError("Неверный идентификатор сохранения")
    text = record.get("text", "")
    if not isinstance(text, str) or len(text) > 20000:
        raise ValueError("Текст должен быть строкой до 20000 символов")
    result = {"type": record["type"], "request_id": request_id, "text": text.strip()}
    if record["type"] == "note":
        tags = record.get("tags") or []
        if isinstance(tags, str):
            tags = [value.strip() for value in tags.split(",") if value.strip()]
        if not isinstance(tags, list) or len(tags) > 50 or any(not isinstance(value, str) or len(value) > 200 for value in tags):
            raise ValueError("Неверные теги")
        result["tags"] = tags
        collection = record.get("collection")
        if collection is not None and collection != "memes":
            raise ValueError("Неверная коллекция")
        if collection == "memes":
            result["collection"] = "memes"
    elif record["type"] == "todo":
        list_name = record.get("list") or "default"
        if not isinstance(list_name, str) or len(list_name) > 200:
            raise ValueError("Неверное имя списка")
        result["list"] = list_name.strip() or "default"
        result.update(task_fields.normalize(record, partial=True))
    else:
        # Multipart creation requires one or more validated files. The uploaded
        # photo/document can be the reminder's entire notification without text.
        when = record.get("datetime") or ""
        timestamp = record.get("at_ts")
        if not isinstance(when, str) or (timestamp is not None and type(timestamp) is not int):
            raise ValueError("Неверное время напоминания")
        result["datetime"] = when
        result["at_ts"] = timestamp
        # Include the linked source in the idempotency fingerprint. A retry
        # with a different link must not silently mutate an existing reminder.
        if record.get("link_to") is not None:
            if not isinstance(record["link_to"], dict):
                raise ValueError("Неверная связанная запись")
            result["link_to"] = record["link_to"]
    return result


def fingerprint(record, files):
    content = {key: value for key, value in record.items() if key != "request_id"}
    content["files"] = [{"name": file["name"], "mime": file["mime"], "size": len(file["raw"]),
                         "sha256": hashlib.sha256(file["raw"]).hexdigest()} for file in files]
    return quick_notes.version(content)


def _read(path, expected_type):
    try:
        raw = Path(path).read_bytes()
    except FileNotFoundError:
        return b"", expected_type()
    try:
        data = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeError) as failure:
        raise quick_notes.NoteStorageError("Хранилище повреждено; запись не создана") from failure
    if not isinstance(data, expected_type):
        raise quick_notes.NoteStorageError("Неверный формат хранилища; запись не создана")
    return raw, data


def _write(path, raw, data, *, removed_versions=None, restored=(), trash=None):
    path = Path(path)
    record_history.prepare(path, raw, data, removed_versions=removed_versions, restored=restored)
    metadata = path.stat() if path.exists() else None
    descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix=".attachment-create-", suffix=".tmp")
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, stat.S_IMODE(metadata.st_mode) if metadata else 0o600)
        if metadata and hasattr(os, "chown"):
            os.chown(temporary, metadata.st_uid, metadata.st_gid)
        current = path.read_bytes() if path.exists() else b""
        if current != raw:
            raise quick_notes.NoteConflict("Записи изменились во время сохранения; повтори запрос")
        tokens = []
        if trash is not None:
            import record_trash
            tokens = record_trash.capture_json(trash[0], path, raw, data, trash[1])
        try:
            os.replace(temporary, path)
        except OSError:
            if tokens:
                try:
                    record_trash.discard_unpublished(trash[0], tokens)
                except Exception:
                    pass
            raise
    finally:
        Path(temporary).unlink(missing_ok=True)


def _store_files(directory, files, created_at, written):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    attachments = []
    for file in files:
        attachment_id = uuid.uuid4().hex[:12]
        path = directory / (attachment_id + "_" + file["name"])
        with path.open("xb") as handle:
            written.append(path)
            handle.write(file["raw"])
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(path, 0o600)
        attachments.append({"id": attachment_id, "name": file["name"], "mime": file["mime"],
                            "size": len(file["raw"]), "uploaded_at": created_at})
    return attachments


def _retry(item, record, digest):
    previous = item.get("_attachment_create") or {}
    if previous.get("request_id") != record["request_id"]:
        return None
    if previous.get("hash") != digest:
        raise quick_notes.NoteConflict("Этот запрос уже сохранён с другими данными. Обнови список записей")
    return {"ok": True, "id": item["id"], "duplicate": True, "attachments": item.get("attachments") or []}


def create_json(path, attach_dir, uid, record, files, created_at, note_owned, next_note_id, todos_container, next_todo_id=None):
    digest = fingerprint(record, files)
    written = []
    directory = None
    committed = False
    try:
        with quick_notes._locked(path):
            raw, data = _read(path, list if record["type"] == "note" else dict)
            if record["type"] == "note":
                for item in data:
                    if note_owned(item, uid):
                        duplicate = _retry(item, record, digest)
                        if duplicate:
                            return duplicate
                record_id = next_note_id(data)
                item = {"id": record_id, "text": record["text"], "tags": record["tags"],
                        "pinned": False, "user_id": uid, "created_at": created_at}
                if record.get("collection") == "memes":
                    item["collection"] = "memes"
                data.append(item)
                directory = Path(attach_dir) / str(record_id)
            else:
                container = todos_container(data, uid)
                items = [item for values in container.values() if isinstance(values, list)
                         for item in values if isinstance(item, dict)]
                for item in items:
                    duplicate = _retry(item, record, digest)
                    if duplicate:
                        return dict(duplicate, list=record["list"])
                ids = [item.get("id", 0) for item in items]
                record_id = next_todo_id(ids) if next_todo_id else max(ids, default=0) + 1
                values = container.setdefault(record["list"], [])
                if not isinstance(values, list):
                    raise quick_notes.NoteStorageError("Неверный формат списка задач")
                item = {"id": record_id, "text": record["text"], "done": False, "created_at": created_at}
                values.append(item)
                directory = Path(attach_dir) / ("todo_" + str(record_id))
            item["record_uid"] = uuid.uuid4().hex
            if record["type"] == "todo":
                item.update(task_fields.normalize(record))
            item["attachments"] = _store_files(directory, files, created_at, written)
            item["_attachment_create"] = {"request_id": record["request_id"], "hash": digest}
            _write(path, raw, data)
            committed = True
            return {"ok": True, "id": record_id, "attachments": item["attachments"]}
    finally:
        if not committed:
            for path in written:
                path.unlink(missing_ok=True)
            if directory:
                try:
                    directory.rmdir()
                except OSError:
                    pass


def create_reminder(db_path, attach_dir, uid, record, files, created_at, chat_id, thread_id, next_ts):
    if not record["text"] and not files:
        raise ValueError("Укажи текст или прикрепи хотя бы один файл")
    digest = fingerprint(record, files)
    written = []
    directory = None
    committed = False
    connection = sqlite3.connect(db_path, timeout=10)
    try:
        connection.execute("BEGIN IMMEDIATE")
        connection.execute("CREATE TABLE IF NOT EXISTS miniapp_attachment_creates ("
                           "user_id INTEGER NOT NULL, request_id TEXT NOT NULL, payload_hash TEXT NOT NULL, "
                           "record_id INTEGER NOT NULL, PRIMARY KEY(user_id, request_id))")
        previous = connection.execute("SELECT payload_hash, record_id FROM miniapp_attachment_creates "
                                      "WHERE user_id=? AND request_id=?", (uid, record["request_id"])).fetchone()
        if previous:
            if previous[0] != digest:
                raise quick_notes.NoteConflict("Этот запрос уже сохранён с другими данными")
            row = connection.execute("SELECT attachments FROM reminders WHERE id=? AND user_id=?", (previous[1], uid)).fetchone()
            if row is None:
                raise quick_notes.NoteConflict("Созданное напоминание удалено; этот запрос нельзя повторить")
            return {"ok": True, "id": previous[1], "duplicate": True, "attachments": json.loads(row[0] or "[]")}
        if next_ts <= int(time.time()) or next_ts > int(time.time()) + 366 * 86400:
            raise ValueError("Время напоминания должно быть в будущем, не дальше года")
        cursor = connection.execute("INSERT INTO reminders (chat_id,user_id,thread_id,text,kind,next_run_utc_ts,"
                                    "enabled,created_at_utc_ts,source,attachments) VALUES (?,?,?,?,?,?,?,?,?,?)",
                                    (chat_id, uid, thread_id, record["text"], "once", next_ts, 1, int(time.time()), "tg", "[]"))
        record_id = cursor.lastrowid
        directory = Path(attach_dir) / ("rem_" + str(record_id))
        attachments = _store_files(directory, files, created_at, written)
        connection.execute("UPDATE reminders SET attachments=? WHERE id=?", (json.dumps(attachments, ensure_ascii=False), record_id))
        connection.execute("INSERT INTO miniapp_attachment_creates VALUES (?,?,?,?)", (uid, record["request_id"], digest, record_id))
        connection.commit()
        committed = True
        return {"ok": True, "id": record_id, "attachments": attachments}
    finally:
        connection.close()
        if not committed:
            for path in written:
                path.unlink(missing_ok=True)
            if directory:
                try:
                    directory.rmdir()
                except OSError:
                    pass


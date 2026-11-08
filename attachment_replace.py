"""#НП: Безопасная замена вложений без удаления самой записи."""
import json
from datetime import datetime
from pathlib import Path
import sqlite3
import re

from fastapi import File, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse

import quick_notes
import record_attachments


def failure(code, message):
    return JSONResponse(status_code=code, content={"ok": False, "error": message})


def old_attachment(atts, aid, expected_name, expected_size):
    #НП: Старая версия должна совпасть с ожидаемой клиентом перед записью.
    if not isinstance(atts, list):
        raise ValueError("Описание вложений повреждено")
    matches = [a for a in atts if isinstance(a, dict) and a.get("id") == aid]
    if not matches:
        raise LookupError("Вложение не найдено")
    if len(matches) != 1:
        raise ValueError("Повторяющиеся идентификаторы вложений")
    previous = matches[0]
    if previous.get("name") != expected_name or previous.get("size") != expected_size:
        raise RuntimeError("Вложение изменилось на другом устройстве")
    return previous


def validate_size(atts, aid, new_size):
    total = new_size
    for item in atts:
        if isinstance(item, dict) and item.get("id") != aid:
            size = item.get("size")
            if type(size) is not int or size < 0:
                raise ValueError("Некорректный размер вложения")
            total += size
    if total > record_attachments.MAX_TOTAL_BYTES:
        raise ValueError("Общий размер вложений записи больше 50 МБ")


def replace_metadata(atts, old_id, replacement):
    return [replacement if a.get("id") == old_id else a for a in atts]


def replace_json(kind, rid, aid, fileinfo, expected_name, expected_size, env):
    if kind == "note":
        path = env["_NOTES_PATH"]
        folder = Path(env["_attach_note_dir"](rid))
        expected_type = list
    else:
        path = env["_TODOS_PATH"]
        folder = Path(env["_attach_todo_dir"](rid))
        expected_type = dict
    saved = []
    committed = False
    try:
        with quick_notes._locked(path):
            raw, data = record_attachments._read(path, expected_type)
            if kind == "note":
                found = [n for n in data if isinstance(n, dict) and n.get("id") == rid
                         and env["_note_owned"](n, env["_cur_uid"]())]
                item = found[0] if len(found) == 1 else None
            else:
                item = env["_find_todo"](data, rid)
            if item is None:
                return failure(404, "Запись не найдена")
            atts = item.get("attachments") or []
            try:
                previous = old_attachment(atts, aid, expected_name, expected_size)
                validate_size(atts, aid, len(fileinfo["raw"]))
            except LookupError as exc:
                return failure(404, str(exc))
            except RuntimeError as exc:
                return failure(409, str(exc))
            except ValueError as exc:
                return failure(422, str(exc))
            old_path = folder / (aid + "_" + env["_safe_filename"](previous["name"]))
            if not old_path.is_file() or old_path.is_symlink():
                return failure(409, "Исходный файл отсутствует или недоступен")
            date = datetime.now(env["MSK"]).strftime("%Y-%m-%d %H:%M")
            new = record_attachments._store_files(folder, [fileinfo], date, saved)[0]
            item["attachments"] = replace_metadata(atts, aid, new)
            record_attachments._write(path, raw, data)
            committed = True
        #НП: Старый файл удаляем только после фиксации новой версии JSON.
        try:
            old_path.unlink()
        except OSError:
            pass
        return {"ok": True, "attachment": new, "replaced_id": aid}
    finally:
        if not committed:
            for filepath in saved:
                filepath.unlink(missing_ok=True)


def replace_reminder(rid, aid, fileinfo, expected_name, expected_size, env):
    folder = Path(env["_attach_rem_dir"](rid))
    saved = []
    committed = False
    database = sqlite3.connect(env["DB_PATH"], timeout=15)
    try:
        database.execute("BEGIN IMMEDIATE")
        row = database.execute(
            "SELECT attachments FROM reminders WHERE id=? AND user_id=?",
            (rid, env["_cur_uid"]())
        ).fetchone()
        if row is None:
            return failure(404, "Напоминание не найдено")
        try:
            atts = json.loads(row[0] or "[]")
            previous = old_attachment(atts, aid, expected_name, expected_size)
            validate_size(atts, aid, len(fileinfo["raw"]))
        except (ValueError, TypeError) as exc:
            return failure(422, str(exc))
        except LookupError as exc:
            return failure(404, str(exc))
        except RuntimeError as exc:
            return failure(409, str(exc))
        old_path = folder / (aid + "_" + env["_safe_filename"](previous["name"]))
        if not old_path.is_file() or old_path.is_symlink():
            return failure(409, "Исходный файл отсутствует или недоступен")
        date = datetime.now(env["MSK"]).strftime("%Y-%m-%d %H:%M")
        new = record_attachments._store_files(folder, [fileinfo], date, saved)[0]
        database.execute(
            "UPDATE reminders SET attachments=? WHERE id=? AND user_id=?",
            (json.dumps(replace_metadata(atts, aid, new), ensure_ascii=False),
             rid, env["_cur_uid"]())
        )
        database.commit()
        committed = True
        try:
            old_path.unlink()
        except OSError:
            pass
        return {"ok": True, "attachment": new, "replaced_id": aid}
    finally:
        if not committed:
            database.rollback()
            for filepath in saved:
                filepath.unlink(missing_ok=True)
        database.close()


def register(app, env):
    @app.post("/api/{kind}/{rid}/attach/{aid}/replace")
    async def replace(kind: str, rid: int, aid: str, request: Request,
                      file: UploadFile = File(...)):
        if kind not in ("notes", "todos", "reminders") or rid < 1:
            raise HTTPException(404, "Неизвестная запись")
        if not re.fullmatch(r"[a-zA-Z0-9_-]{8,64}", aid):
            return failure(422, "Неверный идентификатор вложения")
        expected_name = request.headers.get("X-NPCore-Attachment-Expected-Name")
        raw_size = request.headers.get("X-NPCore-Attachment-Expected-Size")
        if expected_name is None or raw_size is None or not raw_size.isdecimal():
            return failure(422, "Обнови вложения перед заменой")
        expected_size = int(raw_size)
        if expected_size < 0 or expected_size > record_attachments.MAX_BYTES:
            return failure(422, "Неверный размер существующего файла")
        data = await file.read(record_attachments.MAX_BYTES + 1)
        if not data or len(data) > record_attachments.MAX_BYTES:
            return failure(413, "Файл должен быть размером от 1 байта до 20 МБ")
        fileinfo = {
            "name": env["_safe_filename"](file.filename),
            "mime": file.content_type or "application/octet-stream",
            "raw": data,
        }
        kind = {"notes": "note", "todos": "todo", "reminders": "reminder"}[kind]
        if kind == "reminder":
            return replace_reminder(rid, aid, fileinfo, expected_name, expected_size, env)
        return replace_json(kind, rid, aid, fileinfo, expected_name, expected_size, env)

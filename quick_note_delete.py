"""QuickAdd single-note deletion and recovery, with durable independent file copies."""
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import time
import uuid

import quick_notes
import record_attachments
import record_history
import json_storage
import quick_operation_registry as registry

_KEY = secrets.token_bytes(32)
_TTL = 300
_RETENTION = 30 * 86400
_COMMAND = re.compile(r"(удали|восстанови)\s+заметку\s+№\s*([1-9][0-9]{0,14})", re.I)
_HEAD = re.compile(r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*(?:восстанови(?:ть|те)?|верни)\b[^\n]{0,100}\bзамет\w*", re.I)

def parse(text):
    clean = text.strip().rstrip(".!?").strip()
    match = _COMMAND.fullmatch(clean)
    if not match:
        if _HEAD.match(clean):
            raise ValueError("Укажи одну заметку: Восстанови заметку №42.")
        return None
    action = "delete" if match[1].casefold() == "удали" else "restore"
    registry.require_operation(action, "note", action)
    return {"action": action, "id": int(match[2])}

def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False).encode()).hexdigest()

def _sign(uid, body):
    return hmac.new(_KEY, _digest([uid, body]).encode(), hashlib.sha256).hexdigest()

def _root(service):
    return Path(service.path("note")).parent / ".quick-note-archive"

def _slot(service, uid, rid):
    return _root(service) / str(uid) / str(rid)

def _sync(path):
    json_storage._sync_directory(path)

def _mkdir(path):
    if not path.exists():
        _mkdir(path.parent)
        path.mkdir(mode=0o700, exist_ok=True)
        _sync(path.parent)
    if path.is_symlink() or not path.is_dir():
        raise ValueError("Некорректный каталог архива")

def _write_json(path, obj):
    temporary = path.parent / (".tmp-" + uuid.uuid4().hex)
    try:
        with temporary.open("x", encoding="utf-8") as f:
            os.fchmod(f.fileno(), 0o600)
            json.dump(obj, f, ensure_ascii=False, allow_nan=False)
            f.flush()
            os.fsync(f.fileno())
        os.replace(temporary, path)
        _sync(path.parent)
    finally:
        temporary.unlink(missing_ok=True)

def _read_json(path):
    with path.open(encoding="utf-8") as f:
        return json.load(f)

def _active(rows, rid):
    found = [n for _, n in rows if type(n.get("id")) is int and n["id"] == rid]
    if len(found) != 1 or found[0].get("collection") == "memes":
        raise ValueError("Заметка не найдена, недоступна или номер неоднозначен")
    return found[0]

def _names(item):
    files = item.get("attachments") or []
    if not isinstance(files, list):
        raise ValueError("Некорректный список вложений")
    names = []
    for f in files:
        if not isinstance(f, dict):
            raise ValueError("Некорректное вложение")
        aid, name = f.get("id"), f.get("name")
        if (not isinstance(aid, str) or not re.fullmatch(r"[a-zA-Z0-9-]{1,128}", aid)
                or not isinstance(name, str) or not name or name in (".", "..")
                or "/" in name or "\\" in name or "\0" in name):
            raise ValueError("Некорректное имя вложения")
        names.append(aid + "_" + name)
    if len(set(names)) != len(names):
        raise ValueError("Неоднозначные вложения")
    return names

def _hash_file(path):
    if path.is_symlink() or not stat.S_ISREG(path.stat().st_mode):
        raise ValueError("Вложение недоступно или не является обычным файлом")
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024*1024), b""):
            digest.update(chunk)
    return digest.hexdigest()

def _manifest(directory, names):
    if names and (directory.is_symlink() or not directory.is_dir()):
        raise ValueError("Каталог вложений недоступен")
    return {name: _hash_file(directory / name) for name in names}

def _copy_files(source, target, hashes):
    _mkdir(target)
    for name, digest in hashes.items():
        src, dest = source / name, target / name
        if _hash_file(src) != digest:
            raise ValueError("Вложение изменилось. Повтори предпросмотр.")
        with src.open("rb") as inp, dest.open("xb") as out:
            os.fchmod(out.fileno(), 0o600)
            shutil.copyfileobj(inp, out)
            out.flush()
            os.fsync(out.fileno())
        if _hash_file(dest) != digest:
            raise ValueError("Не удалось проверить копию вложения")
    _sync(target)

def _archived(service, uid, rid, data):
    slot = _slot(service, uid, rid)
    if not (slot / "archive.json").is_file():
        raise ValueError("Заметка в архиве не найдена")
    archive = _read_json(slot / "archive.json")
    item = archive["item"]
    if (archive["uid"] != uid or item["id"] != rid
            or not service.env["_note_owned"](item, uid)
            or item.get("collection") == "memes"):
        raise ValueError("Архив недоступен")
    if archive["deleted_at"] <= int(time.time()) - _RETENTION:
        raise ValueError("Срок восстановления истёк")
    if any(isinstance(n, dict) and n.get("id") == rid for n in data):
        raise ValueError("Исходный номер занят или удаление не завершилось")
    if _manifest(slot / "files", _names(item)) != archive["files"]:
        raise ValueError("Архив вложений повреждён")
    return archive

def preview(service, attach_dir, uid, command):
    action, rid = command["action"], command["id"]
    registry.require_operation(action, "note", action)
    with quick_notes._locked(service.path("note")):
        _, _, data, _, rows = service.read(uid, "note")
        if action == "delete":
            item = _active(rows, rid)
            hashes = _manifest(Path(attach_dir) / str(rid), _names(item))
            revision = _digest([item, hashes])
        else:
            archive = _archived(service, uid, rid, data)
            item = archive["item"]
            revision = _digest(archive)
    body = {"type":"note","action":action,"id":rid,"expected_revision":revision,
            "request_id":secrets.token_hex(16),"expires":int(time.time())+_TTL}
    body["signature"] = _sign(uid, body)
    label = str(item.get("text") or "(без текста)")
    lines = ["Заметка №"+str(rid)+": "+label[:500]+("…" if len(label)>500 else ""),
             "Вложений: "+str(len(_names(item)))]
    if action == "delete":
        title = "Подтверждение удаления заметки"
        lines += ["Текст, история, теги и вложения сохранятся в архиве.",
                  "В течение 30 дней: Восстанови заметку №"+str(rid)+"."]
    else:
        title = "Подтверждение восстановления заметки"
        lines += ["Заметка и вложения вернутся в список с прежним номером."]
    lines.append("Подтверждение действительно 5 минут.")
    return {"title":title,"section":"mutation","lines":lines,"count":len(lines),"change":body}

def apply(service, attach_dir, uid, body):
    if (type(body) is not dict or set(body)!={"type","action","id","expected_revision","request_id","expires","signature"}
            or body["type"]!="note" or body["action"] not in ("delete","restore")):
        raise ValueError("Некорректный запрос")
    action, rid = body["action"], body["id"]
    registry.require_operation(action,"note",action)
    if any(type(body[k]) is not int or not 0<body[k]<2**63 for k in ("id","expires")):
        raise ValueError("Некорректный номер или срок")
    for k,size in (("request_id",32),("signature",64),("expected_revision",64)):
        if type(body[k]) is not str or not re.fullmatch("[a-f0-9]{"+str(size)+"}",body[k]):
            raise ValueError("Нужен новый предпросмотр")
    if not hmac.compare_digest(body["signature"], _sign(uid,{k:v for k,v in body.items() if k!="signature"})):
        raise ValueError("Недействительный предпросмотр")
    with quick_notes._locked(service.path("note")):
        if body["expires"] <= int(time.time()):
            raise ValueError("Срок предпросмотра истёк")
        path, raw, data, _, rows = service.read(uid,"note")
        slot = _slot(service,uid,rid)
        receipt = _root(service)/str(uid)/"receipts"/(body["request_id"]+".json")
        if receipt.is_file():
            saved = _read_json(receipt)
            if saved["digest"] != _digest(body):
                raise ValueError("Конфликт запроса")
            return saved["result"]
        directory = Path(attach_dir)/str(rid)
        if action == "delete":
            item = _active(rows,rid)
            # Attachment directories are globally keyed by ID, not by owner.
            if sum(isinstance(n,dict) and n.get("id")==rid for n in data)!=1:
                raise ValueError("Номер заметки неоднозначен во всём хранилище")
            hashes = _manifest(directory,_names(item))
            if _digest([item,hashes])!=body["expected_revision"]:
                raise ValueError("Заметка или вложения изменились")
            if slot.exists():
                raise ValueError("Архив с этим номером уже существует. Нужна проверка.")
            _mkdir(slot.parent)
            temp = slot.parent/(".pending-"+uuid.uuid4().hex)
            try:
                _mkdir(temp)
                _copy_files(directory,temp/"files",hashes)
                _write_json(temp/"archive.json",{"uid":uid,"deleted_at":int(time.time()),"item":item,"files":hashes})
                os.rename(temp,slot)
                _sync(slot.parent)
            finally:
                if temp.exists():
                    shutil.rmtree(temp)
            # If this write fails, leave both the active record and the durable archive.
            data.remove(item)
            service.save(path,raw,data)
            result={"ok":True,"count":1,"deleted":1}
        else:
            archive = _archived(service,uid,rid,data)
            if _digest(archive)!=body["expected_revision"]:
                raise ValueError("Архив изменился")
            item = archive["item"]
            hashes = archive["files"]
            if hashes:
                _mkdir(directory)
            # Existing copies may remain after deletion or an interrupted restore.
            # Never overwrite a differing file or remove unrelated content.
            for name,digest in hashes.items():
                dest=directory/name
                if dest.exists():
                    if _hash_file(dest)!=digest:
                        raise ValueError("Конфликт файла вложения")
                else:
                    _copy_files(slot/"files",directory,{name:digest})
            item["record_uid"] = item.get("record_uid") or uuid.uuid4().hex
            item["_quick_restored_generation"] = uuid.uuid4().hex
            data.append(item)
            record_attachments._write(path,raw,data,restored=(item["record_uid"],))
            result={"ok":True,"count":1,"restored":1,"id":rid}
        _mkdir(receipt.parent)
        _write_json(receipt,{"digest":_digest(body),"result":result})
        if action=="restore":
            shutil.rmtree(slot)
            _sync(slot.parent)
        return result

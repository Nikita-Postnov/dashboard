"""Интеграционные тесты вложений заметок: upload/list/download/delete."""
import json, os, tempfile, sys, asyncio, shutil, sqlite3
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from audit_test_helpers import expire_trash, cleanup_after_grace


class FakeUpload:
    """Минимальный аналог FastAPI UploadFile для тестов."""
    def __init__(self, filename, content, content_type="application/octet-stream"):
        self.filename = filename
        self._content = content
        self.content_type = content_type
    async def read(self):
        return self._content


class Env:
    def __init__(self, notes):
        fd, self.notes_path = tempfile.mkstemp(suffix=".json"); os.close(fd)
        json.dump(notes, open(self.notes_path, "w", encoding="utf-8"), ensure_ascii=False)
        self._notes_saved = D._NOTES_PATH; D._NOTES_PATH = self.notes_path

        self.att_dir = tempfile.mkdtemp()
        self._att_saved = D._ATTACH_DIR; D._ATTACH_DIR = self.att_dir
        self._todos_saved, self._db_saved = D._TODOS_PATH, D.DB_PATH
        D._TODOS_PATH = os.path.join(self.att_dir, "todos.json")
        with open(D._TODOS_PATH, "w") as handle:
            json.dump({}, handle)
        D.DB_PATH = os.path.join(self.att_dir, "reminders.db")
        with sqlite3.connect(D.DB_PATH) as connection:
            connection.execute("CREATE TABLE reminders(id INTEGER PRIMARY KEY)")
        D._undo_by_uid.clear()

    def read_notes(self):
        return json.load(open(self.notes_path, encoding="utf-8"))

    def teardown(self):
        D._NOTES_PATH = self._notes_saved
        D._ATTACH_DIR = self._att_saved
        D._TODOS_PATH, D.DB_PATH = self._todos_saved, self._db_saved
        D._undo_by_uid.clear()
        try: os.unlink(self.notes_path)
        except OSError: pass
        shutil.rmtree(self.att_dir, ignore_errors=True)


def _up(note_id, fname, content, ct="text/plain"):
    return asyncio.run(D.api_note_attach(note_id, FakeUpload(fname, content, ct)))


def _del(note_id, att_id):
    return asyncio.run(D.api_note_attach_delete(note_id, att_id))


def test_upload_adds_metadata():
    e = Env([{"id": 1, "text": "заметка"}])
    try:
        r = _up(1, "doc.txt", b"hello world")
        assert r["ok"] is True
        att = r["attachment"]
        assert att["name"] == "doc.txt"
        assert att["size"] == 11
        # метаданные записаны в заметку
        note = e.read_notes()[0]
        assert len(note["attachments"]) == 1
        assert note["attachments"][0]["id"] == att["id"]
        # файл на диске
        path = os.path.join(e.att_dir, "1", att["id"] + "_doc.txt")
        assert os.path.exists(path)
        assert open(path, "rb").read() == b"hello world"
    finally:
        e.teardown()


def test_upload_multiple():
    e = Env([{"id": 5, "text": "многофайловая"}])
    try:
        _up(5, "a.txt", b"aaa")
        _up(5, "b.txt", b"bbbb")
        note = e.read_notes()[0]
        assert len(note["attachments"]) == 2
        names = {a["name"] for a in note["attachments"]}
        assert names == {"a.txt", "b.txt"}
    finally:
        e.teardown()


def test_upload_note_not_found():
    e = Env([{"id": 1, "text": "x"}])
    try:
        r = _up(999, "f.txt", b"data")
        assert r["ok"] is False
        assert "not found" in r["error"]
    finally:
        e.teardown()


def test_upload_empty_rejected():
    e = Env([{"id": 1, "text": "x"}])
    try:
        r = _up(1, "empty.txt", b"")
        assert r["ok"] is False
    finally:
        e.teardown()


def test_upload_too_large():
    e = Env([{"id": 1, "text": "x"}])
    try:
        big = b"x" * (D._ATTACH_MAX_BYTES + 1)
        r = _up(1, "big.bin", big)
        assert r["ok"] is False
        assert "large" in r["error"]
    finally:
        e.teardown()


def test_delete_removes_file_and_meta():
    e = Env([{"id": 2, "text": "удаляемая"}])
    try:
        att = _up(2, "gone.txt", b"bye")["attachment"]
        path = os.path.join(e.att_dir, "2", att["id"] + "_gone.txt")
        assert os.path.exists(path)
        r = _del(2, att["id"])
        assert r["ok"] is True
        assert not os.path.exists(path)
        note = e.read_notes()[0]
        assert note.get("attachments", []) == []
    finally:
        e.teardown()


def test_delete_missing_attachment():
    e = Env([{"id": 1, "text": "x"}])
    try:
        r = _del(1, "nonexistent")
        assert r["ok"] is False
    finally:
        e.teardown()


def test_filename_sanitized():
    e = Env([{"id": 1, "text": "x"}])
    try:
        # путь в имени должен быть вырезан
        r = _up(1, "../../etc/passwd", b"data")
        assert r["ok"] is True
        att = r["attachment"]
        assert "/" not in att["name"] and ".." not in att["name"]
    finally:
        e.teardown()


def _del_note(note_id):
    return asyncio.run(D.api_notes_delete(note_id))


def _del_note_alt(note_id):
    return asyncio.run(D.api_note_delete(note_id))


def test_note_delete_keeps_attachments_for_undo():
    """Файлы удалённой заметки живут, пока её можно вернуть через undo (5 мин).

    Раньше папка стиралась сразу — но тогда undo восстанавливал бы заметку
    без вложений. Уборка сирот стала ленивой (см. следующий тест).
    """
    e = Env([{"id": 7, "text": "с файлами"}])
    try:
        _up(7, "one.txt", b"111")
        _up(7, "two.txt", b"222")
        d = os.path.join(e.att_dir, "7")
        assert len(os.listdir(d)) == 2

        r = _del_note(7)
        assert r["ok"] is True
        assert os.path.isdir(d), "файлы убиты до истечения undo"
    finally:
        e.teardown()


def test_orphan_attachments_cleaned_on_next_delete():
    """Сироты (заметка удалена и уже не в undo-буфере) вычищаются."""
    e = Env([{"id": 7, "text": "первая"}, {"id": 8, "text": "вторая"}])
    try:
        _up(7, "a.txt", b"aaa")
        _up(8, "b.txt", b"bbb")
        d7 = os.path.join(e.att_dir, "7")
        d8 = os.path.join(e.att_dir, "8")

        _del_note(7)                       # 7 → в undo, папка живёт
        assert os.path.isdir(d7)

        _del_note(8)
        assert os.path.isdir(d7), "корзина должна сохранять вложение 30 дней"
        expire_trash(D.DB_PATH, "note", 7)
        cleanup_after_grace(D)
        assert not os.path.exists(d7), "сирота не убрана"
        assert os.path.isdir(d8), "папка в undo-буфере убита"
    finally:
        e.teardown()


def test_note_delete_alt_keeps_attachments_for_undo():
    """Второй эндпоинт (DELETE /api/note/{id}) тоже придерживает файлы для undo."""
    e = Env([{"id": 8, "text": "с файлами"}])
    try:
        _up(8, "x.bin", b"data")
        d = os.path.join(e.att_dir, "8")
        assert os.path.isdir(d)

        r = _del_note_alt(8)
        assert r["ok"] is True
        assert os.path.isdir(d), "файлы убиты до истечения undo"
    finally:
        e.teardown()


def test_note_delete_without_attachments_ok():
    """Удаление заметки без вложений не падает."""
    e = Env([{"id": 9, "text": "без файлов"}])
    try:
        r = _del_note(9)
        assert r["ok"] is True
    finally:
        e.teardown()


def test_duplicate_rejected():
    """Повторная загрузка того же файла (имя+размер) отклоняется."""
    e = Env([{"id": 3, "text": "заметка"}])
    try:
        r1 = _up(3, "same.txt", b"content")
        assert r1["ok"] is True
        r2 = _up(3, "same.txt", b"content")
        assert r2["ok"] is False
        assert r2.get("duplicate") is True
        # вложение по-прежнему одно
        note = e.read_notes()[0]
        assert len(note["attachments"]) == 1
    finally:
        e.teardown()


def test_same_name_different_size_allowed():
    """Файл с тем же именем, но другим размером — не дубль, грузится."""
    e = Env([{"id": 4, "text": "заметка"}])
    try:
        _up(4, "doc.txt", b"aaa")
        r2 = _up(4, "doc.txt", b"different content longer")
        assert r2["ok"] is True
        note = e.read_notes()[0]
        assert len(note["attachments"]) == 2
    finally:
        e.teardown()


def _voice(note_id, fname, content, ct="audio/webm"):
    return asyncio.run(D.api_note_voice(note_id, FakeUpload(fname, content, ct)))


def test_voice_saved_as_attachment(monkeypatch):
    """Голосовое сохраняется как вложение с флагом voice."""
    e = Env([{"id": 20, "text": "заметка"}])
    monkeypatch.setattr(D, "_whisper_transcribe", lambda raw, name: "распознанный текст")
    try:
        r = _voice(20, "voice_1.webm", b"fake-audio-bytes")
        assert r["ok"] is True
        assert r["text"] == "распознанный текст"
        att = r["attachment"]
        assert att.get("voice") is True
        # файл на диске (имя пересобирается ffmpeg-пайплайном, берём из ответа)
        path = os.path.join(e.att_dir, "20", att["id"] + "_" + att["name"])
        assert os.path.exists(path)
    finally:
        e.teardown()


def test_voice_survives_for_undo_then_cleaned(monkeypatch):
    """Голосовое живёт для undo, но вычищается как сирота при след. удалении."""
    e = Env([{"id": 21, "text": "с голосом"}, {"id": 22, "text": "другая"}])
    monkeypatch.setattr(D, "_whisper_transcribe", lambda raw, name: "текст")
    try:
        _voice(21, "voice_x.webm", b"audio")
        d = os.path.join(e.att_dir, "21")
        assert os.path.isdir(d)

        assert asyncio.run(D.api_notes_delete(21))["ok"] is True
        assert os.path.isdir(d), "голосовое убито до истечения undo"

        asyncio.run(D.api_notes_delete(22))
        assert os.path.isdir(d), "голосовое должно оставаться в корзине"
        expire_trash(D.DB_PATH, "note", 21)
        cleanup_after_grace(D)
        assert not os.path.exists(d), "голосовое-сирота не убрано"
    finally:
        e.teardown()


def test_voice_transcription_failure_still_saves_audio(monkeypatch):
    """Если Whisper не смог — аудио всё равно сохраняется, текст пустой."""
    e = Env([{"id": 22, "text": "заметка"}])
    monkeypatch.setattr(D, "_whisper_transcribe", lambda raw, name: "")
    try:
        r = _voice(22, "voice_fail.webm", b"audio")
        assert r["ok"] is True
        assert r["text"] == ""
        note = e.read_notes()[0]
        assert len(note["attachments"]) == 1
    finally:
        e.teardown()

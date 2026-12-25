"""Undo в Mini App: отмена удаления заметки/задачи + уборка сирот."""
import sys, os, json, tempfile, shutil, asyncio, sqlite3
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from audit_test_helpers import expire_trash, cleanup_after_grace

OWNER = str(D._ADMIN_USER_ID)


class FakeUpload:
    def __init__(self, filename, content, ct="text/plain"):
        self.filename, self._c, self.content_type = filename, content, ct
    async def read(self):
        return self._c


class Env:
    def __init__(self, notes=None, todos=None):
        fd, self.notes = tempfile.mkstemp(suffix=".json"); os.close(fd)
        json.dump(notes or [], open(self.notes, "w", encoding="utf-8"), ensure_ascii=False)
        fd, self.todos = tempfile.mkstemp(suffix=".json"); os.close(fd)
        json.dump(todos or {}, open(self.todos, "w", encoding="utf-8"), ensure_ascii=False)
        self.att = tempfile.mkdtemp()
        self._db = D.DB_PATH
        D.DB_PATH = os.path.join(self.att, "reminders.db")
        with sqlite3.connect(D.DB_PATH) as connection:
            connection.execute("CREATE TABLE reminders(id INTEGER PRIMARY KEY)")
        self._sn, self._st, self._sa = D._NOTES_PATH, D._TODOS_PATH, D._ATTACH_DIR
        D._NOTES_PATH, D._TODOS_PATH, D._ATTACH_DIR = self.notes, self.todos, self.att
        D._undo_by_uid.clear()

    def read_notes(self):
        return json.load(open(self.notes, encoding="utf-8"))

    def read_todos(self):
        return json.load(open(self.todos, encoding="utf-8"))

    def teardown(self):
        D._NOTES_PATH, D._TODOS_PATH, D._ATTACH_DIR = self._sn, self._st, self._sa
        D.DB_PATH = self._db
        D._undo_by_uid.clear()
        for f in (self.notes, self.todos):
            try:
                os.unlink(f)
            except OSError:
                pass
        shutil.rmtree(self.att, ignore_errors=True)


def test_note_delete_then_undo():
    e = Env([{"id": 1, "text": "important", "tags": ["x"]}])
    try:
        assert asyncio.run(D.api_note_delete(1))["ok"]
        assert e.read_notes() == []
        r = asyncio.run(D.api_undo())
        assert r["ok"] and r["restored"] == "note"
        notes = e.read_notes()
        assert len(notes) == 1 and notes[0]["text"] == "important"
    finally:
        e.teardown()


def test_undo_restores_attachments():
    e = Env([{"id": 1, "text": "with file"}])
    try:
        asyncio.run(D.api_note_attach(1, FakeUpload("f.txt", b"data")))
        d = os.path.join(e.att, "1")
        assert os.path.isdir(d)
        asyncio.run(D.api_note_delete(1))
        assert os.path.isdir(d), "attachments killed before undo expiry"
        asyncio.run(D.api_undo())
        note = e.read_notes()[0]
        assert len(note.get("attachments", [])) == 1
        assert os.path.isdir(d)
    finally:
        e.teardown()


def test_orphan_cleanup_on_next_delete():
    e = Env([{"id": 1, "text": "first"}, {"id": 2, "text": "second"}])
    try:
        asyncio.run(D.api_note_attach(1, FakeUpload("a.txt", b"a")))
        asyncio.run(D.api_note_attach(2, FakeUpload("b.txt", b"b")))
        d1, d2 = os.path.join(e.att, "1"), os.path.join(e.att, "2")
        asyncio.run(D.api_note_delete(1))
        assert os.path.isdir(d1), "undo-pending folder must survive"
        asyncio.run(D.api_note_delete(2))
        assert os.path.isdir(d1), "old undo must remain recoverable in the trash"
        expire_trash(D.DB_PATH, "note", 1)
        cleanup_after_grace(D)
        assert not os.path.isdir(d1), "orphan not cleaned"
        assert os.path.isdir(d2), "undo-pending folder killed"
    finally:
        e.teardown()


def test_todo_delete_then_undo():
    e = Env(todos={OWNER: {"home": [{"id": 7, "text": "bread", "done": False}]}})
    try:
        assert asyncio.run(D.api_todo_delete(7))["ok"]
        cont = D._todos_container(e.read_todos())
        assert cont.get("home", []) == []
        r = asyncio.run(D.api_undo())
        assert r["ok"] and r["restored"] == "todo"
        cont = D._todos_container(e.read_todos())
        assert len(cont["home"]) == 1 and cont["home"][0]["text"] == "bread"
    finally:
        e.teardown()


def test_undo_empty_when_nothing_done():
    e = Env()
    try:
        peek = asyncio.run(D.api_undo_peek())
        assert peek["available"] is False
        assert asyncio.run(D.api_undo())["ok"] is False
    finally:
        e.teardown()


def test_undo_single_shot():
    e = Env([{"id": 1, "text": "x"}])
    try:
        asyncio.run(D.api_note_delete(1))
        assert asyncio.run(D.api_undo())["ok"] is True
        assert asyncio.run(D.api_undo())["ok"] is False, "undo fired twice"
    finally:
        e.teardown()


def test_undo_expires_after_ttl():
    e = Env([{"id": 1, "text": "x"}])
    try:
        asyncio.run(D.api_note_delete(1))
        D._undo_slot(D._ADMIN_USER_ID)["ts"] -= (D._UNDO_TTL + 10)
        assert asyncio.run(D.api_undo_peek())["available"] is False
        assert asyncio.run(D.api_undo())["ok"] is False
    finally:
        e.teardown()


def test_peek_shows_description():
    e = Env([{"id": 1, "text": "my note"}])
    try:
        asyncio.run(D.api_note_delete(1))
        peek = asyncio.run(D.api_undo_peek())
        assert peek["available"] is True
        assert "my note" in peek["desc"]
        assert 0 < peek["seconds_left"] <= D._UNDO_TTL
    finally:
        e.teardown()

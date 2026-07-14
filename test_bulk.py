"""Массовые действия: bulk delete/done/pause + групповой undo."""
import sys, os, json, tempfile, shutil, asyncio, sqlite3
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D

OWNER = str(D._ADMIN_USER_ID)

_SCHEMA = """CREATE TABLE reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
    thread_id INTEGER NULL, text TEXT NOT NULL, kind TEXT NOT NULL, interval_seconds INTEGER NULL,
    weekday_time_hhmm TEXT NULL, next_run_utc_ts INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    created_at_utc_ts INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'tg', vk_peer_id INTEGER NULL,
    attachment_file_id TEXT NULL, attachment_type TEXT NULL, cron_expr TEXT, geo_lat REAL, geo_lon REAL,
    geo_radius_m INTEGER DEFAULT 200, geo_place_name TEXT, trigger_type TEXT NOT NULL DEFAULT 'enter',
    was_in_zone INTEGER NOT NULL DEFAULT 0, not_before_local_hhmm TEXT, not_after_local_hhmm TEXT,
    checklist TEXT, cmd_msg_id INTEGER, card_msg_id INTEGER)"""


class Env:
    def __init__(self, notes=None, todos=None, reminders=None):
        fd, self.notes = tempfile.mkstemp(suffix=".json"); os.close(fd)
        json.dump(notes or [], open(self.notes, "w", encoding="utf-8"), ensure_ascii=False)
        fd, self.todos = tempfile.mkstemp(suffix=".json"); os.close(fd)
        json.dump(todos or {}, open(self.todos, "w", encoding="utf-8"), ensure_ascii=False)
        fd, self.db = tempfile.mkstemp(suffix=".db"); os.close(fd)
        conn = sqlite3.connect(self.db)
        conn.execute(_SCHEMA)
        for r in (reminders or []):
            conn.execute(
                "INSERT INTO reminders (id, chat_id, user_id, text, kind, next_run_utc_ts, "
                "enabled, created_at_utc_ts) VALUES (?,?,?,?,?,?,?,?)",
                (r["id"], -100, D.ADMIN_USER_ID_FOR_REMINDERS, r.get("text", "x"),
                 "once", 9999999999, r.get("enabled", D.ENABLED_ACTIVE), 0),
            )
        conn.commit()
        conn.close()
        self.att = tempfile.mkdtemp()

        self._s = (D._NOTES_PATH, D._TODOS_PATH, D.DB_PATH, D._ATTACH_DIR)
        D._NOTES_PATH, D._TODOS_PATH, D.DB_PATH, D._ATTACH_DIR = (
            self.notes, self.todos, self.db, self.att)
        D._undo_last.update({"kind": None, "data": None, "ts": 0.0, "desc": ""})

    def read_notes(self):
        return json.load(open(self.notes, encoding="utf-8"))

    def todo_cont(self):
        return D._todos_container(json.load(open(self.todos, encoding="utf-8")))

    def rem_states(self):
        conn = sqlite3.connect(self.db)
        rows = conn.execute("SELECT id, enabled FROM reminders ORDER BY id").fetchall()
        conn.close()
        return dict(rows)

    def teardown(self):
        D._NOTES_PATH, D._TODOS_PATH, D.DB_PATH, D._ATTACH_DIR = self._s
        D._undo_last.update({"kind": None, "data": None, "ts": 0.0, "desc": ""})
        for f in (self.notes, self.todos, self.db):
            try:
                os.unlink(f)
            except OSError:
                pass
        shutil.rmtree(self.att, ignore_errors=True)


def test_bulk_delete_notes():
    e = Env(notes=[{"id": 1, "text": "a"}, {"id": 2, "text": "b"}, {"id": 3, "text": "c"}])
    try:
        r = asyncio.run(D.api_bulk_delete({"type": "note", "ids": [1, 2]}))
        assert r["ok"] and r["count"] == 2
        assert [n["id"] for n in e.read_notes()] == [3]
    finally:
        e.teardown()


def test_bulk_delete_notes_undo():
    e = Env(notes=[{"id": 1, "text": "a"}, {"id": 2, "text": "b"}, {"id": 3, "text": "c"}])
    try:
        asyncio.run(D.api_bulk_delete({"type": "note", "ids": [1, 2]}))
        u = asyncio.run(D.api_undo())
        assert u["ok"] and u["count"] == 2
        assert sorted(n["id"] for n in e.read_notes()) == [1, 2, 3]
    finally:
        e.teardown()


def test_bulk_todo_done():
    e = Env(todos={OWNER: {"home": [
        {"id": 1, "text": "t1", "done": False},
        {"id": 2, "text": "t2", "done": False},
        {"id": 3, "text": "t3", "done": False},
    ]}})
    try:
        r = asyncio.run(D.api_bulk_todo_done({"ids": [1, 3]}))
        assert r["ok"] and r["count"] == 2
        done = {i["id"] for i in e.todo_cont()["home"] if i.get("done")}
        assert done == {1, 3}
    finally:
        e.teardown()


def test_bulk_delete_todos_undo():
    e = Env(todos={OWNER: {"home": [
        {"id": 1, "text": "t1"}, {"id": 2, "text": "t2"}, {"id": 3, "text": "t3"},
    ]}})
    try:
        r = asyncio.run(D.api_bulk_delete({"type": "todo", "ids": [1, 2]}))
        assert r["ok"] and r["count"] == 2
        assert [i["id"] for i in e.todo_cont()["home"]] == [3]

        asyncio.run(D.api_undo())
        assert sorted(i["id"] for i in e.todo_cont()["home"]) == [1, 2, 3]
    finally:
        e.teardown()


def test_bulk_rem_pause():
    e = Env(reminders=[{"id": 1}, {"id": 2}, {"id": 3}])
    try:
        r = asyncio.run(D.api_bulk_rem_pause({"ids": [1, 2]}))
        assert r["ok"] and r["count"] == 2
        st = e.rem_states()
        assert st[1] == D.ENABLED_PAUSED and st[2] == D.ENABLED_PAUSED
        assert st[3] == D.ENABLED_ACTIVE
    finally:
        e.teardown()


def test_bulk_delete_reminders_undo_restores_prev_state():
    """Undo возвращает ПРЕЖНИЙ статус (paused остаётся paused, не становится active)."""
    e = Env(reminders=[
        {"id": 1, "enabled": D.ENABLED_PAUSED},
        {"id": 2, "enabled": D.ENABLED_ACTIVE},
    ])
    try:
        r = asyncio.run(D.api_bulk_delete({"type": "reminder", "ids": [1, 2]}))
        assert r["ok"] and r["count"] == 2
        st = e.rem_states()
        assert st[1] == D.ENABLED_DISABLED and st[2] == D.ENABLED_DISABLED

        asyncio.run(D.api_undo())
        st = e.rem_states()
        assert st[1] == D.ENABLED_PAUSED, "paused не должен стать active"
        assert st[2] == D.ENABLED_ACTIVE
    finally:
        e.teardown()


def test_bulk_empty_ids_rejected():
    e = Env()
    try:
        assert asyncio.run(D.api_bulk_delete({"type": "note", "ids": []}))["ok"] is False
        assert asyncio.run(D.api_bulk_todo_done({"ids": []}))["ok"] is False
        assert asyncio.run(D.api_bulk_rem_pause({"ids": []}))["ok"] is False
    finally:
        e.teardown()


def test_bulk_unknown_type_rejected():
    e = Env()
    try:
        r = asyncio.run(D.api_bulk_delete({"type": "birthday", "ids": [1]}))
        assert r["ok"] is False and "unknown" in r["error"]
    finally:
        e.teardown()

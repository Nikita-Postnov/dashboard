"""Регрессы: HTTP-роуты навешены на правильные функции + монотонные id заметок.

Баг: патч вставил _cleanup_orphan_attachments() МЕЖДУ декоратором
@app.delete("/api/note/{id}") и функцией api_note_delete. В итоге DELETE
вызывал уборщик сирот, возвращал 200 OK, но заметку не удалял.
Юнит-тесты не поймали — они дёргают функции напрямую, минуя роутинг.
"""
import sys, os, json, tempfile, shutil, asyncio
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D


def _routes():
    """Карта: (method, path) -> имя функции-обработчика."""
    out = {}
    for r in D.app.routes:
        methods = getattr(r, "methods", None)
        path = getattr(r, "path", None)
        ep = getattr(r, "endpoint", None)
        if not methods or not path or not ep:
            continue
        for m in methods:
            out[(m, path)] = ep.__name__
    return out


def test_note_delete_route_points_to_right_handler():
    """DELETE /api/note/{id} должен вести в api_note_delete, а не в уборщик."""
    r = _routes()
    assert r.get(("DELETE", "/api/note/{note_id}")) == "api_note_delete"


def test_notes_delete_route_points_to_right_handler():
    r = _routes()
    assert r.get(("DELETE", "/api/notes/{note_id}")) == "api_notes_delete"


def test_notes_create_route_points_to_right_handler():
    """POST /api/notes не должен указывать на _next_note_id."""
    r = _routes()
    assert r.get(("POST", "/api/notes")) == "api_notes_create"


def test_no_private_helper_is_a_route():
    """Ни один приватный хелпер (_foo) не должен быть повешен на HTTP-роут."""
    bad = [(k, v) for k, v in _routes().items() if v.startswith("_")]
    assert not bad, f"приватные функции стали эндпоинтами: {bad}"


def test_note_ids_are_monotonic():
    """После удаления заметки её id не переиспользуется."""
    fd, notes_p = tempfile.mkstemp(suffix=".json"); os.close(fd)
    fd, seq_p = tempfile.mkstemp(suffix=".txt"); os.close(fd)
    os.unlink(seq_p)  # начинаем без файла счётчика
    att = tempfile.mkdtemp()
    json.dump([], open(notes_p, "w", encoding="utf-8"))

    sn, ss, sa = D._NOTES_PATH, D._NOTE_SEQ_PATH, D._ATTACH_DIR
    D._NOTES_PATH, D._NOTE_SEQ_PATH, D._ATTACH_DIR = notes_p, seq_p, att
    D._undo_last.update({"kind": None, "data": None, "ts": 0.0, "desc": ""})

    try:
        a = asyncio.run(D.api_notes_create({"text": "первая"}))["id"]
        b = asyncio.run(D.api_notes_create({"text": "вторая"}))["id"]
        assert (a, b) == (1, 2)

        asyncio.run(D.api_note_delete(b))          # удалили #2
        c = asyncio.run(D.api_notes_create({"text": "третья"}))["id"]
        assert c == 3, f"id переиспользован: {c} (ожидался 3)"

        asyncio.run(D.api_note_delete(a))          # удалили #1
        asyncio.run(D.api_note_delete(c))          # удалили #3
        d = asyncio.run(D.api_notes_create({"text": "четвёртая"}))["id"]
        assert d == 4, f"id переиспользован после полной очистки: {d}"
    finally:
        D._NOTES_PATH, D._NOTE_SEQ_PATH, D._ATTACH_DIR = sn, ss, sa
        D._undo_last.update({"kind": None, "data": None, "ts": 0.0, "desc": ""})
        for f in (notes_p, seq_p):
            try:
                os.unlink(f)
            except OSError:
                pass
        shutil.rmtree(att, ignore_errors=True)


def test_delete_actually_removes_note():
    """DELETE реально убирает заметку из файла (а не только отвечает ok)."""
    fd, notes_p = tempfile.mkstemp(suffix=".json"); os.close(fd)
    fd, seq_p = tempfile.mkstemp(suffix=".txt"); os.close(fd)
    att = tempfile.mkdtemp()
    json.dump([{"id": 5, "text": "жертва"}, {"id": 6, "text": "выживший"}],
              open(notes_p, "w", encoding="utf-8"), ensure_ascii=False)

    sn, ss, sa = D._NOTES_PATH, D._NOTE_SEQ_PATH, D._ATTACH_DIR
    D._NOTES_PATH, D._NOTE_SEQ_PATH, D._ATTACH_DIR = notes_p, seq_p, att
    D._undo_last.update({"kind": None, "data": None, "ts": 0.0, "desc": ""})

    try:
        r = asyncio.run(D.api_note_delete(5))
        assert r["ok"] is True
        left = json.load(open(notes_p, encoding="utf-8"))
        assert [n["id"] for n in left] == [6], "заметка не удалилась из файла"
    finally:
        D._NOTES_PATH, D._NOTE_SEQ_PATH, D._ATTACH_DIR = sn, ss, sa
        D._undo_last.update({"kind": None, "data": None, "ts": 0.0, "desc": ""})
        for f in (notes_p, seq_p):
            try:
                os.unlink(f)
            except OSError:
                pass
        shutil.rmtree(att, ignore_errors=True)

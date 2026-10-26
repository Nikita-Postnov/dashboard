"""Проверки согласованности удаления и восстановления заметок."""
import pytest
from trash_store import TrashStore
from trash_operations import delete_note, restore_note, TrashConflict


def setup(tmp_path):
    store = TrashStore(tmp_path / "trash.db")
    state = [{"id": 7, "user_id": 111, "text": "Исходная заметка", "record_uid": "abc"}]
    def read():
        return [dict(x) for x in state]
    def write(rows, restored=()):
        state[:] = rows
    def owned(item, uid):
        return item.get("user_id") == uid
    return store, state, read, write, owned


def test_delete_and_restore(tmp_path):
    store, state, read, write, owned = setup(tmp_path)
    tid = delete_note(store, 111, 7, read, write, owned)
    assert state == []
    assert store.get(111, tid) is not None
    restored = restore_note(store, 111, tid, read, write, owned)
    assert restored["record_uid"] == "abc"
    assert state[0]["text"] == "Исходная заметка"
    assert store.get(111, tid) is None


def test_failed_delete_preserves_original_and_discards_trash(tmp_path):
    store, state, read, write, owned = setup(tmp_path)
    def fail(rows):
        raise OSError("ошибка записи")
    with pytest.raises(OSError):
        delete_note(store, 111, 7, read, fail, owned)
    assert state[0]["id"] == 7
    assert store.list(111) == []


def test_foreign_user_cannot_delete_or_restore(tmp_path):
    store, state, read, write, owned = setup(tmp_path)
    with pytest.raises(TrashConflict):
        delete_note(store, 222, 7, read, write, owned)
    tid = delete_note(store, 111, 7, read, write, owned)
    with pytest.raises(TrashConflict):
        restore_note(store, 222, tid, read, write, owned)


def test_restore_does_not_overwrite_colliding_id(tmp_path):
    store, state, read, write, owned = setup(tmp_path)
    tid = delete_note(store, 111, 7, read, write, owned)
    state.append({"id": 7, "user_id": 111, "text": "Новая запись"})
    with pytest.raises(TrashConflict):
        restore_note(store, 111, tid, read, write, owned)
    assert state[0]["text"] == "Новая запись"
    assert store.get(111, tid) is not None


def test_failed_restore_retains_trash_entry(tmp_path):
    store, state, read, write, owned = setup(tmp_path)
    tid = delete_note(store, 111, 7, read, write, owned)
    def fail(rows, restored=()):
        raise OSError("нет доступа")
    with pytest.raises(OSError):
        restore_note(store, 111, tid, read, fail, owned)
    assert state == []
    assert store.get(111, tid) is not None

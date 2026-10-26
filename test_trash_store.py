"""Регрессия изолированного хранилища корзины."""
import tempfile
from pathlib import Path
from trash_store import TrashStore, TrashError


def test_удалённая_запись_сохраняется_после_перезапуска():
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / "trash.db"
        first = TrashStore(path)
        tid = first.put(111, "note", {"id": 42, "text": "Заметка"})
        second = TrashStore(path)
        assert second.get(111, tid) == ("note", {"id": 42, "text": "Заметка"})
        assert second.list(111)[0]["original_id"] == 42


def test_пользователи_изолированы(tmp_path):
    store = TrashStore(tmp_path / "trash.db")
    tid = store.put(111, "todo", {"id": 17, "text": "Тест"})
    assert store.get(222, tid) is None
    assert store.list(222) == []
    assert not store.mark_restored(222, tid)
    assert store.get(111, tid) is not None


def test_повторное_восстановление_невозможно(tmp_path):
    store = TrashStore(tmp_path / "trash.db")
    tid = store.put(111, "note", {"id": 42})
    assert store.mark_restored(111, tid)
    assert not store.mark_restored(111, tid)
    assert store.get(111, tid) is None


def test_ошибочные_записи_отклоняются(tmp_path):
    store = TrashStore(tmp_path / "trash.db")
    for user, kind, record in [(0, "note", {"id": 1}),
                               (111, "other", {"id": 1}),
                               (111, "note", {"id": "1"})]:
        try:
            store.put(user, kind, record)
            assert False, "Запись должна быть отклонена"
        except TrashError:
            pass


def test_содержимое_удалённой_записи_не_возвращается_в_списке(tmp_path):
    store = TrashStore(tmp_path / "trash.db")
    store.put(111, "note", {"id": 1, "text": "Личная информация"})
    assert "Личная информация" not in str(store.list(111))


def test_вложения_удалённых_записей_защищены(tmp_path):
    store = TrashStore(tmp_path / "trash.db")
    note = store.put(111, "note", {"id": 42, "text": "Вложение"})
    todo = store.put(111, "todo", {"id": 17, "text": "Документ"})
    assert store.protected_attachment_ids() == {"42", "todo_17"}
    assert store.mark_restored(111, note)
    assert store.protected_attachment_ids() == {"todo_17"}
    assert store.mark_restored(111, todo)
    assert store.protected_attachment_ids() == set()

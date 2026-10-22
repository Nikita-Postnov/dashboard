# Постнов Никита
# Проверяем подключение синхронизации ко всем массовым операциям.
from pathlib import Path


def test_bulk_reminder_sync():
    code = Path("record_management.py").read_text(encoding="utf-8")
    assert "if kind == 'todo' and count:" in code
    assert "removed=action == 'delete'" in code
    assert "self.env['_todo_sync_reminder'](" in code


def test_undo_reminder_sync():
    code = Path("dashboard.py").read_text(encoding="utf-8")
    assert '_todo_sync_reminder(_cur_uid(), data["todo"])' in code
    assert '_todo_sync_reminder(_cur_uid(), rec["todo"])' in code

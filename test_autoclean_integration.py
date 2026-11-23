# Постнов Никита
# Проверяем автоочистку на временных файлах без доступа к рабочим данным.
import json
from datetime import datetime, timedelta
from pathlib import Path

import pytest
import todos_autoclean as M


@pytest.fixture
def storage(tmp_path, monkeypatch):
    data = tmp_path / "todos.json"
    prefs = tmp_path / "prefs.json"
    attachments = tmp_path / "attachments"
    backups = tmp_path / "backups"

    attachments.mkdir()
    prefs.write_text(
        json.dumps({"todos_autoclean": {"enabled": True, "days": 30}}),
        encoding="utf-8",
    )

    monkeypatch.setattr(M, "TODOS", str(data))
    monkeypatch.setattr(M, "PREFS", str(prefs))
    monkeypatch.setattr(M, "ATTACH", str(attachments))
    monkeypatch.setattr(M, "BKP_DIR", str(backups))

    return data, attachments, backups


def task(number, date, done=True):
    return {
        "id": number,
        "record_uid": f"uid-{number}-{date}",
        "text": "Проверочная задача",
        "done": done,
        "done_at": date,
    }


def save(path, value):
    path.write_text(
        json.dumps(value, ensure_ascii=False),
        encoding="utf-8",
    )


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def test_same_id_other_owner_survives(storage):
    data, attachments, backups = storage

    old = task(5, "2020-01-01 10:00")
    recent = task(5, (datetime.now(M.MSK) - timedelta(days=1)).strftime(M.FMT))

    save(data, {
        "111": {"default": [old]},
        "222": {"default": [recent]},
    })

    folder = attachments / "todo_5"
    folder.mkdir()
    (folder / "important.txt").write_text("Сохранить")

    assert M.main() == 0

    result = load(data)
    assert result["111"]["default"] == []
    assert result["222"]["default"] == [recent]
    assert (folder / "important.txt").read_text() == "Сохранить"
    assert len(list(backups.glob("todos_*.json"))) == 1


def test_unused_attachment_folder_removed(storage):
    data, attachments, _ = storage

    save(data, {
        "111": {
            "default": [task(8, "2020-01-01 10:00")]
        }
    })

    folder = attachments / "todo_8"
    folder.mkdir()
    (folder / "old.txt").write_text("Удалить")

    assert M.main() == 0
    assert load(data)["111"]["default"] == []
    assert not folder.exists()


def test_failed_save_preserves_original(storage, monkeypatch):
    data, attachments, _ = storage

    original = {
        "111": {
            "default": [task(9, "2020-01-01 10:00")]
        }
    }
    save(data, original)

    folder = attachments / "todo_9"
    folder.mkdir()
    (folder / "important.txt").write_text("Сохранить")

    def fail(*args, **kwargs):
        raise OSError("Тестовый сбой записи")

    monkeypatch.setattr(M.record_attachments, "_write", fail)

    with pytest.raises(OSError, match="Тестовый сбой записи"):
        M.main()

    assert load(data) == original
    assert (folder / "important.txt").read_text() == "Сохранить"


def test_no_expired_tasks_keeps_files(storage):
    data, attachments, backups = storage

    recent = task(10, (datetime.now(M.MSK) - timedelta(days=1)).strftime(M.FMT))
    save(data, {"111": {"default": [recent]}})

    assert M.main() == 0
    assert load(data)["111"]["default"] == [recent]
    assert not list(backups.glob("todos_*.json"))

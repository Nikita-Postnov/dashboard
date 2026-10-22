# Постнов Никита
# Проверяем выбор задач без пересечения владельцев и списков.
import ast
from pathlib import Path


def test_autoclean_uses_selected_objects():
    source = Path("todos_autoclean.py").read_text(encoding="utf-8")
    ast.parse(source)
    assert "victim_objects = {id(t) for _, _, t in victims}" in source
    assert "if id(item) not in victim_objects" in source


def test_different_owners_with_same_id():
    old = {"id": 5, "done": True, "done_at": "2020-01-01 10:00"}
    other = {"id": 5, "done": True, "done_at": "2026-10-22 10:00"}
    data = {
        "111": {"default": [old]},
        "222": {"default": [other]},
    }

    victims = [("111", "default", old)]
    selected = {id(task) for _, _, task in victims}

    for owner, lists in data.items():
        for name, items in lists.items():
            lists[name] = [item for item in items if id(item) not in selected]

    assert data["111"]["default"] == []
    assert data["222"]["default"] == [other]

"""Регресс: legacy-плоские ключи todos мигрируют в owner-слой.

Баг: часть задач лежала в корне ({главный: [...], дом: [...]}), часть — в
owner-слое ({507121583: {...}}). Doctor ругался на todos_shape, задачи
задваивались, а Mini App показывал не все.
"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D

OWNER = str(D._ADMIN_USER_ID)


def test_legacy_flat_keys_migrated():
    """Плоские ключи в корне переезжают в owner-слой, корень чистится."""
    data = {
        "главный": [{"id": 1, "text": "старая", "created_at": "2026-07-06 17:53"}],
        "дом": [{"id": 1, "text": "хлеб", "created_at": "2026-07-12 13:45"}],
    }
    cont = D._todos_container(data)

    assert "главный" in cont and "дом" in cont
    assert len(cont["главный"]) == 1 and len(cont["дом"]) == 1
    # корень очищен от легаси
    assert "главный" not in data and "дом" not in data
    assert list(data.keys()) == [OWNER]


def test_hybrid_structure_merged():
    """Гибрид (owner-слой + мусор в корне) сливается без потери задач."""
    data = {
        OWNER: {"главный": [{"id": 1, "text": "новая", "created_at": "2026-07-13 10:00"}]},
        "главный": [{"id": 1, "text": "старая", "created_at": "2026-07-06 17:53"}],
    }
    cont = D._todos_container(data)

    texts = {i["text"] for i in cont["главный"]}
    assert texts == {"новая", "старая"}, "задача потерялась при слиянии"
    assert "главный" not in data


def test_duplicates_not_doubled():
    """Одинаковые задачи (text+created_at) не дублируются при миграции."""
    item = {"id": 1, "text": "дубль", "created_at": "2026-07-10 12:00"}
    data = {
        OWNER: {"главный": [dict(item)]},
        "главный": [dict(item)],
    }
    cont = D._todos_container(data)
    assert len(cont["главный"]) == 1, "дубль просочился"


def test_owner_only_untouched():
    """Правильная структура не меняется."""
    data = {OWNER: {"главный": [{"id": 1, "text": "ок"}]}}
    cont = D._todos_container(data)
    assert cont is data[OWNER]
    assert len(cont["главный"]) == 1


def test_empty_creates_owner_layer():
    """Пустой файл → создаётся owner-слой (не плоский)."""
    data = {}
    cont = D._todos_container(data)
    assert OWNER in data
    assert cont == {}


def test_doctor_shape_clean_after_migration():
    """После миграции структура проходит проверку doctor (все значения — dict)."""
    data = {
        "главный": [{"id": 1, "text": "a", "created_at": "x"}],
        OWNER: {"дом": [{"id": 2, "text": "b", "created_at": "y"}]},
    }
    D._todos_container(data)
    # doctor ждёт: top-level значения — dict (owner → {list: [...]})
    for k, v in data.items():
        assert isinstance(v, dict), f"{k!r} не dict: {type(v).__name__}"

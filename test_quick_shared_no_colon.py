import pytest

from quick_shared_voice import (
    parse_command,
    parse_spoken_command,
    looks_like_spoken_command,
)

LISTS = [
    {
        "id": 12,
        "title": "Покупки",
        "members": [
            {"uid": 1, "name": "Автор", "status": "active", "me": True},
            {"uid": 2, "name": "Соня", "status": "active", "me": False},
        ],
    },
    {
        "id": 13,
        "title": "Покупки",
        "members": [
            {"uid": 3, "name": "Мама", "status": "active", "me": False},
        ],
    },
]


@pytest.mark.parametrize("name", ["Соня", "Соней"])
def test_sonya_without_colon(name):
    text = f"Допиши в общий список Покупки с пользователем {name} молоко"
    assert looks_like_spoken_command(text)
    result = parse_spoken_command(text, LISTS)
    assert result == {"title": "Покупки", "person": name, "text": "молоко"}


@pytest.mark.parametrize("name", ["Мама", "Мамой"])
def test_mama_without_colon(name):
    text = f"Добавь в общий список Покупки с пользователем {name} хлеб"
    assert parse_spoken_command(text, LISTS)["text"] == "хлеб"


def test_multiple_words():
    text = "Допиши в общий список Покупки с пользователем Соней молоко и хлеб"
    assert parse_spoken_command(text, LISTS)["text"] == "молоко и хлеб"


def test_colon_unchanged():
    text = "Допиши в общий список Покупки с пользователем Соней: молоко"
    assert parse_command(text)["text"] == "молоко"


def test_no_existing_member():
    text = "Допиши в общий список Покупки с пользователем Петей молоко"
    assert parse_spoken_command(text, LISTS)["unresolved"] is True


def test_no_purchase_text():
    text = "Допиши в общий список Покупки с пользователем Соней"
    assert parse_spoken_command(text, LISTS)["unresolved"] is True


def test_ambiguous_name_boundary():
    lists = [{
        "id": 20,
        "title": "Покупки",
        "members": [
            {"uid": 2, "name": "Анна", "status": "active", "me": False},
            {"uid": 3, "name": "Анна Мария", "status": "active", "me": False},
        ],
    }]
    text = "Допиши в общий список Покупки с пользователем Анна Мария хлеб"
    assert parse_spoken_command(text, lists)["ambiguous"] is True


def test_other_commands_unchanged():
    assert not looks_like_spoken_command("Напомни завтра купить молоко")
    assert parse_spoken_command("Напомни завтра купить молоко", LISTS) is None

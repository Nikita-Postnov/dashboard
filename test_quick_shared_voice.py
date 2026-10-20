import pytest

from quick_shared_voice import parse_command, match_lists


@pytest.mark.parametrize("command", [
    "Допиши в общий список Покупки с пользователем Соня: молоко",
    "Допиши в общий список Покупки с пользователем Соней: молоко",
    "Добавь в общий список Покупки с пользователем Соней: молоко",
    "Дополни в общий список Покупки с пользователем Соней: молоко",
])
def test_command_recognition(command):
    result = parse_command(command)
    assert result["title"] == "Покупки"
    assert result["text"] == "молоко"


@pytest.mark.parametrize("name,spoken", [
    ("Соня", "Соня"),
    ("Соня", "Соней"),
    ("Мама", "Мама"),
    ("Мама", "Мамой"),
    ("Александр", "Александр"),
    ("Александр", "Александром"),
    ("Мария", "Марией"),
])
def test_participant_cases(name, spoken):
    lists = [{
        "id": 12,
        "title": "Покупки",
        "kind": "shop",
        "members": [
            {"uid": 1, "name": "Автор", "status": "active", "me": True},
            {"uid": 2, "name": name, "status": "active", "me": False},
        ],
    }]
    matches = match_lists(lists, "Покупки", spoken)
    assert len(matches) == 1
    assert matches[0]["id"] == 12
    assert matches[0]["participant_uid"] == 2
    assert matches[0]["participant_name"] == name


def test_same_name_different_people_is_ambiguous():
    lists = [{
        "id": 12,
        "title": "Покупки",
        "members": [
            {"uid": 2, "name": "Соня", "status": "active", "me": False},
            {"uid": 3, "name": "Соня", "status": "active", "me": False},
        ],
    }]
    assert len(match_lists(lists, "Покупки", "Соней")) == 2


def test_same_title_different_lists_is_ambiguous():
    lists = [
        {
            "id": list_id, "title": "Покупки",
            "members": [{
                "uid": 2, "name": "Соня",
                "status": "active", "me": False,
            }],
        }
        for list_id in (12, 13)
    ]
    assert len(match_lists(lists, "Покупки", "Соней")) == 2


def test_invited_member_is_not_eligible():
    lists = [{
        "id": 12, "title": "Покупки",
        "members": [{
            "uid": 2, "name": "Соня",
            "status": "invited", "me": False,
        }],
    }]
    assert match_lists(lists, "Покупки", "Соней") == []


def test_self_is_not_target():
    lists = [{
        "id": 12, "title": "Покупки",
        "members": [{
            "uid": 1, "name": "Соня",
            "status": "active", "me": True,
        }],
    }]
    assert match_lists(lists, "Покупки", "Соней") == []


def test_nonmatching_name_or_title():
    lists = [{
        "id": 12, "title": "Работа",
        "members": [{
            "uid": 2, "name": "Мама",
            "status": "active", "me": False,
        }],
    }]
    assert match_lists(lists, "Покупки", "Мамой") == []
    assert match_lists(lists, "Работа", "Соней") == []


def test_unrelated_command_not_intercepted():
    assert parse_command("Напомни завтра в 9 позвонить") is None
    assert parse_command("Допиши в заметку №123: текст") is None

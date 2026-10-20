# НП: Проверяем голосовые команды без двоеточия через API.
import pytest

from test_quick_shared_parse import make_list, shared_parser


@pytest.mark.parametrize("person", ["Соня", "Соней"])
def test_spoken_command_without_colon(shared_parser, person):
    state, parse = shared_parser
    state["lists"] = [make_list(12, "Покупки", "Соня")]

    result = parse(
        f"Допиши в общий список Покупки с пользователем {person} молоко"
    )

    assert result["ok"] is True
    assert result["direct"] is True
    assert result["ai"] is False

    item = result["items"][0]
    assert item["type"] == "shared"
    assert item["shared_id"] == 12
    assert item["shared_participant_uid"] == 2
    assert item["text"] == "молоко"
    assert item["shared_confirmed"] is False
    assert "err" not in item
    assert state["calls"] == 1


def test_spoken_multiple_words(shared_parser):
    state, parse = shared_parser
    state["lists"] = [make_list(12, "Покупки", "Соня")]

    result = parse(
        "Добавь в общий список Покупки с пользователем Соней "
        "молоко и хлеб"
    )

    assert result["items"][0]["text"] == "молоко и хлеб"


def test_spoken_same_title_different_people(shared_parser):
    state, parse = shared_parser
    state["lists"] = [
        make_list(12, "Покупки", "Соня"),
        make_list(13, "Покупки", "Мама", uid=3),
    ]

    result = parse(
        "Допиши в общий список Покупки с пользователем Мамой хлеб"
    )

    item = result["items"][0]
    assert item["shared_id"] == 13
    assert item["shared_participant_uid"] == 3


def test_spoken_duplicate_people_require_selection(shared_parser):
    state, parse = shared_parser
    state["lists"] = [
        make_list(12, "Покупки", "Соня"),
        make_list(13, "Покупки", "Соня", uid=3),
    ]

    result = parse(
        "Допиши в общий список Покупки с пользователем Соней яйца"
    )

    item = result["items"][0]
    assert item["shared_id"] is None
    assert len(item["shared_candidates"]) == 2
    assert "err" in item


def test_spoken_ambiguous_boundary_rejected(shared_parser):
    state, parse = shared_parser
    state["lists"] = [
        make_list(12, "Покупки", "Анна"),
        make_list(13, "Покупки", "Анна Мария", uid=3),
    ]

    result = parse(
        "Допиши в общий список Покупки с пользователем "
        "Анна Мария хлеб"
    )

    assert result["ok"] is False
    assert "Неоднозначное" in result["error"]


def test_spoken_unknown_person_rejected(shared_parser):
    state, parse = shared_parser
    state["lists"] = [make_list(12, "Покупки", "Соня")]

    result = parse(
        "Допиши в общий список Покупки с пользователем Петей хлеб"
    )

    assert result["ok"] is False
    assert "Не удалось определить" in result["error"]


def test_spoken_no_text_rejected(shared_parser):
    state, parse = shared_parser
    state["lists"] = [make_list(12, "Покупки", "Соня")]

    result = parse(
        "Допиши в общий список Покупки с пользователем Соней"
    )

    assert result["ok"] is False


def test_spoken_shared_service_failure(shared_parser):
    state, parse = shared_parser
    state["ok"] = False

    result = parse(
        "Допиши в общий список Покупки с пользователем Соней хлеб"
    )

    assert result["ok"] is False
    assert "items" not in result


def test_colon_still_supported(shared_parser):
    state, parse = shared_parser
    state["lists"] = [make_list(12, "Покупки", "Соня")]

    result = parse(
        "Допиши в общий список Покупки с пользователем Соней: хлеб"
    )

    assert result["ok"] is True
    assert result["items"][0]["shared_id"] == 12

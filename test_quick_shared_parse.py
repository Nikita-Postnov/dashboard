import asyncio
from types import SimpleNamespace

import pytest
import dashboard as D


def make_list(list_id, title, person, uid=2, status="active"):
    return {
        "id": list_id,
        "title": title,
        "kind": "shop",
        "members": [
            {
                "uid": 1,
                "name": "Автор",
                "me": True,
                "status": "active",
            },
            {
                "uid": uid,
                "name": person,
                "me": False,
                "status": status,
            },
        ],
    }


@pytest.fixture
def shared_parser(monkeypatch):
    state = {"lists": [], "calls": 0, "ok": True}

    monkeypatch.setattr(D, "_shared_uid", lambda request: 1)
    monkeypatch.setattr(
        D, "_shared",
        lambda: SimpleNamespace(lists_for=lambda uid: uid),
    )

    async def fake_shared_call(fn, uid):
        state["calls"] += 1
        assert uid == 1
        return (
            (True, {"lists": state["lists"]})
            if state["ok"] else
            (False, {"error": "Нет доступа"})
        )

    monkeypatch.setattr(D, "_shared_call", fake_shared_call)

    def parse(command):
        return asyncio.run(
            D.api_quick_parse({"text": command}, request=object())
        )

    return state, parse


def test_nominal_and_instrumental_find_same_list(shared_parser):
    state, parse = shared_parser
    state["lists"] = [make_list(12, "Покупки", "Соня")]

    for person in ("Соня", "Соней"):
        result = parse(
            f"Допиши в общий список Покупки с пользователем {person}: молоко"
        )
        assert result["ok"] is True
        assert result["direct"] is True
        assert result["ai"] is False
        item = result["items"][0]
        assert item["type"] == "shared"
        assert item["shared_id"] == 12
        assert item["text"] == "молоко"
        assert "err" not in item

    assert state["calls"] == 2


def test_same_title_requires_unambiguous_participant(shared_parser):
    state, parse = shared_parser
    state["lists"] = [
        make_list(12, "Покупки", "Соня"),
        make_list(13, "Покупки", "Мама", uid=3),
    ]

    result = parse(
        "Добавь в общий список Покупки с пользователем Мамой: хлеб"
    )
    assert result["items"][0]["shared_id"] == 13
    assert len(result["items"][0]["shared_candidates"]) == 1


def test_duplicate_matches_are_not_selected(shared_parser):
    state, parse = shared_parser
    state["lists"] = [
        make_list(12, "Покупки", "Соня"),
        make_list(13, "Покупки", "Соня", uid=3),
    ]

    result = parse(
        "Допиши в общий список Покупки с пользователем Соней: яйца"
    )
    item = result["items"][0]
    assert item["shared_id"] is None
    assert len(item["shared_candidates"]) == 2
    assert "err" in item


def test_missing_or_invited_member_is_not_selected(shared_parser):
    state, parse = shared_parser
    state["lists"] = [
        make_list(12, "Покупки", "Соня", status="invited")
    ]

    result = parse(
        "Допиши в общий список Покупки с пользователем Соней: яйца"
    )
    item = result["items"][0]
    assert item["shared_id"] is None
    assert item["shared_candidates"] == []
    assert "err" in item


def test_shared_service_failure_never_uses_fallback(shared_parser):
    state, parse = shared_parser
    state["ok"] = False

    result = parse(
        "Допиши в общий список Покупки с пользователем Соней: яйца"
    )
    assert result["ok"] is False
    assert "items" not in result


def test_normal_commands_do_not_call_shared_service(shared_parser, monkeypatch):
    state, parse = shared_parser

    monkeypatch.setattr(
        D, "_quick_llm",
        lambda prompt: '{"items":[{"type":"todo","text":"Починить кран","when":null}]}',
    )
    result = parse("Добавь задачу починить кран")
    assert result["ok"] is True
    assert state["calls"] == 0

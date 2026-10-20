"""Защита отдельного API адресного добавления."""

import asyncio
from types import SimpleNamespace

import pytest

import dashboard as D


@pytest.fixture
def api(monkeypatch):
    calls = []

    def add_items(*args):
        calls.append(args)
        return [123]

    monkeypatch.setattr(D, "_shared_uid", lambda request: 1)
    monkeypatch.setattr(
        D, "_shared",
        lambda: SimpleNamespace(add_items=add_items),
    )

    async def call(fn, *args):
        return True, fn(*args)

    monkeypatch.setattr(D, "_shared_call", call)

    def run(body):
        return asyncio.run(D.api_quick_shared_add(body, request=object()))

    return calls, run


def valid_body():
    return {
        "list_id": 12,
        "participant_uid": 2,
        "title": "Покупки",
        "participant_name": "Соня",
        "text": "молоко",
        "confirmed": True,
        "request_id": "a" * 32,
    }


def test_confirmed_request_passes_exact_identity_to_core(api):
    calls, run = api
    result = run(valid_body())
    assert result == {"ok": True, "ids": [123]}
    assert calls == [
        (12, 1, ["молоко"], None, None, "Покупки", 2, "Соня", "a" * 32)
    ]


@pytest.mark.parametrize(
    "field,value",
    [
        ("confirmed", False),
        ("confirmed", "true"),
        ("participant_uid", 1),
        ("participant_uid", "2"),
        ("participant_uid", True),
        ("list_id", 0),
        ("list_id", "12"),
        ("title", ""),
        ("participant_name", ""),
        ("text", "  "),
    ],
)
def test_invalid_request_never_reaches_storage(api, field, value):
    calls, run = api
    body = valid_body()
    body[field] = value

    result = run(body)
    assert result.status_code == 422
    assert calls == []


def test_unconfirmed_request_never_reaches_storage(api):
    calls, run = api
    body = valid_body()
    body.pop("confirmed")

    result = run(body)
    assert result.status_code == 422
    assert calls == []


def test_parser_populates_participant_uid():
    import quick_shared_voice

    matches = quick_shared_voice.match_lists(
        [{
            "id": 12,
            "title": "Покупки",
            "members": [
                {
                    "uid": 2,
                    "name": "Соня",
                    "status": "active",
                    "me": False,
                }
            ],
        }],
        "Покупки",
        "Соней",
    )
    assert matches[0]["participant_uid"] == 2

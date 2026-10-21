# Постнов Никита
# Проверяем возможность исправлять пунктуацию в предложениях.
import dashboard as D
from test_spell import cl, fake


def test_punctuation_prompt():
    prompt = D._spell_prompt(
        "Когда придешь позвони мне", []
    )
    assert "орфографии и пунктуации" in prompt
    assert "знаки препинания" in prompt
    assert "Розенталю" in prompt


def test_sentence_punctuation(cl, monkeypatch):
    text = "Когда придешь позвони мне."
    fixed = "Когда придешь, позвони мне."

    fake(monkeypatch, cl, [], {
        "correct": False,
        "variants": [
            {"word": fixed, "note": "Запятая после придаточного"}
        ],
        "comment": "Придаточное предложение отделяется запятой.",
        "meanings": [],
        "obscene": False,
    })

    status, result = cl(333, text)
    assert status == 200
    assert result["ok"]
    assert not result["correct"]
    assert result["variants"][0]["word"] == fixed
    assert "запятой" in result["comment"]


def test_long_sentence_not_truncated(cl, monkeypatch):
    text = "Сегодня " + "мы работали " * 20
    fixed = text.strip() + "."

    fake(monkeypatch, cl, [], {
        "correct": False,
        "variants": [{"word": fixed, "note": "Точка в конце"}],
        "comment": "В конце предложения ставится точка.",
        "meanings": [],
        "obscene": False,
    })

    _, result = cl(333, text)
    assert result["ok"]
    assert result["variants"][0]["word"] == fixed
    assert len(fixed) > 120

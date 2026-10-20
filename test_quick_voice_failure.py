import dashboard as D


def test_quick_voice_rejects_hallucinated_phrase():
    for value in (
        "Продолжение следует...",
        "продолжение следует",
        "Продолжение следует!",
        "  «Продолжение следует». ",
        "",
        "   ",
    ):
        assert D._quick_voice_valid_text(value) is False


def test_quick_voice_keeps_real_speech():
    for value in (
        "Купить молоко",
        "Напомни позвонить завтра",
        "Запиши заметку",
        "Продолжение следует завтра в 12 часов",
    ):
        assert D._quick_voice_valid_text(value) is True

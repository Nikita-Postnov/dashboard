from pathlib import Path


def test_loud_rest_signal():
    html = Path("miniapp.html").read_text(encoding="utf-8")
    assert "[880, 1320, 880, 1320, 880, 1320].forEach" in html
    assert "gain.gain.exponentialRampToValueAtTime(0.4" in html
    assert "oscillator.type = 'square'" in html
    assert "gain.gain.value = 0.12" not in html

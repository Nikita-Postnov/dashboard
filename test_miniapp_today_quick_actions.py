"""The Today screen has one quick-capture entry point without losing overview actions."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HTML = (ROOT / "miniapp.html").read_text(encoding="utf-8")
OVERVIEW = (ROOT / "miniapp_overview.js").read_text(encoding="utf-8")


def test_duplicate_today_voice_and_text_buttons_removed():
    assert 'id="today-quick-voice"' not in HTML
    assert 'id="today-quick-text"' not in HTML
    assert '🎤 Голосовой ввод</button>' not in HTML
    assert '✍️ Написать</button>' not in HTML


def test_floating_capture_supports_both_voice_and_text():
    assert 'id="qadd-fab"' in HTML
    assert 'onclick="_qaddFabClick()"' in HTML
    assert 'window._qaddFabClick = function ()' in HTML
    assert 'window.qaddOpen = function (options)' in HTML
    assert "window.qaddMic();" in HTML
    assert "options.autoVoice === false" in HTML
    assert 'id="qadd-in"' in HTML


def test_action_menu_keeps_its_mount_point_without_duplicate_focus():
    assert HTML.count('id="today-quick-entry"') == 1
    assert 'aria-label="Важное и действия на сегодня"' in HTML
    assert "document.getElementById('today-quick-entry')" in OVERVIEW
    assert "np-overview-focus" not in OVERVIEW
    assert "focusHost" not in OVERVIEW
    assert "addQuickCenter(host);" in OVERVIEW
    assert "host.append(actionTrigger,actionMenu);" in OVERVIEW
    assert "host.appendChild(trigger);" not in OVERVIEW
    assert "host.appendChild(menu);" not in OVERVIEW

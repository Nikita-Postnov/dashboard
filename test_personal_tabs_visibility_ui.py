"""Настройка видимости вкладок доступна в начале раздела «Система»."""
from pathlib import Path

HTML = Path(__file__).with_name("miniapp.html").read_text(encoding="utf-8")


def test_visibility_settings_are_easy_to_find():
    block = HTML.split("function _renderSystem(d) {", 1)[1].split("function _aiopsHuman(", 1)[0]
    assert block.count('id="personal-tabs-section"') == 1
    assert "🗂 Мои вкладки — показать и скрыть" in block
    assert block.index('id="personal-tabs-section"') < block.index("_renderSystemCenter(d.center || {})")
    assert "if (_monitorOwner()) html +=" in block


def test_visibility_controls_still_save_and_restore():
    assert "window.NPPersonal?.renderTabs();" in HTML
    assert "input.addEventListener('change',() => {" in HTML
    assert "P.change({hidden_tabs:[...hidden]});" in HTML
    assert "P.change({hidden_tabs:[]})" in HTML
    assert "fetch('/api/ui_prefs/personal',{method:'PATCH'" in HTML
    assert "prefs.hidden_tabs.includes(current)) showTab('system');" in HTML


def test_essential_tabs_cannot_be_hidden():
    assert "id !== 'system' && id !== 'today'" in HTML
    assert "input.disabled = tab.dataset.tab === 'system' || tab.dataset.tab === 'today'" in HTML

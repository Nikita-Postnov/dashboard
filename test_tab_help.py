"""📖 Справка по вкладкам: у каждой вкладки есть строка, лишних нет; справка есть и в «Командах»."""
import os
import re

HTML = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read()


def _tabs():
    return re.findall(r'<button class="tab[^"]*" data-tab="([a-z0-9]+)"', HTML)


def _help_ids():
    block = HTML[HTML.index("window._TAB_HELP = ["):HTML.index("window._TAB_HELP_EXTRA")]
    return re.findall(r"^\s*\['([a-z0-9]+)', '", block, re.M)


def test_every_tab_has_help_and_no_stale():
    tabs, ids = _tabs(), _help_ids()
    assert len(tabs) > 20
    assert set(tabs) - set(ids) == set(), f"нет справки для вкладок: {set(tabs) - set(ids)} — добавь строку в _TAB_HELP"
    assert set(ids) - set(tabs) == set(), f"справка про несуществующие вкладки: {set(ids) - set(tabs)}"
    assert len(ids) == len(set(ids))


def test_owner_only_tabs_marked():
    block = HTML[HTML.index("window._TAB_HELP = ["):HTML.index("window._TAB_HELP_EXTRA")]
    for tab in ("words", "system", "storage", "vault", "dev"):
        line = re.search(r"\['" + tab + r"', .*\]", block).group(0)
        assert line.endswith(", 1]"), f"{tab} — только владельцу, гостям в справке не показываем"


def test_fresh_features_described():
    block = HTML[HTML.index("window._TAB_HELP = ["):HTML.index("window._tabHelpHtml")]
    for must in ("Конвертер валют", "Галерея", "Мат тоже проверяется", "Два пальца или двойное нажатие",
                 "запоминается на всех устройствах", "Яндекс Маркет — только цена"):
        assert must in block, must


def test_help_shown_in_system_and_commands():
    assert "📖 Справка по вкладкам</div>' + _tabHelpHtml()" in HTML                       # Система
    assert 'id="help-tabs-box"><summary>📖 Справка по вкладкам</summary>' in HTML          # Команды (видят и гости)
    assert "tab-help-body\">Таймер" not in HTML and "📷 Сканировать QR-код — текст с кода" not in HTML   # старый текст убран


def test_qadd_fab_draggable():
    """FABDRAG v1: ✨ перетаскивается, место запоминается, короткое нажатие открывает."""
    import os
    h = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read()
    assert "FABDRAG v1" in h and 'onclick="_qaddFabClick()"' in h and "qadd_fab_pos_v1" in h
    assert "touch-action:none" in h[h.index("#qadd-fab {"):h.index("#qadd-fab {") + 400]
    assert "перетащи пальцем" in h

"""📖 Справка по вкладкам: у каждой вкладки есть строка, лишних нет; справка находится в «Системе»."""
import re
from pathlib import Path

HTML = Path(__file__).with_name("miniapp.html").read_text(encoding="utf-8")


def _tabs():
    return re.findall(r'<button class="tab[^"]*" data-tab="([a-z0-9]+)"', HTML)


def _help_ids():
    block = HTML[HTML.index("window._TAB_HELP = ["):HTML.index("window._TAB_HELP_EXTRA")]
    return re.findall(r"^\s*\['([a-z0-9]+)', '", block, re.MULTILINE)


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


def test_help_headings_match_current_tab_labels():
    block = HTML[HTML.index("window._TAB_HELP = ["):HTML.index("window._TAB_HELP_EXTRA")]
    headings = dict(re.findall(r"^\s*\['([a-z0-9]+)', '([^']+)'", block, re.MULTILINE))
    for tab, body in re.findall(r'<button class="tab[^"]*" data-tab="([a-z0-9]+)"[^>]*>(.*?)</button>', HTML, re.DOTALL):
        label = " ".join(re.sub(r"<[^>]+>", " ", body).split())
        assert headings[tab] == label, f"{tab}: заголовок справки не соответствует вкладке"


def test_fresh_features_described():
    block = HTML[HTML.index("window._TAB_HELP = ["):HTML.index("window._tabHelpHtml")]
    for must in ("Конвертер валют", "Галерея", "Мат тоже проверяется", "Два пальца или двойное нажатие",
                 "запоминается на всех устройствах", "Яндекс Маркет — только цена"):
        assert must in block, must


def test_unified_search_and_current_workspace_help():
    block = HTML[HTML.index("window._TAB_HELP = ["):HTML.index("window._tabHelpHtml")]
    assert "['recall'," not in block
    for text in ("Найти записи", "Спросить ИИ", "Очистить ответы", "✨ Быстро распознать",
                 "при восстановлении сети", "примерно раз в 20 секунд", "изменение"):
        assert text.lower() in block.lower()


def test_help_shown_only_in_system():
    assert "📖 Справка по вкладкам</summary>' + _tabHelpHtml()" in HTML                       # Система
    assert 'id="help-tabs-box"' not in HTML                                          # Без дублирования в «Справке»
    assert "tab-help-body\">Таймер" not in HTML and "📷 Сканировать QR-код — текст с кода" not in HTML   # старый текст убран


def test_qadd_fab_draggable():
    """FABDRAG v1: ✨ перетаскивается, место запоминается, короткое нажатие открывает."""
    h = HTML
    assert "FABDRAG v1" in h and 'onclick="_qaddFabClick()"' in h and "qadd_fab_pos_v1" in h
    assert "touch-action:none" in h[h.index("#qadd-fab {"):h.index("#qadd-fab {") + 400]
    assert "перетаскиваю пальцем" in h



def test_productivity_and_navigation_help_current():
    block = HTML[HTML.index('window._TAB_HELP = ['):HTML.index('window._tabHelpHtml')]
    for text in ('Планирование и цели', 'Финансовые цели', 'Контроль и уведомления',
                 'Подбор не добавляет их в календарь автоматически',
                 'Единый поиск также подсказывает вкладки',
                 'Скрытые вкладки не предлагаются'):
        assert text in block, text
    assert block.count("['↕ Порядок вкладок'") == 2
    assert 'Система и Сегодня всегда доступны' in HTML


def test_help_filters_inaccessible_and_hidden_tabs():
    block = HTML[HTML.index("window._tabHelpHtml ="):HTML.index("</script>", HTML.index("window._tabHelpHtml ="))]
    assert "var owner = uid === 507121583" in block
    assert "var owner = true" not in block
    assert "(h[3] && !owner)" in block
    assert "t.hidden" in block
    assert "t.classList.contains('np-tab-hidden')" in block
    assert "window.getComputedStyle(t).display === 'none'" in block
    assert "order.push(h[0])" not in block
    assert "['vault', '🔐 Пароли'" in HTML
    assert re.search(r"\['vault', '🔐 Пароли', .*?, 1\]", HTML)

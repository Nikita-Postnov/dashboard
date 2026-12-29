"""The single lazy user guide covers every active tab and all core tools."""
import json
import re
from pathlib import Path

ROOT = Path(__file__).parent
HTML = (ROOT / 'miniapp.html').read_text(encoding='utf-8')
REFERENCE = (ROOT / 'miniapp_reference.js').read_text(encoding='utf-8')
GUIDE = json.JSONDecoder().raw_decode(REFERENCE.split('const GUIDE = ', 1)[1])[0]
BY_ID = {row['id']: row for row in GUIDE}


def test_every_tab_has_guide_and_no_stale():
    tabs = {
        tab: ' '.join(re.sub(r'<[^>]+>', ' ', body).split())
        for tab, body in re.findall(r'<button class="tab[^"]*" data-tab="([a-z0-9]+)"[^>]*>(.*?)</button>', HTML, re.DOTALL)
    }
    assert len(tabs) > 20
    assert {row['tab'] for row in GUIDE if row['tab']} == set(tabs)
    assert len(BY_ID) == len(GUIDE)
    for row in GUIDE:
        if row['tab']:
            assert row['title'] == tabs[row['tab']]
        assert row['summary'] and row['topics'] and row['images']
        for topic in row['topics']:
            assert all(len(topic[k].strip()) > 10 for k in ('steps', 'example'))
            assert topic['title']
    assert {'navigation', 'quickadd', 'assistant', 'planner', 'drafts', 'links',
            'attachments', 'trash', 'notifications', 'sync'} <= BY_ID.keys()


def test_owner_only_tabs_marked():
    assert {row['id'] for row in GUIDE if row['owner']} == {'words', 'system', 'storage', 'vault', 'dev'}
    assert "GUIDE.filter(row=>!row.owner||guideOwner())" in REFERENCE


def test_screenshots_are_local_real_jpegs():
    referenced = {name for row in GUIDE for name in row['images']}
    assert referenced == {f.stem for f in (ROOT / 'miniapp_help_screens').glob('*.jpg')}
    for name in referenced:
        assert re.fullmatch(r'[a-z][a-z0-9-]{0,40}', name)
        data = (ROOT / 'miniapp_help_screens' / (name + '.jpg')).read_bytes()
        assert 2000 < len(data) < 200_000
        assert data[:3] == b'\xff\xd8\xff' and data[-2:] == b'\xff\xd9'
    assert "img.loading='lazy'" in REFERENCE
    assert "img.src='/miniapp/help-shot/'+name+'.jpg'" in REFERENCE


def test_current_features_and_examples_are_in_guide():
    for text in ('Моя неделя', 'Повторные покупки', 'Я в магазине', 'Я занимаюсь этим',
                 '1–2 секунды', '15 секунд', 'Суперсеты', 'Раз в неделю', 'Конвертер валют',
                 'Галерея', 'Мат тоже проверяется', 'Мой экран', 'Спросить ИИ',
                 'Очистить ответы', 'планирование', 'Финансовые цели', 'Корзина',
                 'распознавание', 'черновик', 'офлайн'):
        assert text.lower() in REFERENCE.lower(), text


def test_old_help_removed_single_lazy_help_and_contextual_link():
    assert 'id="system-tab-help"' not in HTML
    assert 'window._TAB_HELP' not in HTML
    assert 'Справка по вкладкам</summary>' not in HTML
    assert 'id="shared-help" type="button"' in HTML
    assert "window._npHelpTarget='shared';showTab('help')" in HTML
    assert '<span class="tab-label">Помощь</span>' in HTML
    assert 'Система, Сегодня и Помощь всегда доступны' in HTML
    assert 'Команды бота' in REFERENCE
    assert '/miniapp/reference.js?v=' in HTML
    assert 'GUIDE = ' not in HTML


def test_qadd_fab_draggable():
    assert "FABDRAG v1" in HTML and 'onclick="_qaddFabClick()"' in HTML and "qadd_fab_pos_v1" in HTML
    assert "touch-action:none" in HTML[HTML.index("#qadd-fab {"):HTML.index("#qadd-fab {") + 400]


def test_help_shots_route_is_static_and_bounded():
    from fastapi.testclient import TestClient
    import dashboard as D
    c = TestClient(D.app)
    r = c.get('/miniapp/help-shot/shared.jpg')
    assert r.status_code == 200 and r.headers['content-type'] == 'image/jpeg'
    assert r.content == (ROOT / 'miniapp_help_screens/shared.jpg').read_bytes()
    assert r.headers['cache-control'] == 'no-cache'
    for name in ('missing', 'invalid_name', '..', '%2e%2e%2fminiapp'):
        assert c.get('/miniapp/help-shot/' + name + '.jpg').status_code == 404

def test_all_guide_instructions_have_individual_practice():
    practices = json.JSONDecoder().raw_decode(REFERENCE.split('const GUIDE_PRACTICE = ', 1)[1])[0]
    multi = set(re.findall(r"^  '([a-z0-9]+:\d+)':\{goal:", REFERENCE, re.MULTILINE))
    topics = {f"{row['id']}:{i}" for row in GUIDE for i, _ in enumerate(row['topics'])}
    assert len(topics) == 111 and len(multi) == 6 and len(practices) == 105
    assert topics == multi | set(practices)
    assert not multi & set(practices)
    for question, correct, wrong, explanation in practices.values():
        assert all(value.strip() for value in (question, correct, wrong, explanation))
        assert correct != wrong

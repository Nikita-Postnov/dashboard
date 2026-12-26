"""Regression coverage for links, task planning, conceptual filters and OCR."""
import io
import json
import sqlite3
import time

import httpx
import pymupdf
import pytest
from PIL import Image

import attachment_text as OCR
import dashboard as D
import task_fields
from test_creation_attachments import attachment_client  # noqa: F401
from test_workspace_api import create


@pytest.fixture
def records(attachment_client, monkeypatch, tmp_path):  # noqa: F811
    _client, notes, todos, _attachments, _database, _wake = attachment_client
    monkeypatch.setattr(D, '_read_checks', lambda uid: ({}, {'Работа': [{'t': 'Оплатить счет', 'd': False}]} if uid == 111 else {}))
    monkeypatch.setattr(D, '_BDAY_PATH', str(tmp_path / 'birthdays.json'))
    notes.write_text(json.dumps([
        {'id': 1, 'user_id': 111, 'text': 'Подписка Яндекс Плюс 399', 'tags': ['платеж'], 'created_at': '2026-10-01 09:00'},
        {'id': 2, 'user_id': 111, 'text': 'Документы в путешествие', 'created_at': '2026-09-03 12:00'},
        {'id': 3, 'user_id': 333, 'text': 'Подписка другого человека'},
    ]))
    todos.write_text(json.dumps({'111': {'Работа': [
        {'id': 1, 'text': 'Счет за интернет', 'created_at': '2026-10-02 09:00', 'done': False},
        {'id': 2, 'text': 'Счет оплачен', 'created_at': '2026-10-03 09:00', 'done': True}],
        'Дом': [{'id': 3, 'text': 'Полить цветы', 'done': False}]},
        '333': {'Работа': [{'id': 1, 'text': 'Чужая задача'}]}}))
    return attachment_client


def link(client, kind='note', rid=1, target='todo', tid=1):
    return client.post(f'/api/records/{kind}/{rid}/links', json={'type': target, 'id': tid})


def test_links_are_bidirectional_idempotent_and_survive_edit_and_list_move(records):
    client, *_ = records
    assert link(client).json()['ok']
    assert link(client).json()['ok']
    assert [item['id'] for item in client.get('/api/records/note/1/links').json()['items']] == [1]
    assert client.get('/api/records/todo/1/links').json()['items'][0]['text'] == 'Подписка Яндекс Плюс 399'
    assert client.put('/api/notes/1', json={'text': 'Совершенно другой текст'}).json()['ok']
    assert client.put('/api/todos/1', json={'text': 'Тоже другой', 'list': 'Дом'}).json()['ok']
    assert client.get('/api/records/note/1/links').json()['items'][0]['list'] == 'Дом'
    assert client.request('DELETE', '/api/records/note/1/links', json={'type': 'todo', 'id': 1}).json()['ok']
    assert client.get('/api/records/todo/1/links').json()['items'] == []


def test_deleted_reused_id_and_other_users_never_inherit_links(records):
    client, _, todos, *_ = records
    assert link(client).json()['ok']
    data = json.loads(todos.read_text())
    data['111']['Работа'][0] = {'id': 1, 'text': 'Новая запись с тем же номером'}
    todos.write_text(json.dumps(data))
    assert client.get('/api/records/note/1/links').json()['items'] == []
    assert client.get('/api/records/todo/1/links').json()['items'] == []
    assert link(client, target='note', tid=3).status_code == 404
    client.headers['X-Telegram-Init-Data'] = 'uid:333'
    assert client.get('/api/records/note/1/links').status_code == 404
    assert client.get('/api/records/candidates').json()['items'][0]['id'] == 3


def test_ambiguous_legacy_task_ids_and_self_links_are_rejected(records):
    client, _, todos, *_ = records
    assert link(client, target='note', tid=1).status_code == 422
    data = json.loads(todos.read_text());data['111']['Дом'].append({'id': 1, 'text': 'Дубль'})
    todos.write_text(json.dumps(data))
    assert link(client).status_code == 409


@pytest.mark.parametrize('attached', [False, True])
def test_planning_fields_survive_creation_retry_and_old_editor_updates(records, attached):
    client, _, todos, *_ = records
    body = {'text': 'Новая задача', 'list': 'План', 'priority': 'high', 'deadline_at': '2026-10-15T12:30'}
    if attached:
        record = dict(body, type='todo', request_id='planning-files-00001')
        first = client.post('/api/workspace/attachments', data={'record': json.dumps(record)}, files=[('files', ('a.txt', b'abc', 'text/plain'))]).json()
    else:
        first = create(client, '/api/todos', body, 'planning-create-00001').json()
        assert create(client, '/api/todos', body, 'planning-create-00001').json() == first
    assert first['ok']
    saved = next(x for x in client.get('/api/todos').json() if x['id'] == first['id'])
    assert saved['priority'] == 'high'
    assert saved['deadline_at'] == task_fields.normalize(body)['deadline_at']
    assert client.put(f"/api/todos/{first['id']}", json={'text': 'Правка старым клиентом', 'list': 'План'}).json()['ok']
    item = json.loads(todos.read_text())['111']['План'][0]
    assert item['priority'] == 'high' and item['deadline_at'] == saved['deadline_at']
    result = client.put(f"/api/todos/{first['id']}", json={'text': 'Правка', 'list': 'План', 'priority': 'low',
        'expected_planning': {'priority': 'normal', 'deadline_at': None}})
    assert result.status_code == 409
    assert json.loads(todos.read_text())['111']['План'][0]['priority'] == 'high'


@pytest.mark.parametrize('body', [{'priority': 'bad'}, {'priority': []}, {'deadline_at': True},
    {'deadline_at': '2026-02-30T12:00'}, {'deadline_at': -1}, {'deadline_at': {}}])
def test_invalid_planning_does_not_change_existing_task(records, body):
    client, _, todos, *_ = records
    before = todos.read_bytes()
    assert client.put('/api/todos/1', json=dict(body, text='Bad', list='Работа')).status_code == 422
    assert todos.read_bytes() == before


def test_task_deadline_in_calendar_has_no_extra_reminder(records):
    client, _, _, _, database, _ = records
    assert client.put('/api/todos/1', json={'text': 'Счет', 'list': 'Работа', 'priority': 'high', 'deadline_at': '2026-10-15T12:30'}).json()['ok']
    data = client.get('/api/calendar/2026/10').json()
    assert data['days']['15'][0] == {'type': 'todo', 'id': 1, 'text': 'Счет', 'time': '12:30', 'list': 'Работа', 'priority': 'high'}
    with sqlite3.connect(database) as conn:
        assert conn.execute('SELECT count(*) FROM reminders').fetchone()[0] == 0


def test_filtered_text_search_and_meaning_expand_intent_without_sending_records(records, monkeypatch):
    client, *_ = records
    messages = []
    def expand(value):
        messages.extend(value)
        return {'content': '{"terms":["подписка","счет","платеж"]}'}
    monkeypatch.setattr(D, '_gpt_call', expand)
    data = client.post('/api/search/meaning', json={'q': 'что оплатить'}).json()
    assert data['semantic'] and not data['warning']
    assert [x['id'] for x in data['notes']] == [1]
    assert {x['id'] for x in data['todos']} == {1, 2}
    assert 'другого человека' not in json.dumps(data, ensure_ascii=False)
    assert 'Яндекс' not in json.dumps(messages, ensure_ascii=False)
    filtered = client.post('/api/search/meaning', json={'q': 'что оплатить', 'kind': 'todo', 'list': 'Работа', 'status': 'active', 'after': '2026-10-02', 'before': '2026-10-02'}).json()
    assert [x['id'] for x in filtered['todos']] == [1] and not filtered['notes']
    assert client.get('/api/search', params={'q': 'счет', 'kind': 'todo', 'status': 'done'}).json()['todos'][0]['id'] == 2
    assert client.get('/api/search', params={'kind': 'note', 'after': '2026-10-01'}).json()['notes'][0]['id'] == 1
    assert client.get('/api/search', params={'q': 'счет', 'attachments': 'yes'}).json()['todos'] == []
    assert client.get('/api/search', params={'after': '2026-10-10', 'before': '2026-10-01'}).status_code == 422


def test_meaning_failure_returns_explicit_local_word_matches(records, monkeypatch):
    client, *_ = records
    monkeypatch.setattr(D, '_gpt_call', lambda _: {'content': 'Ошибка'})
    data = client.post('/api/search/meaning', json={'q': 'путешествие'}).json()
    assert data['warning'] and [x['id'] for x in data['notes']] == [2]
    client.headers['X-Telegram-Init-Data'] = 'uid:333'
    assert client.post('/api/search/meaning', json={'q': 'путешествие'}).json()['notes'] == []


def test_linked_reminder_receipt_retains_source_and_cannot_follow_reused_id(records):
    client, _, todos, _, database, _ = records
    key = client.post('/api/records/todo/1/prepare-link').json()['key']
    body = {'text': 'Сделать задачу', 'at_ts': int(time.time()) + 3600, 'link_to': {'type': 'todo', 'id': 1, 'key': key}}
    first = create(client, '/api/reminders', body, 'linked-reminder-00001').json()
    assert first['ok']
    assert create(client, '/api/reminders', body, 'linked-reminder-00001').json() == first
    assert client.get('/api/records/todo/1/links').json()['items'][0]['id'] == first['id']
    data = json.loads(todos.read_text());data['111']['Работа'][0] = {'id': 1, 'text': 'Новая задача'};todos.write_text(json.dumps(data))
    result = create(client, '/api/reminders', body, 'linked-reminder-00002')
    assert result.status_code == 422
    with sqlite3.connect(database) as conn:
        assert conn.execute('SELECT count(*) FROM reminders').fetchone()[0] == 1


def add_file(records, name, raw, mime):
    _client, notes, _, directory, *_ = records
    folder = directory / '1';folder.mkdir(parents=True, exist_ok=True)
    (folder / ('abc_' + name)).write_bytes(raw)
    data = json.loads(notes.read_text());data[0]['attachments'] = [{'id': 'abc', 'name': name, 'mime': mime, 'size': len(raw)}];notes.write_text(json.dumps(data))
    return '/api/records/note/1/attachments/abc/text'


def test_real_pdf_text_extraction_and_scanned_page_vision(records, monkeypatch):
    client, *_ = records
    doc = pymupdf.open();page = doc.new_page();page.insert_text((50, 50), 'Invoice 12345, amount 450');doc.new_page()
    raw = doc.tobytes();doc.close()
    url = add_file(records, 'invoice.pdf', raw, 'application/pdf')
    calls = []
    def vision(image, _):
        calls.append(image)
        return 'Текст скана', 'Fake vision'
    monkeypatch.setattr(OCR, 'vision', vision)
    result = client.post(url, json={'start': 1, 'end': 2}).json()
    assert result['ok'] and result['total_pages'] == 2
    assert 'Invoice 12345' in result['text'] and 'Текст скана' in result['text']
    assert len(calls) == 1 and calls[0]
    assert client.post(url, json={'start': 1, 'end': 4}).status_code == 422
    client.headers['X-Telegram-Init-Data'] = 'uid:333'
    assert client.post(url, json={}).status_code == 404


def test_image_ocr_preview_never_changes_source_and_bad_files_fail(records, monkeypatch):
    client, notes, *_ = records
    image = Image.new('RGB', (200, 100), 'white');stream = io.BytesIO();image.save(stream, format='PNG')
    url = add_file(records, 'test.png', stream.getvalue(), 'image/png');before = notes.read_bytes()
    monkeypatch.setattr(OCR, 'vision', lambda *_: ('Распознанный текст', 'Fake vision'))
    result = client.post(url, json={}).json()
    assert result['text'] == 'Распознанный текст' and notes.read_bytes() == before
    assert client.post('/api/records/note/1/attachments/other/text', json={}).status_code == 404
    add_file(records, 'bad.png', b'not an image', 'image/png')
    assert client.post(url, json={}).status_code == 503


def test_vision_requests_never_use_generic_text_fallback():
    request = httpx.Request('POST', 'https://api.groq.com/openai/v1/chat/completions',
        json={'messages': [{'role': 'user', 'content': [{'type': 'image_url', 'image_url': {'url': 'data:image/jpeg;base64,abc'}}]}]})
    assert D._groq_fb_body(request) is None


def test_rejected_or_truncated_vision_responses_are_not_presented_as_complete_text():
    for finish in ('length', 'tool_calls'):
        response = httpx.Response(200, json={'choices': [{'finish_reason': finish, 'message': {'content': '{"text":"partial"}'}}]})
        with pytest.raises(ValueError):
            OCR._content(response)


def test_legacy_todos_are_never_read_or_adopted_by_other_user(records):
    client, _, todos, *_ = records
    todos.write_text(json.dumps({'Работа': [{'id': 1, 'text': 'Старая задача владельца'}]}))
    assert client.get('/api/todos').json() == []
    assert client.put('/api/todos/1', json={'text': 'Забрать', 'list': 'Работа'}).json()['ok'] is False
    assert json.loads(todos.read_text())['Работа'][0]['text'] == 'Старая задача владельца'


def test_link_summary_uses_ids_instead_of_equal_text_and_conversion_retains_links(records):
    client, _, _todos, *_ = records
    assert link(client).json()['ok']
    data = client.get('/api/records/link-summary').json()
    assert data['items']['note:1']['count'] == 1 and not data['items']['note:1']['reminder']
    assert client.get('/api/records/link-summary').json()['items']['todo:1']['count'] == 1
    # A target replacement inherits relationships only through an explicit conversion.
    D._record_features.copy_links(111, 'note', D._record_features.get(111, 'note', 1), 'todo', 3)
    assert client.get('/api/records/todo/3/links').json()['items'][0]['id'] == 1
    assert client.get('/api/records/todo/1/links').json()['items'][1]['id'] == 3


def test_vision_fallback_selects_an_image_capable_free_model(records, monkeypatch, tmp_path):
    key = tmp_path / 'key.txt';key.write_text('synthetic-test-key')
    requests = []
    def handler(request):
        requests.append(request)
        if request.url.host == 'api.groq.com':
            return httpx.Response(404, json={'error': 'model unavailable'})
        if request.url.path.endswith('/models'):
            return httpx.Response(200, json={'data': [
                {'id': 'text-only:free', 'architecture': {'input_modalities': ['text']}, 'pricing': {'prompt': '0', 'completion': '0'}},
                {'id': 'qwen/test-vision:free', 'architecture': {'input_modalities': ['text', 'image']}, 'pricing': {'prompt': '0', 'completion': '0'}}]})
        body = json.loads(request.content)
        assert body['model'] == 'qwen/test-vision:free'
        assert body['messages'][1]['content'][1]['image_url']['url'].startswith('data:image/jpeg;base64,')
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': '{"text":"Текст изображения"}'}}]})
    real_client = httpx.Client
    monkeypatch.setattr(OCR.httpx, 'Client', lambda **options: real_client(transport=httpx.MockTransport(handler), timeout=10))
    monkeypatch.delenv('NPCORE_OCR_OR_MODEL', raising=False)
    text, provider = OCR.vision('synthetic-base64', {'_GROQ_KEY_PATH': str(key), '_OR_KEY_PATH': str(key), '_groq_proxy_url': lambda: None})
    assert text == 'Текст изображения' and provider == 'OpenRouter'
    assert len(requests) == 3


def test_ocr_cannot_follow_symlink_outside_attachment_directory(records, tmp_path):
    client, _, _, directory, *_ = records
    url = add_file(records, 'test.png', b'bytes', 'image/png')
    outside = tmp_path / 'outside.png';outside.write_bytes(b'outside')
    path = directory / '1' / 'abc_test.png';path.unlink();path.symlink_to(outside)
    assert client.post(url, json={}).status_code == 404


def test_recurring_reminder_keeps_exact_source_and_rejects_reused_identity(records):
    client, _, todos, _, database, _ = records
    with sqlite3.connect(database) as conn:
        columns = {row[1] for row in conn.execute('PRAGMA table_info(reminders)')}
        assert {'interval_seconds', 'weekday_time_hhmm'} <= columns
    key = client.post('/api/records/todo/1/prepare-link').json()['key']
    body = {'text': 'Вернуться к задаче', 'kind': 'weekdays', 'hhmm': '09:00',
        'link_to': {'type': 'todo', 'id': 1, 'key': key}}
    first = create(client, '/api/reminders/recurring', body, 'linked-recurring-00001').json()
    assert first['ok']
    assert create(client, '/api/reminders/recurring', body, 'linked-recurring-00001').json() == first
    assert client.get('/api/records/todo/1/links').json()['items'][0]['id'] == first['id']
    data = json.loads(todos.read_text())
    data['111']['Работа'][0] = {'id': 1, 'text': 'Другая задача'}
    todos.write_text(json.dumps(data))
    assert create(client, '/api/reminders/recurring', body, 'linked-recurring-00002').json()['ok'] is False
    with sqlite3.connect(database) as conn:
        assert conn.execute('SELECT count(*) FROM reminders').fetchone()[0] == 1


def test_link_rechecks_expected_identity_and_conversion_preserves_live_links(records):
    client, *_ = records
    assert link(client).json()['ok']
    # Source keys are supplied by the durable creation path, not the public target picker.
    with pytest.raises(D.HTTPException) as failure:
        D._record_features.link(111, {'type': 'note', 'id': 1, 'key': 'wrong'}, {'type': 'note', 'id': 2})
    assert failure.value.status_code == 409
    result = client.post('/api/convert', json={'from_type': 'note', 'id': 1, 'to_type': 'todo', 'list': 'Дом'}).json()
    assert result['ok'] and not result.get('warning')
    links = client.get(f"/api/records/todo/{result['id']}/links").json()['items']
    assert any(item['type'] == 'todo' and item['id'] == 1 for item in links)
    assert client.get('/api/records/note/1').status_code == 404


def test_done_filter_does_not_hide_notes_without_task_state(records):
    client, *_ = records
    result = client.get('/api/search', params={'q': 'подписка', 'status': 'done'}).json()
    assert [item['id'] for item in result['notes']] == [1]
    assert client.get('/api/search', params={'q': 'Работа', 'kind': 'check'}).json()['checks'][0]['text'] == 'Оплатить счет'


def test_search_metadata_filters_at_api_and_semantic_provider_failure(records, monkeypatch):
    client,*_=records
    result=client.get('/api/search',params={'q':'#ПЛАТЁЖ 01.10.2026'}).json()
    assert [x['id'] for x in result['notes']]==[1]
    assert result['notes'][0]['search_date_label']=='Создано'
    assert not client.get('/api/search',params={'q':'#плат'}).json()['notes']
    assert client.get('/api/search',params={'q':'2026-02-31'}).status_code==422
    def unavailable(*a,**k): raise RuntimeError('synthetic unavailable')
    monkeypatch.setattr(D,'_gpt_call',unavailable)
    exact=client.post('/api/search/meaning',json={'q':'#платёж 01.10.2026'}).json()
    assert [x['id'] for x in exact['notes']]==[1] and not exact['warning']
    fallback=client.post('/api/search/meaning',json={'q':'путешествие'}).json()
    assert [x['id'] for x in fallback['notes']]==[2] and fallback['warning']
    client.headers['X-Telegram-Init-Data']='uid:333'
    assert not client.get('/api/search',params={'q':'#платёж'}).json()['notes']

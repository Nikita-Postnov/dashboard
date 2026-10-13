"""Real decoder geometry, corrupt partial results, explicit totals, and provider contracts."""
import base64
import io
import json

import httpx
import pymupdf
import pytest
from PIL import Image, ImageDraw

import dashboard as D
import receipt_expenses as R
import receipt_ocr as OCR
from test_receipt_expenses import client as receipt_client, receipt

client = receipt_client


def output_image(value):
    return Image.open(io.BytesIO(base64.b64decode(value)))


def test_long_receipt_keeps_small_lines_and_bottom_total_in_overlapping_tiles(tmp_path):
    image = Image.new('RGB', (900, 7200), 'white')
    draw = ImageDraw.Draw(image)
    for y in range(0, 7200, 40):
        draw.text((20, y), 'PRODUCT 123.45', fill='black')
    draw.rectangle((0, 7170, 899, 7199), fill='black')
    path = tmp_path / 'long.png';image.save(path)
    parts = OCR.prepare(path)['pages'][0]['images']
    assert len(parts) == 3
    images = [output_image(part) for part in parts]
    assert all(850 <= part.width <= OCR.WIDTH and part.height <= OCR.TILE_HEIGHT for part in images)
    assert sum(part.height for part in images) - OCR.OVERLAP * 2 == OCR.MAX_HEIGHT
    assert images[-1].getpixel((400, images[-1].height - 10))[0] < 10
    # The old 1800px whole-image thumbnail reduced this receipt's width to just 225px.
    assert images[0].width >= 3 * 225


def test_exif_rotation_white_transparency_and_faint_print(tmp_path):
    path = tmp_path / 'rotated.jpg'
    original = Image.new('RGB', (300, 100), 'white')
    exif = original.getexif();exif[274] = 6
    original.save(path, exif=exif)
    rotated = output_image(OCR.prepare(path)['pages'][0]['images'][0])
    assert rotated.size == (100, 300)
    transparent = Image.new('RGBA', (100, 100), (0, 0, 0, 0))
    ImageDraw.Draw(transparent).rectangle((30, 30, 70, 70), fill=(180, 180, 180, 255))
    transparent.save(path, format='PNG')
    image = output_image(OCR.prepare(path)['pages'][0]['images'][0])
    assert image.getpixel((0, 0))[0] > 240
    assert image.getpixel((50, 50))[0] < 60


def test_pdf_sparse_text_layer_does_not_hide_scanned_receipt(tmp_path):
    image = Image.new('RGB', (400, 1800), 'white')
    ImageDraw.Draw(image).text((20, 1750), 'TOTAL 123.45 RUB', fill='black')
    stream = io.BytesIO();image.save(stream, format='PNG')
    path = tmp_path / 'receipt.pdf'
    with pymupdf.open() as document:
        page = document.new_page(width=400, height=1800)
        page.insert_image(page.rect, stream=stream.getvalue())
        page.insert_text((20, 20), 'INN')
        document.new_page().insert_text((20, 20), 'TOTAL 123.45 RUB')
        document.save(path)
    data = OCR.prepare(path, 1, 2)
    assert data['total_pages'] == 2 and 'images' in data['pages'][0]
    assert data['pages'][1]['text'] == 'TOTAL 123.45 RUB'
    assert len(data['pages'][0]['images']) <= 3


@pytest.mark.parametrize('kind', ['empty', 'corrupt', 'too_many_pixels', 'bad_pages', 'encrypted_pdf'])
def test_untrusted_decoder_limits_are_kept(tmp_path, kind):
    path = tmp_path / 'file'
    start, end = 1, 1
    if kind == 'empty':
        path.write_bytes(b'')
    elif kind == 'corrupt':
        path.write_bytes(b'not an image')
    elif kind == 'too_many_pixels':
        Image.new('1', (6000, 6000)).save(path, format='PNG')
    elif kind == 'bad_pages':
        Image.new('RGB', (10, 10)).save(path, format='PNG');start, end = 0, 4
    else:
        with pymupdf.open() as document:
            document.new_page()
            document.save(path, encryption=pymupdf.PDF_ENCRYPT_AES_256, owner_pw='owner', user_pw='user')
    with pytest.raises(ValueError):
        OCR.prepare(path, start, end)


def test_partial_error_preserves_other_fields_and_weighted_discounted_items(client, monkeypatch):
    data = receipt(day='10.10.2026', merchant='Магазин', amount='сломано', items=[
        {'name': 'Яблоки', 'quantity': '0,425', 'price': '200,00', 'amount': '80,00'},
        {'name': 'Хлеб', 'quantity': True, 'price': 'NaN', 'amount': '43,45'},
        {'name': None, 'amount': '999'}])
    monkeypatch.setattr(OCR, 'extract', lambda text, env: data)
    result = R.structure('10.10.2026\nЯблоки\nХлеб\nИТОГО 123,45 руб.', vars(D), 111)
    assert result['merchant'] == 'Магазин' and result['amount'] == '123.45'
    assert result['day'] == '2026-10-10' and len(result['items']) == 2
    assert result['items'][0]['quantity'] == '0.425' and result['items'][0]['amount'] == '80.00'
    assert result['items'][1]['quantity'] == '' and result['items'][1]['price'] == ''
    assert result['items_total'] == '123.45' and result['warnings'] and not result['reviewed']
    assert client.get('/api/expenses').json()['count'] == 0


@pytest.mark.parametrize('text,amount', [
    ('ИТОГО 100,00\nСУММА К ОПЛАТЕ 90,00\nНАЛИЧНЫМИ 1000,00\nСДАЧА 910,00', '90.00'),
    ('ИТОГО\n1\u202f234,56 ₽\nНДС 100,00', '1234.56'),
    ('TOTAL PAID 123.45 RUB\nTOTAL DISCOUNT 25.00\nCHANGE 50.00', '123.45'),
    ('ИТОГО СКИДКА 123,45\nСДАЧА 123,45\nНДС 123,45\n123,45', '123.45'),
])
def test_explicit_payable_total_wins_over_model_tendered_cash(client, monkeypatch, text, amount):
    monkeypatch.setattr(OCR, 'extract', lambda text, env: receipt(amount='123.45' if text.startswith('ИТОГО СКИДКА') else '999'))
    result = R.structure(text, vars(D), 111)
    assert R.number(result['amount']) == R.number(amount)


def test_conflicting_totals_do_not_select_an_arbitrary_receipt_total(client, monkeypatch):
    monkeypatch.setattr(OCR, 'extract', lambda text, env: receipt())
    result = R.structure('ИТОГО 123,45\nИТОГО 456,78', vars(D), 111)
    assert result['amount'] == '' and any('разных итогов' in warning for warning in result['warnings'])


@pytest.mark.parametrize('text', ['ИТОГО 123.45 USD', 'TOTAL 123.45 €', 'ВАЛЮТА: USD\nИТОГО 123.45', 'ВОЗВРАТ ПРИХОДА\nИТОГО 123,45'])
def test_raw_evidence_blocks_foreign_currency_and_refund_even_if_model_misses_it(client, monkeypatch, text):
    monkeypatch.setattr(OCR, 'extract', lambda text, env: receipt(currency='RUB', kind='sale'))
    result = R.structure(text, vars(D), 111)
    assert result['blocked']
    assert client.post('/api/expenses/receipts', json=dict(result, request_id='blocked-receipt-00001')).status_code == 422


def test_structure_failure_still_recovers_explicit_total_date_and_raw_text(client, monkeypatch):
    def failed(*args):
        raise ValueError('service unavailable')
    monkeypatch.setattr(OCR, 'extract', failed)
    raw = 'ДАТА: 10.10.2026 09:00\nИТОГО 123,45 RUB'
    result = R.structure(raw, vars(D), 111)
    assert result['amount'] == '123.45' and result['day'] == '2026-10-10'
    assert result['text'] == raw and result['items'] == [] and result['warnings']


@pytest.mark.parametrize('amount', ['0', '0.00', True, '-1', 'NaN', '1e999999'])
def test_invalid_total_does_not_erase_items_or_crash_review(client, monkeypatch, amount):
    monkeypatch.setattr(OCR, 'extract', lambda text, env: receipt(amount=amount))
    result = R.structure('Молоко 100,00\nХлеб 23,45', vars(D), 111)
    assert result['amount'] == '' and len(result['items']) == 2 and result['warnings']


def test_payment_amount_and_unsubstantiated_date_currency_require_review(client, monkeypatch):
    monkeypatch.setattr(OCR, 'extract', lambda text, env: receipt())
    result = R.structure('НАЛИЧНЫМИ 123,45\nМолоко 100,00\nХлеб 23,45', vars(D), 111)
    assert result['amount'] == '123.45'
    assert any('итогом' in warning for warning in result['warnings'])
    assert any('Дата не подтверждена' in warning for warning in result['warnings'])
    assert any('Валюта не подтверждена' in warning for warning in result['warnings'])


def test_duplicate_products_are_not_deduplicated_and_unreadable_digits_remain_flagged(client, monkeypatch):
    monkeypatch.setattr(OCR, 'extract', lambda text, env: receipt(amount='100', items=[
        {'name': 'Хлеб', 'quantity': '1', 'price': '50', 'amount': '50'},
        {'name': 'Хлеб', 'quantity': '1', 'price': '50', 'amount': '50'}]))
    result = R.structure('Хлеб 50,00\nХлеб 50,00\nИТОГО 100,00\n[неразборчиво]', vars(D), 111)
    assert len(result['items']) == 2 and result['warnings']


def test_two_month_day_order_and_invalid_optional_fields_never_erase_a_valid_total(client, monkeypatch):
    monkeypatch.setattr(OCR, 'extract', lambda text, env: receipt(day='2026-01-10', merchant=[], category={},
        items=[{'name': 'Хлеб', 'quantity': '1e9999', 'amount': '123.45'}], request_id='forged', reviewed=True))
    result = R.structure('01.10.2026\nИТОГО 123,45\nФН 999999999999999999999999.00', vars(D), 111)
    assert result['day'] == '2026-10-01' and result['amount'] == '123.45'
    assert result['merchant'] == '' and result['category'] in D._EXP_CAT and result['items'][0]['quantity'] == ''
    assert 'request_id' not in result and not result['reviewed'] and result['warnings']


@pytest.mark.parametrize('response', ['[]', '{}', '{"items":[]', '{"amount":"123","text":"\\u0000"}'])
def test_invalid_model_json_is_not_treated_as_a_complete_receipt(response):
    with pytest.raises(ValueError):
        OCR._json(httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': response}}]}))


def test_json_completion_fallback_keeps_temperature_zero_and_rejects_truncated_answers(monkeypatch, tmp_path):
    key = tmp_path / 'key';key.write_text('synthetic-test-key')
    calls = []
    def handler(request):
        if request.url.path.endswith('/models'):
            return httpx.Response(200, json={'data': [
                {'id': 'text-only:free', 'architecture': {'input_modalities': ['text']}, 'pricing': {'prompt': '0', 'completion': '0'}},
                {'id': 'qwen/vision:free', 'architecture': {'input_modalities': ['text', 'image']}, 'pricing': {'prompt': '0', 'completion': '0'}}]})
        payload = json.loads(request.content);calls.append(payload)
        assert payload['temperature'] == 0 and payload['response_format'] == {'type': 'json_object'}
        assert payload['messages'][0]['content'] == OCR.EXTRACT
        if request.url.host == 'api.groq.com':
            assert payload['max_completion_tokens'] == 12000
            return httpx.Response(200, json={'choices': [{'finish_reason': 'length', 'message': {'content': '{"amount":"123"}'}}]})
        assert payload['model'] == 'qwen/vision:free' and payload['max_tokens'] == 12000
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(receipt())}}]})
    original = httpx.Client
    monkeypatch.setattr(R.attachment_text.httpx, 'Client', lambda **options: original(transport=httpx.MockTransport(handler)))
    monkeypatch.delenv('NPCORE_OCR_OR_MODEL', raising=False)
    env = {'_GROQ_KEY_PATH': str(key), '_OR_KEY_PATH': str(key), '_groq_proxy_url': lambda: None}
    assert OCR.extract('untrusted receipt', env)['amount'] == '123.45'
    assert len(calls) == 2


def test_vision_batch_uses_ordered_images_and_specialized_receipt_instructions(monkeypatch):
    seen = []
    monkeypatch.setattr(R.attachment_text, 'complete', lambda messages, env: (seen.append(messages) or 'текст', 'synthetic'))
    assert R.attachment_text.vision(['top', 'middle', 'bottom'], {}, instructions=OCR.TRANSCRIBE)[0] == 'текст'
    messages = seen[0]
    assert messages[0]['content'] == OCR.TRANSCRIBE
    assert [part['image_url']['url'].split(',')[1] for part in messages[1]['content'][1:]] == ['top', 'middle', 'bottom']
    with pytest.raises(ValueError):
        R.attachment_text.vision(['x'] * 4, {})

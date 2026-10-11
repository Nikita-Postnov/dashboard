"""Conservative evidence checks and partial-field recovery; never balance by invention."""
import re
from datetime import date

MONEY = r'(?:\d{1,3}(?:[ \t\u00a0\u202f]\d{3})+|\d+)(?:[.,]\d{2})?'


def correct(body, text, today, categories, guess, number):
    warnings = []
    result = dict(body) if isinstance(body, dict) else {}
    result.pop('blocked', None)
    if not body:
        warnings.append('Не удалось разобрать чек целиком. Проверить поля по тексту')

    def numeric(value, label, quantity=False):
        if value in (None, ''):
            return ''
        if isinstance(value, str):
            value = re.sub(r'\s*(?:₽|руб\.?|RUB)$', '', value.strip(), flags=re.I)
        try:
            parsed = number(value, optional=True, quantity=quantity)
            return str(parsed) if parsed is not None else ''
        except ValueError:
            warnings.append('Не распознано поле: ' + label)
            return ''

    result['amount'] = numeric(result.get('amount'), 'итог')
    if result['amount'] and number(result['amount']) == 0:
        result['amount'] = ''
        warnings.append('Итог не распознан. Вписать сумму покупки')
    # Use only explicitly labelled, whole-line totals. Never substitute tendered cash or change.
    totals = []
    for priority, label in ((3, r'СУММА\s+К\s+ОПЛАТЕ|К\s+ОПЛАТЕ|TOTAL\s+PAID|TOTAL\s+DUE'),
                            (2, r'ИТОГО|ИТОГ|ВСЕГО|TOTAL|ОБЩАЯ\s+СУММА')):
        pattern = r'^[ \t]*(?:' + label + r')[ \t]*[:=]?[ \t]*(?:\n[ \t]*)?(' + MONEY + r')[ \t]*(?:₽|руб\.?|RUB)?[ \t]*$'
        for match in re.finditer(pattern, text, re.I | re.M):
            value = numeric(match[1], 'итог в тексте')
            if value and number(value) > 0:
                totals.append((priority, value))
    if totals:
        highest = max(item[0] for item in totals)
        values = {number(value) for priority, value in totals if priority == highest}
        if len(values) == 1:
            actual = values.pop()
            if result['amount'] and number(result['amount']) != actual:
                warnings.append('Итог исправлен по строке «К оплате» или «Итого». Проверить по чеку')
            result['amount'] = str(actual)
        else:
            result['amount'] = ''
            warnings.append('В тексте несколько разных итогов. Вписать итог покупки по чеку')
    elif result['amount']:
        # A digit appearing in a product, fiscal ID, payment or change cannot verify the total.
        warnings.append('Строка с итогом не распознана однозначно. Проверить сумму по чеку')

    merchant = result.get('merchant')
    if not isinstance(merchant, str) or '\x00' in merchant:
        merchant = ''
        warnings.append('Магазин не распознан')
    if len(merchant) > 120:
        warnings.append('Название магазина сокращено')
    result['merchant'] = merchant.strip()[:120]
    category = result.get('category')
    result['category'] = category if isinstance(category, str) and category in categories else guess(result['merchant'])
    if result['category'] not in categories:
        result['category'] = 'other'

    def day(value):
        if not isinstance(value, str):
            return None
        value = value.strip()
        match = re.fullmatch(r'(\d{2})[./-](\d{2})[./-](\d{4})', value)
        if match:
            value = f'{match[3]}-{match[2]}-{match[1]}'
        try:
            parsed = date.fromisoformat(value)
            return parsed if 2000 <= parsed.year and parsed <= today else None
        except ValueError:
            return None

    model_day = day(result.get('day'))
    date_pattern = r'^[ \t]*(?:ДАТА(?:\s+ПОКУПКИ|\s+ЧЕКА)?[ \t]*:?[ \t]*)?(\d{2}[./-]\d{2}[./-]\d{4}|\d{4}-\d{2}-\d{2})(?:[ T]+\d{2}:\d{2}(?::\d{2})?)?[ \t]*$'
    dates = {parsed for m in re.finditer(date_pattern, text, re.I | re.M) if (parsed := day(m[1]))}
    if len(dates) == 1:
        actual = dates.pop()
        if model_day and model_day != actual:
            warnings.append('Дата исправлена по тексту чека. Проверить дату')
        model_day = actual
    elif len(dates) > 1:
        warnings.append('В тексте несколько дат. Проверить дату покупки')
    if model_day is None:
        model_day = today
        warnings.append('Дата не распознана — поставлена сегодняшняя')
    elif not re.search(r'(?<!\d)(?:' + re.escape(model_day.isoformat()) + '|' +
                       model_day.strftime('%d') + r'[./-]' + model_day.strftime('%m') +
                       r'[./-]' + model_day.strftime('%Y') + r')(?!\d)', text):
        warnings.append('Дата не подтверждена в тексте. Проверить дату покупки')
    result['day'] = model_day.isoformat()

    currency = result.get('currency')
    if isinstance(currency, str):
        currency = currency.strip().upper()
        currency = 'RUB' if currency in ('RUB', '₽', 'РУБ', 'РУБ.') else currency
    currency_pattern = r'(?<![\w.,])' + MONEY + r'[ \t]*(RUB|РУБ\.?|₽|USD|EUR|GBP|KZT|BYN|CNY|€|\$|£)(?!\w)'
    currencies = {m[1].upper() for m in re.finditer(currency_pattern, text, re.I)}
    currencies.update(m[1].upper() for m in re.finditer(
        r'^\s*(?:ВАЛЮТА|CURRENCY)\s*:?[ \t]*(RUB|РУБ\.?|₽|USD|EUR|GBP|KZT|BYN|CNY|€|\$|£)\s*$', text, re.I | re.M))
    foreign = currencies - {'RUB', 'РУБ', 'РУБ.', '₽'}
    if foreign:
        result['blocked'] = 'В тексте указана другая валюта. Чек не сохраняется как расход в рублях'
    if not currency:
        currency = 'RUB'
    if not currencies:
        warnings.append('Валюта не подтверждена в тексте — проверить, что чек в рублях')
    if currency != 'RUB':
        result['blocked'] = 'Чек не в рублях. Автоматическая конвертация не выполняется'
    result['currency'] = 'RUB'
    kind = result.get('kind')
    if kind == 'refund' or re.search(r'^\s*(?:ВОЗВРАТ(?:\s+ПРИХОДА)?|REFUND)\s*$', text, re.I | re.M):
        result['blocked'] = 'Чек возврата не сохраняется как покупка'
    result['kind'] = 'sale'
    result.pop('note', None)
    # Never allow model-controlled fields to alter retries, source identity, or review acknowledgement.
    result = {key: result[key] for key in ('merchant', 'day', 'amount', 'currency', 'kind', 'category', 'blocked') if key in result}
    items = body.get('items', []) if isinstance(body, dict) else []
    if not isinstance(items, list):
        items = []
        warnings.append('Позиции не распознаны. Проверить их по тексту')
    if len(items) > 100:
        warnings.append('Распознаны первые 100 позиций. Проверить полноту чека')
    lines = []
    for index, item in enumerate(items[:100], 1):
        name = item.get('name') if isinstance(item, dict) else None
        if not isinstance(name, str) or not name.strip() or '\x00' in name:
            warnings.append(f'Позиция {index} не распознана. Добавить её вручную')
            continue
        if len(name) > 200:
            warnings.append(f'Название позиции {index} сокращено')
        line = {'name': name.strip()[:200]}
        for field in ('quantity', 'price', 'amount'):
            label = {'quantity': 'количество', 'price': 'цена', 'amount': 'сумма'}[field]
            line[field] = numeric(item.get(field), f'{label} у позиции {index}', field == 'quantity')
        lines.append(line)
    if '[неразборчиво]' in text.lower():
        warnings.append('На чеке есть неразборчивые фрагменты. Проверить позиции и суммы')
    result.update(items=lines, text=text, reviewed=False)
    return result, list(dict.fromkeys(warnings))

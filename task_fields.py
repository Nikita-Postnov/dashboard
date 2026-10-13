"""Optional task planning fields, shared by online and queued creation."""
from datetime import datetime
from zoneinfo import ZoneInfo
import re

PRIORITIES = ('low', 'normal', 'high')
MSK = ZoneInfo('Europe/Moscow')


def normalize(body, partial=False):
    result = {}
    if 'subtasks' in body:
        result['subtasks'] = subtasks(body['subtasks'])
    if not partial or 'priority' in body:
        value = body.get('priority', 'normal')
        if value not in PRIORITIES:
            raise ValueError('Выбрать важность: низкая, обычная или высокая')
        result['priority'] = value
    if not partial or 'deadline_at' in body:
        value = body.get('deadline_at')
        if value in (None, ''):
            value = None
        elif type(value) is int:
            if not 946684800 <= value <= 4102444800:
                raise ValueError('Неверный срок задачи')
        elif isinstance(value, str):
            try:
                parsed = datetime.strptime(value, '%Y-%m-%dT%H:%M')
                if parsed.year < 2000 or parsed.year > 2099:
                    raise ValueError
                value = int(parsed.replace(tzinfo=MSK).timestamp())
            except ValueError:
                raise ValueError('Неверный срок задачи') from None
        else:
            raise ValueError('Неверный срок задачи')
        result['deadline_at'] = value
    return result


def subtasks(values):
    if not isinstance(values, list) or len(values) > 50:
        raise ValueError('В задаче может быть до 50 шагов')
    result, seen = [], set()
    for item in values:
        if not isinstance(item, dict) or set(item) != {'id', 'text', 'done'}:
            raise ValueError('Неверный шаг задачи')
        sid, text, done = item['id'], item['text'], item['done']
        if not isinstance(sid, str) or not re.fullmatch(r'[a-f0-9]{32}', sid) or sid in seen:
            raise ValueError('Неверный или повторяющийся номер шага')
        if not isinstance(text, str) or not text.strip() or len(text) > 500 or type(done) is not bool:
            raise ValueError('У шага нужен текст до 500 символов и отметка выполнения')
        seen.add(sid)
        result.append({'id': sid, 'text': text.strip(), 'done': done})
    return result


def timestamp(value):
    """Read older tasks without requiring a migration."""
    try:
        return normalize({'deadline_at': value})['deadline_at']
    except (ValueError, TypeError):
        return None


def order(item):
    deadline = timestamp(item.get('deadline_at'))
    return (bool(item.get('done')), -(item.get('priority') == 'high'),
            deadline is None, deadline or 0)

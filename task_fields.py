"""Optional task planning fields, shared by online and queued creation."""
from datetime import datetime
from zoneinfo import ZoneInfo

PRIORITIES = ('low', 'normal', 'high')
MSK = ZoneInfo('Europe/Moscow')


def normalize(body, partial=False):
    result = {}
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

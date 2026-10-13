"""Group fresh log events with their exception cause instead of traceback headers."""
import re

HEADER = re.compile(r'^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)(?:,\d+)?\s*\|\s*(\w+)\s*\|\s*(.*)$')
CAUSE = re.compile(r'^[\w.]+(?:Error|Exception|Timeout|TimedOut|Conflict|Forbidden|BadRequest|RetryAfter|InvalidToken|NetworkError):\s*.+$')


def grouped_errors(log, fresh, noise, mask, limit=10):
    events, current = [], None
    for raw in log.splitlines():
        line = raw.strip()
        header = HEADER.match(line)
        if header:
            current = None
            if header[2] in ('ERROR', 'CRITICAL') and fresh(line) and not noise(line):
                current = {'time': header[1], 'message': header[3], 'cause': ''}
                events.append(current)
        elif current and CAUSE.match(line):
            # Last exception in a chained traceback is the outward-facing cause.
            current['cause'] = line
    groups = {}
    for event in events:
        message, cause = mask(event['message']), mask(event['cause'])
        key = (message, cause)
        previous = groups.pop(key, None)
        groups[key] = {'src': 'TG', 'text': message[:300], 'detail': cause[:800],
                       'time': event['time'], 'count': (previous or {}).get('count', 0) + 1}
    return list(reversed(list(groups.values())))[:limit]

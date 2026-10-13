import asyncio

from system_diagnostics import grouped_errors

import dashboard as D


def parse(log):
    return grouped_errors(log, lambda line: '2026' in line, lambda line: False, D._mask_secrets)


def test_polling_tracebacks_grouped_with_actual_cause():
    log = '\n'.join(f'2026-10-10 12:43:0{i},001 | ERROR | Exception happened while polling updates.\n'
        'Traceback (most recent call last):\n  File "client.py", line 10\n'
        'httpx.ConnectError: proxy refused\ntelegram.error.NetworkError: httpx.ConnectError: proxy refused'
        for i in range(3))
    items = parse(log)
    assert len(items) == 1 and items[0]['count'] == 3
    assert items[0]['time'].endswith('02') and 'proxy refused' in items[0]['detail']


def test_new_info_header_ends_traceback_and_distinct_causes_stay_separate():
    items = parse('2026-10-10 12:00:00,001 | ERROR | polling\n'
                  'telegram.error.TimedOut: timeout\n'
                  '2026-10-10 12:01:00,001 | INFO | OK\nValueError: unrelated\n'
                  '2026-10-10 12:02:00,001 | ERROR | polling\ntelegram.error.Conflict: other poller')
    assert len(items) == 2 and items[1]['detail'] == 'telegram.error.TimedOut: timeout'


def test_stale_tracebacks_ignored_and_credentials_hidden():
    assert parse('2025-10-10 12:00:00,001 | ERROR | old\nValueError: old') == []
    item = parse('2026-10-10 12:00:00,001 | ERROR | polling\n'
                 'httpx.ConnectError: socks5://user:password@host:1080 gsk_verysecret')[-1]
    assert 'password' not in item['detail'] and 'gsk_' not in item['detail']


def test_get_errors_keeps_traceback_for_parser(monkeypatch):
    async def run(cmd):
        if 'run.log' in cmd:
            return '2026-10-10 12:00:00,001 | ERROR | polling\ntelegram.error.NetworkError: refused'
        return ''
    monkeypatch.setattr(D, '_run', run)
    monkeypatch.setattr(D, '_is_fresh_error', lambda *_: True)
    items = asyncio.run(D.get_errors())
    assert items[0]['detail'] == 'telegram.error.NetworkError: refused'

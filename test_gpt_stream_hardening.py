"""NPCore GPT stream regression tests: offline, no API keys or network."""
import asyncio
import json
import threading
from unittest.mock import patch

import httpx
import pytest

import miniapp_ai_resilience as R
import dashboard as D


class FakeResponse:
    status_code = 200
    headers = {}

    def __init__(self, chunks, code=200):
        self.chunks = chunks
        self.status_code = code

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return None

    def iter_lines(self):
        for chunk in self.chunks:
            yield chunk


class FakeClient:
    calls = []
    streams = []

    def __init__(self, **kwargs):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return None

    def stream(self, method, url, headers, json):
        self.calls.append((method, url, headers, json))
        return self.streams.pop(0)


def _packet(content=None, model='mock-model'):
    return 'data: ' + json.dumps({'model': model, 'choices': [{'delta': {'content': content}}]})


@pytest.fixture(autouse=True)
def clean():
    R._COOLDOWNS.clear()
    FakeClient.calls = []
    FakeClient.streams = []
    yield
    R._COOLDOWNS.clear()


def _run(prompt, *, model='openrouter', stop=None):
    with patch.object(R, '_key', return_value='TEST-KEY'):
        return list(R.stream_answer([{'role': 'user', 'content': prompt}], model,
                                    cancel=stop, client_factory=FakeClient))


def test_real_multiple_provider_deltas():
    FakeClient.streams = [FakeResponse([_packet('Привет'), _packet(', мир'), 'data: [DONE]'])]
    events = _run('Привет')
    assert [e.get('delta') for e in events if 'delta' in e] == ['Привет', ', мир']
    assert events[-1] == {'done': True, 'model': 'mock-model'}
    assert FakeClient.calls[0][3]['stream'] is True
    assert 'TEST-KEY' in FakeClient.calls[0][2]['Authorization']


def test_fallback_only_before_output():
    FakeClient.streams = [FakeResponse([], code=429), FakeResponse([_packet('Резерв'), 'data: [DONE]'])]
    events = _run('Привет')
    assert any(e.get('delta') == 'Резерв' for e in events)
    assert len(FakeClient.calls) == 2


def test_partial_stream_never_retries_provider():
    FakeClient.streams = [FakeResponse([_packet('часть ответа')])]
    with pytest.raises(R.AIUnavailable, match='Частичный ответ'):
        _run('Привет')
    assert len(FakeClient.calls) == 1


def test_one_sentence_format_is_not_leaked_early():
    FakeClient.streams = [FakeResponse([_packet('Конечно! '), _packet('Первое предложение. Второе предложение.'), 'data: [DONE]'])]
    events = _run('Ответь одним предложением')
    chunks = [e['delta'] for e in events if 'delta' in e]
    assert len(chunks) == 1
    assert 'Второе предложение' not in chunks[0]
    assert events[-1]['done'] is True


def test_cancel_prevents_provider_call():
    stopped = threading.Event()
    stopped.set()
    assert _run('Привет', stop=stopped) == []
    assert FakeClient.calls == []


def test_sse_engine_relay_and_done():
    async def collect():
        events = []
        async for part in D._gpt_stream_gen([{'role': 'user', 'content': 'Привет'}]):
            if part.startswith('data: '):
                events.append(json.loads(part[6:]))
        return events

    items = [{'delta': 'часть 1'}, {'delta': 'часть 2'}, {'done': True, 'model': 'mock'}]
    with patch.object(R, 'stream_answer', return_value=iter(items)):
        events = asyncio.run(collect())
    assert events[0] == {'status': 'processing'}
    assert [x['delta'] for x in events if 'delta' in x] == ['часть 1', 'часть 2']
    assert events[-1]['done']
    assert events[-1]['model'] == 'mock'


def test_sse_failure_does_not_expose_internal_details():
    async def collect():
        events=[]
        async for part in D._gpt_stream_gen([{'role':'user','content':'Hi'}]):
            if part.startswith('data: '):
                events.append(json.loads(part[6:]))
        return events
    with patch.object(R, 'stream_answer', side_effect=RuntimeError('SECRET')):
        events=asyncio.run(collect())
    assert events[-1]['done']
    assert 'SECRET' not in events[-1]['error']

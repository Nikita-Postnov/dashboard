import logging
import httpx
import pytest
import attachment_text as A


def test_provider_failures_report_status_without_leaking_keys_or_response(tmp_path, monkeypatch, caplog):
    key = tmp_path / 'key'
    key.write_text('secret-key-not-for-logs')
    monkeypatch.setenv('NPCORE_OCR_OR_MODEL', 'test/model')
    class Client:
        def __init__(self, **kwargs): pass
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def post(self, url, **kwargs):
            return httpx.Response(400 if 'groq' in url else 429,
                                  json={'error': 'private colleague data secret-key-not-for-logs'},
                                  request=httpx.Request('POST', url))
    monkeypatch.setattr(A.httpx, 'Client', Client)
    env = {'_groq_proxy_url': lambda: None, '_GROQ_KEY_PATH': key, '_OR_KEY_PATH': key}
    with caplog.at_level(logging.WARNING), pytest.raises(ValueError) as error:
        A.complete([{'role': 'user', 'content': 'private colleague data'}], env)
    assert 'Groq — HTTP 400' in str(error.value)
    assert 'OpenRouter — HTTP 429' in str(error.value)
    assert 'OCR Groq failed: HTTP 400' in caplog.text
    assert 'OCR OpenRouter failed: HTTP 429' in caplog.text
    for output in (str(error.value), caplog.text):
        assert 'private colleague data' not in output
        assert 'secret-key-not-for-logs' not in output


@pytest.mark.parametrize('error, expected', [
    (httpx.ReadTimeout('private address'), 'таймаут'),
    (httpx.ConnectError('private address'), 'ошибка соединения'),
    (FileNotFoundError('/private/key'), 'ключ недоступен'),
    (ValueError('private response'), 'некорректный ответ'),
])
def test_failure_codes_do_not_include_exception_details(error, expected):
    assert A._failure_code(error, None) == expected

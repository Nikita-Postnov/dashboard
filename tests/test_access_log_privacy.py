"""Synthetic credentials only: verify real Uvicorn log formatting and integration."""
import ast
import io
import logging
from pathlib import Path

import pytest
from uvicorn.logging import AccessFormatter

import access_log_privacy as privacy


@pytest.mark.parametrize("target,expected", [
    ("/api/reminders/1/attach/abc?tgauth=FAKE%26sign%3DSYNTHETIC", "/api/reminders/1/attach/abc"),
    ("/api/health/watch?key=FAKE_WATCH_KEY", "/api/health/watch"),
    ("/api/data?vkauth=SYNTHETIC&token=FAKE", "/api/data"),
    ("/api/data?search=synthetic-private-text", "/api/data"),
    ("/api/health", "/api/health"),
    ("/api/path%3Fencoded?key=FAKE", "/api/path%3Fencoded"),
])
def test_actual_uvicorn_formatter(target, expected):
    record = logging.LogRecord("uvicorn.access", logging.INFO, __file__, 1,
                               '%s - "%s %s HTTP/%s" %d',
                               ("127.0.0.1:1", "GET", target, "1.1", 200), None)
    assert privacy.QuerylessAccessFilter().filter(record)
    rendered = AccessFormatter('%(client_addr)s - "%(request_line)s" %(status_code)s',
                               use_colors=False).format(record)
    assert f'"GET {expected} HTTP/1.1" 200' in rendered
    assert "FAKE" not in rendered and "SYNTHETIC" not in rendered
    assert "synthetic-private-text" not in rendered


def test_unfamiliar_record_dropped():
    record = logging.LogRecord("uvicorn.access", logging.INFO, __file__, 1,
                               "unstructured ?key=FAKE", (), None)
    assert not privacy.QuerylessAccessFilter().filter(record)


def test_install_is_idempotent_and_live_logger_filters():
    logger = logging.getLogger("uvicorn.access")
    original = list(logger.filters)
    try:
        for existing in list(logger.filters):
            logger.removeFilter(existing)
        privacy.install()
        privacy.install()
        assert len(logger.filters) == 1
        record = logging.LogRecord("uvicorn.access", logging.INFO, __file__, 1,
                                   '%s - "%s %s HTTP/%s" %d',
                                   ("client", "GET", "/test?key=FAKE", "1.1", 200), None)
        assert logger.filter(record)
        assert "FAKE" not in record.getMessage()
    finally:
        for existing in list(logger.filters):
            logger.removeFilter(existing)
        for existing in original:
            logger.addFilter(existing)


def test_dashboard_installs_filter_on_import():
    tree = ast.parse((Path(__file__).resolve().parents[1] / "dashboard.py").read_text())
    calls = [n.value for n in tree.body if isinstance(n, ast.Expr)]
    assert any(isinstance(c, ast.Call) and ast.unparse(c.func) == "access_log_privacy.install"
               for c in calls)

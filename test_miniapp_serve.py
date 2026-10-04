"""MiniApp отдаётся сжатым и с ETag: на слабом 4G страница (~630 КБ) грузилась десятки секунд.

gzip — в ~4 раза меньше; ETag + no-cache — повторное открытие без изменений = 304 без тела,
а после правки файла ETag другой и приходит новая версия (не залипает старая).
"""
import gzip
import os
import shutil
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

HERE = os.path.dirname(os.path.abspath(__file__))


def _client(monkeypatch, path):
    real = D._app_html_response
    monkeypatch.setattr(D, "_app_html_response", lambda req, _p: real(req, path))
    return TestClient(D.app)


def test_gzip_etag_304_and_new_version(monkeypatch, tmp_path):
    f = tmp_path / "miniapp.html"
    shutil.copy(os.path.join(HERE, "miniapp.html"), f)
    raw = f.read_bytes()
    c = _client(monkeypatch, str(f))

    r = c.get("/miniapp", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200 and r.headers["content-encoding"] == "gzip"
    assert r.content == raw                                    # httpx распаковал — байт в байт
    size_gz = int(r.headers["content-length"])
    assert size_gz < len(raw) / 3, (size_gz, len(raw))
    et = r.headers["etag"]
    assert r.headers["cache-control"] == "no-cache" and "no-store" not in r.headers["cache-control"]

    r = c.get("/miniapp", headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in r.headers and r.content == raw

    r = c.get("/miniapp", headers={"If-None-Match": et, "Accept-Encoding": "gzip"})
    assert r.status_code == 304 and r.content == b""

    f.write_bytes(raw.replace(b"</body>", b"<!-- v2 --></body>", 1))   # «деплой»
    os.utime(f, (1, 2_000_000_000))
    r = c.get("/miniapp", headers={"If-None-Match": et, "Accept-Encoding": "gzip"})
    assert r.status_code == 200 and b"<!-- v2 -->" in r.content and r.headers["etag"] != et


def test_vkapp_same_page(monkeypatch, tmp_path):
    f = tmp_path / "miniapp.html"
    f.write_text("<html><body>x</body></html>", encoding="utf-8")
    c = _client(monkeypatch, str(f))
    r = c.get("/vkapp")
    assert r.status_code == 200 and b"<body>x" in r.content and r.headers.get("etag")

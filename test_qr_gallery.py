"""📷 QR из галереи: jsQR лежит у нас (/miniapp/jsqr.js), кнопки «Камерой / Галерея», меню выбора."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D
from fastapi.testclient import TestClient

HTML = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read()


def test_jsqr_served_gzip_cached_without_auth():
    c = TestClient(D.app)
    r = c.get("/miniapp/jsqr.js?v=1.4.0", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/javascript")
    assert r.headers.get("content-encoding") == "gzip" and "max-age=2592000" in r.headers["cache-control"]
    assert "jsQR 1.4.0" in r.text and "Apache-2.0" in r.text and len(r.text) > 100000
    et = r.headers["etag"]
    assert c.get("/miniapp/jsqr.js", headers={"If-None-Match": et}).status_code == 304


def test_gallery_ui_wired():
    assert "QRGALLERY v1" in HTML
    assert 'id="today-qr-cam"' in HTML and 'id="today-qr-gal"' in HTML and "todayQrGallery()" in HTML
    assert "window.qrPickImage = function (onText)" in HTML and "inp.accept = 'image/*'" in HTML
    assert "'/miniapp/jsqr.js?v=1.4.0'" in HTML and "BarcodeDetector" in HTML
    assert "📷 Сканировать камерой" in HTML and "🖼 Выбрать из галереи" in HTML
    # кнопки QR больше не прячутся на ПК: там работает выбор картинки
    assert "(_qrAny() ? '<div class=\"row\" style=\"margin-top:0\">" in HTML
    assert "qb.style.display = _qrAny() ? '' : 'none'" in HTML

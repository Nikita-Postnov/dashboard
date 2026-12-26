"""🔍 Приближение картинок: у MiniApp зум страницы выключен (user-scalable=no),
поэтому у окон просмотра свой зум. Проверяем, что он подключён в оба окна."""
import os
import re

HTML = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp.html"), encoding="utf-8").read()


def test_zoom_module_present():
    assert "IMGZOOM v1" in HTML and "window._imgZoom = function (stage, img, opts)" in HTML
    for ev in ("pointerdown", "pointermove", "pointerup", "pointercancel", "wheel", "dblclick"):
        assert f"stage.addEventListener('{ev}'" in HTML, ev


def test_attach_lightbox_uses_zoom():
    i = HTML.index("window.openAttachLightbox = function (")
    body = HTML[i:i + 6000]
    assert re.search(r"window\._imgZoom\(\s*stage,\s*img\b", body)
    assert "zoom.zoomIn()" in body and "zoom.zoomOut()" in body
    assert "можно зажать картинку" not in HTML          # старая подсказка обещала то, чего не было


def test_storage_preview_uses_zoom():
    storage = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "miniapp_storage_tools.js"), encoding="utf-8").read()
    i = storage.index("window._storagePreview=function")
    assert "window._imgZoom(_zs" in storage[i:i + 2500]

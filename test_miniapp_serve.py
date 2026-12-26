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


def test_version_follows_deploy(monkeypatch, tmp_path):
    """LIVEUPDATE v1: /miniapp/version = ETag страницы, после «деплоя» меняется; без initData, без кеша."""
    f = tmp_path / "miniapp.html"
    shutil.copy(os.path.join(HERE, "miniapp.html"), f)
    monkeypatch.setattr(D, "_MINIAPP_HTML", str(f))
    c = TestClient(D.app)
    r = c.get("/miniapp/version")
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    v1 = r.json()["v"]
    assert v1 and c.get("/miniapp").headers["etag"].strip('"') == v1
    f.write_bytes(f.read_bytes().replace(b"</body>", b"<!-- v2 --></body>", 1))
    os.utime(f, (1, 2_000_000_000))
    v2 = c.get("/miniapp/version").json()["v"]
    assert v2 and v2 != v1 and c.get("/miniapp").headers["etag"].strip('"') == v2


def test_liveupdate_client():
    h = open(os.path.join(HERE, "miniapp.html"), encoding="utf-8").read()
    for s in ("LIVEUPDATE v1", "fetch('/miniapp/version'", "setInterval(_appVerCheck, 60000)", "visibilitychange",
              "🔄 Обновление — открыть", "appUpdTried", "_appUpdRestore"):
        assert s in h, s



def test_today_shared_widget_asset(monkeypatch):
    """Модуль нескольких общих списков действительно доступен MiniApp."""
    monkeypatch.setattr(D, "_MINIAPP_HTML", os.path.join(HERE, "miniapp.html"))
    with TestClient(D.app) as client:
        page = client.get("/miniapp", headers={"Accept-Encoding": "identity"})
        assert page.status_code == 200
        assert b'/miniapp/today-shared-widget.js' in page.content
        response = client.get("/miniapp/today-shared-widget.js")
        assert response.status_code == 200
        assert "javascript" in response.headers["content-type"]
        assert "window.loadSharedWidget" in response.text
        assert "window.shWidgetAdd" in response.text
        assert "window.shWidgetRemove" in response.text
        cached = client.get(
            "/miniapp/today-shared-widget.js",
            headers={"If-None-Match": response.headers["etag"]},
        )
        assert cached.status_code == 304



def test_overview_module_is_served_and_delivery_route_is_private(monkeypatch):
    """The candidate JS loads from the MiniApp origin; journal requires auth."""
    monkeypatch.setattr(D, "_MINIAPP_HTML", os.path.join(HERE, "miniapp.html"))
    with TestClient(D.app) as client:
        page = client.get("/miniapp", headers={"Accept-Encoding": "identity"})
        assert page.status_code == 200
        assert b'/miniapp/overview.js' in page.content
        result = client.get("/miniapp/overview.js")
        assert result.status_code == 200
        assert "javascript" in result.headers["content-type"]
        assert "window.NPMiniappOverview" in result.text
        cache = client.get(
            "/miniapp/overview.js",
            headers={"If-None-Match": result.headers["etag"]},
        )
        assert cache.status_code == 304
        denied = client.get("/api/delivery/reminders")
        assert denied.status_code == 403


def test_productivity_panel_assets_and_private_api(monkeypatch):
    """New compact Today panel is versioned and the API is never public."""
    monkeypatch.setattr(D, "_MINIAPP_HTML", os.path.join(HERE, "miniapp.html"))
    with TestClient(D.app) as client:
        page = client.get("/miniapp", headers={"Accept-Encoding": "identity"})
        assert page.status_code == 200
        assert b'/miniapp/productivity.js' in page.content
        result = client.get("/miniapp/productivity.js")
        assert result.status_code == 200
        assert "javascript" in result.headers["content-type"]
        assert "window.NPProductivity" in result.text
        not_modified = client.get("/miniapp/productivity.js",
                                  headers={"If-None-Match":result.headers["etag"]})
        assert not_modified.status_code == 304
        for url in ("/api/productivity/projects", "/api/productivity/goals",
                    "/api/productivity/rules", "/api/productivity/plan?day=2026-11-18"):
            response = client.get(url)
            assert response.status_code == 403

def test_aiops_status_asset_injected_into_miniapp(monkeypatch):
    monkeypatch.setattr(D, "_MINIAPP_HTML", os.path.join(HERE, "miniapp.html"))
    with TestClient(D.app) as client:
        page = client.get("/miniapp", headers={"Accept-Encoding": "identity"})
        assert page.status_code == 200
        assert page.content.count(b'/miniapp/aiops-status.js') == 1
        script = client.get("/miniapp/aiops-status.js")
        assert script.status_code == 200
        assert "javascript" in script.headers["content-type"]
        assert "window.NPAIOpsProviderStatus" in script.text
        cached = client.get(
            "/miniapp/aiops-status.js", headers={"If-None-Match": script.headers["etag"]}
        )
        assert cached.status_code == 304
        assert client.get("/api/aiops/status").status_code == 403


def test_module_only_change_invalidates_version_and_records_url(monkeypatch, tmp_path):
    import re
    from miniapp_asset_manifest import asset_paths
    page = tmp_path / "miniapp.html"
    page.write_bytes(open(os.path.join(HERE, "miniapp.html"), "rb").read())
    for module in asset_paths(HERE):
        shutil.copy(module, tmp_path / module.name)
    monkeypatch.setattr(D, "_MINIAPP_HTML", str(page))
    monkeypatch.setattr(D, "__file__", str(tmp_path / "dashboard.py"))
    client = TestClient(D.app)
    first = client.get("/miniapp")
    first_version = client.get("/miniapp/version").json()["v"]
    first_url = re.search(rb'/miniapp/records\.js\?v=[a-f0-9]+', first.content).group()
    # Previously only eight modules were tracked; Next was not among them.
    module = tmp_path / "miniapp_next.js"
    module.write_bytes(module.read_bytes() + b"\n// synthetic module-only deployment\n")
    second = client.get("/miniapp", headers={"If-None-Match": first.headers["etag"]})
    second_url = re.search(rb'/miniapp/records\.js\?v=[a-f0-9]+', second.content).group()
    assert second.status_code == 200 and second.headers["etag"] != first.headers["etag"]
    assert client.get("/miniapp/version").json()["v"] != first_version
    assert second_url != first_url
    assert client.get("/miniapp", headers={"If-None-Match": second.headers["etag"]}).status_code == 304


def test_vault_tools_is_static_but_vault_api_is_private(monkeypatch):
    import re
    monkeypatch.setattr(D, "_MINIAPP_HTML", os.path.join(HERE, "miniapp.html"))
    with TestClient(D.app) as client:
        page = client.get("/miniapp")
        url = re.search(rb'/miniapp/vault-tools\.js\?v=[a-f0-9]{16}', page.content).group().decode()
        assert b"TOTP2FA v1:" not in page.content
        module = client.get(url)
        assert module.status_code == 200 and "javascript" in module.headers["content-type"]
        assert module.content == open(os.path.join(HERE, "miniapp_vault_tools.js"), "rb").read()
        assert client.get(url, headers={"If-None-Match": module.headers["etag"]}).status_code == 304
        assert client.get("/api/vault/meta").status_code == 403


def test_cold_module_assets_are_versioned_gzipped_and_revalidated(monkeypatch):
    import re
    from pathlib import Path
    from miniapp_asset_manifest import asset_digest, asset_paths
    monkeypatch.setattr(D, "_MINIAPP_HTML", os.path.join(HERE, "miniapp.html"))
    client = TestClient(D.app)
    page = client.get("/miniapp")
    assert page.status_code == 200
    digest = asset_digest(asset_paths(HERE))[:16]
    for name in ("reference", "watch", "words", "storage-tools", "performance"):
        route = f"/miniapp/{name}.js?v={digest}"
        assert route.encode() in page.content
        response = client.get(route, headers={"Accept-Encoding": "gzip"})
        assert response.status_code == 200
        assert response.headers["content-encoding"] == "gzip"
        assert response.headers["cache-control"] == "no-cache"
        assert "javascript" in response.headers["content-type"]
        asset = Path(HERE) / ("miniapp_" + name.replace("-", "_") + ".js")
        assert response.content == asset.read_bytes()
        assert client.get(route, headers={"If-None-Match": response.headers["etag"]}).status_code == 304
    # Static code is public just like existing lazy modules; its private APIs are not.
    for route in ("/api/watch", "/api/words", "/api/storage/list"):
        assert client.get(route).status_code == 403

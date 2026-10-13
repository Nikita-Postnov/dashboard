"""Тесты /api/system: агрегация состояния VPS."""
import sys, os, asyncio
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D


def test_api_system_structure():
    """Эндпоинт возвращает все секции."""
    r = asyncio.run(D.api_system())
    assert "services" in r
    assert "system" in r
    assert "healthchecks" in r
    assert "errors" in r
    assert "ts" in r


def test_services_list():
    """Сервисы: список с name/active."""
    r = asyncio.run(D.api_system())
    svcs = r["services"]
    assert isinstance(svcs, list) and svcs
    for s in svcs:
        assert "name" in s and "active" in s
        assert isinstance(s["active"], bool)
    names = {s["name"] for s in svcs}
    assert "united_bot" in names


def test_system_metrics_present():
    """Метрики: cpu/mem/disk/uptime/load заполнены."""
    r = asyncio.run(D.api_system())
    sysinfo = r["system"]
    for k in ("cpu", "mem", "disk", "uptime", "load"):
        assert k in sysinfo


def test_cpu_is_numeric():
    """CPU — число с точкой (не 'us,%' и не запятая)."""
    r = asyncio.run(D.api_system())
    cpu = r["system"]["cpu"]
    assert "," not in cpu, f"локаль ломает формат: {cpu!r}"
    float(cpu)  # не должно кинуть


def test_healthchecks_shape():
    """Heartbeat: tg/vk с age и ok."""
    r = asyncio.run(D.api_system())
    hc = r["healthchecks"]
    for k in ("tg", "vk"):
        assert k in hc
        assert "age" in hc[k] and "ok" in hc[k]


def test_errors_exclude_info_lines():
    """Ошибки не содержат INFO-строк (например 'Error handler initialized')."""
    errs = asyncio.run(D.get_errors(10))
    for e in errs:
        assert "INFO" not in e["text"], f"INFO просочился: {e['text']!r}"


def test_restart_rejects_unknown_service():
    """Рестарт разрешён только для ботов."""
    r = asyncio.run(D.restart_service("nginx"))
    assert r.get("error") == "unknown service"


def test_restart_path_requires_auth():
    """/restart/ должен быть под auth-барьером (не только /api/).

    Регресс: раньше middleware проверял только /api/*, и рестарт ботов
    был доступен без initData любому, кто знал URL.
    """
    import inspect
    src = inspect.getsource(D._admin_gate)
    assert "/restart/" in src, "путь /restart/ не защищён middleware"


def test_restart_uses_no_block():
    """Рестарт неблокирующий — иначе тяжёлый бот не успевает за таймаут."""
    import inspect
    src = inspect.getsource(D.restart_service)
    assert "--no-block" in src, "systemctl restart без --no-block словит TimeoutExpired"

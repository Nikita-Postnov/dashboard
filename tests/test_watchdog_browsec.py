"""Offline tests for the fail-closed Browsec watchdog probe."""
import ast
import subprocess
from pathlib import Path
from unittest.mock import Mock, patch

import watchdog_browsec as probe


def test_closed_port_does_not_attempt_external_request():
    with patch.object(probe.socket, "create_connection", side_effect=ConnectionRefusedError), \
         patch.object(probe.subprocess, "run") as run:
        assert probe.probe_browsec() == "SOCKS5: порт 1086 недоступен"
        run.assert_not_called()


def fake_socket(*replies):
    sock = Mock()
    sock.__enter__ = Mock(return_value=sock)
    sock.__exit__ = Mock(return_value=False)
    sock.recv.side_effect = replies
    return sock


def test_bad_greeting_does_not_attempt_external_request():
    with patch.object(probe.socket, "create_connection", return_value=fake_socket(b"\x05\xff")), \
         patch.object(probe.subprocess, "run") as run:
        assert probe.probe_browsec() == "SOCKS5: неверный ответ"
        run.assert_not_called()


def test_handshake_timeout():
    with patch.object(probe.socket, "create_connection", return_value=fake_socket(TimeoutError())), \
         patch.object(probe.subprocess, "run") as run:
        assert probe.probe_browsec() == "SOCKS5: нет ответа"
        run.assert_not_called()


def test_fragmented_greeting_and_tls_probe():
    sock = fake_socket(b"\x05", b"\x00")
    with patch.object(probe.socket, "create_connection", return_value=sock) as connect, \
         patch.object(probe.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "302")) as run:
        assert probe.probe_browsec() == "ok"
        connect.assert_called_once_with(("127.0.0.1", 1086), timeout=1)
        sock.sendall.assert_called_once_with(b"\x05\x01\x00")
        args, kwargs = run.call_args
        assert args[0][:2] == ["/usr/bin/curl", "--disable"]
        assert args[0][args[0].index("--proxy") + 1] == "socks5h://127.0.0.1:1086"
        assert args[0][args[0].index("--noproxy") + 1] == ""
        assert args[0][-1] == "https://api.telegram.org/"
        assert "--insecure" not in args[0] and "--location" not in args[0]
        assert kwargs["timeout"] == 5


def test_tls_error_is_not_healthy():
    with patch.object(probe.socket, "create_connection", return_value=fake_socket(b"\x05\x00")), \
         patch.object(probe.subprocess, "run", return_value=subprocess.CompletedProcess([], 60, "000")):
        assert "не установлено" in probe.probe_browsec()


def test_http_error_is_not_healthy():
    with patch.object(probe.socket, "create_connection", return_value=fake_socket(b"\x05\x00")), \
         patch.object(probe.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "503")):
        assert "неожиданный HTTP" in probe.probe_browsec()


def test_timeout_is_bounded():
    with patch.object(probe.socket, "create_connection", return_value=fake_socket(b"\x05\x00")), \
         patch.object(probe.subprocess, "run", side_effect=subprocess.TimeoutExpired("curl", 5)):
        assert "тайм-аут" in probe.probe_browsec()


def test_watchdog_checks_readiness_even_when_systemd_is_active():
    tree = ast.parse((Path(__file__).resolve().parents[1] / "dashboard.py").read_text())
    collect = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_watch_collect")
    idx = next(i for i, n in enumerate(collect.body) if isinstance(n, ast.Try)
               and any(isinstance(x, ast.ImportFrom) and x.module == "watchdog_browsec" for x in ast.walk(n)))
    module = compile(ast.Module(body=collect.body[idx:idx+2], type_ignores=[]), "<watchdog>", "exec")
    for value in ("ok", "SOCKS5: порт 1086 недоступен"):
        checks = {"npcore-browsec-proxy": "ok"}
        fails = []
        with patch.object(probe, "probe_browsec", return_value=value):
            exec(module, {"checks": checks, "fails": fails})
        assert checks["browsec_vpn"] == value
        assert fails == ([] if value == "ok" else ["Browsec VPN: " + value])

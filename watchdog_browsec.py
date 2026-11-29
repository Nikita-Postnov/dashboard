"""Bounded, token-free health probe for the protected local Browsec proxy."""
import socket
import subprocess


def probe_browsec():
    """Return a fixed diagnostic string, without direct-network fallback."""
    try:
        sock = socket.create_connection(("127.0.0.1", 1086), timeout=1)
    except OSError:
        return "SOCKS5: порт 1086 недоступен"
    try:
        with sock:
            sock.settimeout(1)
            sock.sendall(b"\x05\x01\x00")
            reply = sock.recv(2)
            if len(reply) == 1:
                reply += sock.recv(1)
            if reply != b"\x05\x00":
                return "SOCKS5: неверный ответ"
    except OSError:
        return "SOCKS5: нет ответа"
    try:
        result = subprocess.run(
            ["/usr/bin/curl", "--disable", "--proxy", "socks5h://127.0.0.1:1086",
             "--noproxy", "", "--proto", "=https",
             "--connect-timeout", "2", "--max-time", "4",
             "--silent", "--output", "/dev/null", "--write-out", "%{http_code}",
             "--head", "https://api.telegram.org/"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, timeout=5, check=False,
        )
    except subprocess.TimeoutExpired:
        return "Telegram через SOCKS5: тайм-аут"
    except OSError:
        return "Telegram через SOCKS5: проверка недоступна"
    if result.returncode != 0:
        return "Telegram через SOCKS5: соединение не установлено"
    code = result.stdout.strip()
    if len(code) == 3 and code.isascii() and code.isdigit() and code[0] in "23":
        return "ok"
    return "Telegram через SOCKS5: неожиданный HTTP-ответ"

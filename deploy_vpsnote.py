#!/usr/bin/env python3
"""deploy_vpsnote.py — заметка «Новый VPS — что выбирать» во вкладку «Заметки» (через API dashboard, как из MiniApp).
Ничего не перезапускает и не пушит. Повторный запуск дубль не создаёт."""
import hashlib, hmac, json, os, sys, time, urllib.parse, urllib.request

if os.environ.get("LD_PRELOAD") and not os.environ.get("_DPL_REEXEC"):
    env = dict(os.environ, _DPL_REEXEC="1"); env.pop("LD_PRELOAD", None)
    os.execve(sys.executable, [sys.executable] + sys.argv, env)

TG = os.environ.get("DPL_TG_ROOT", "/root/telegram_bot")
URL = os.environ.get("DPL_DASH_URL", "http://127.0.0.1:8081")
OWNER = 507121583
TITLE = "🖥 Новый VPS — что выбирать"
TEXT = TITLE + """

Коротко: KVM, x86_64, Debian 12; рекомендую 2 vCPU, 4 ГБ RAM, 30–40 ГБ NVMe. Сейчас: 1 ядро, ~2,9 ГБ RAM, данных для переезда ~290 МБ.

**Обязательно**
• Виртуализация KVM — не OpenVZ/LXC (там часто нет TUN → не работают AdGuard VPN и Tailscale, а за ними боты)
• TUN/TAP включён
• x86_64 (amd64), не ARM
• Debian 12, root, вход по SSH-ключу
• Выделенный публичный IPv4
• Веб-консоль (VNC) у хостера — вход по паролю выключен, консоль спасёт, если что-то с ключами

**Ресурсы (минимум → рекомендую)**
• CPU: 1 → 2 vCPU (тесты при пуше и деплое быстрее)
• RAM: 2 → 4 ГБ (боты, dashboard, Prometheus, Grafana)
• Диск: 20 ГБ SSD → 30–40 ГБ NVMe
• Сеть: 100 Мбит/с, трафик от 1 ТБ или безлимит

**Желательно**
• Снапшоты от хостера — откат одной кнопкой
• Входящие порты 80 и 443 открыты (sslip.io и Let's Encrypt)
• Почасовая/помесячная оплата — можно отрепетировать переезд

**Где сервер**
• В России: всё как сейчас, простая оплата; Telegram и Groq режутся → AdGuard VPN обязателен
• За рубежом (NL, FI): Telegram, Groq, GitHub напрямую, без VPN; но сложнее оплатить, а у мобильных операторов зарубежные адреса могут открываться хуже — риск для прямого входа в MiniApp

**Проверка сразу после покупки**
• `systemd-detect-virt` → kvm
• `ls -l /dev/net/tun` → файл есть
• `uname -m` → x86_64
Не совпало — сервер не подходит.

**Переезд по шагам** (подробно — README vps-infra)
1. Старый: `python3 /root/migrate_export.py --final` — стоп ботов + архив
2. `scp /root/migrate_<дата>.tar.gz.gpg /root/migrate_bootstrap.py root@НОВЫЙ_IP:/root/`
3. Новый: `python3 /root/migrate_bootstrap.py <архив> --check`
4. Новый: `python3 /root/migrate_bootstrap.py <архив> --fix-ip --start`
5. Руками: Tailscale (удалить старую машину, `tailscale up --hostname=<прежнее>` + `tailscale funnel --bg 8080`), `adguardvpn-cli login`, `python3 /root/setup_direct.py`, проверить `~/gitpush.sh`
6. Старый не удалять несколько дней; передумал — `migrate_export.py --undo-final`

**Приватный GPG-ключ offsite-бэкапов держать у себя** — в архив он не попадает."""


def init_data(uid):
    tok = open(f"{TG}/Data/bot_token.txt", encoding="utf-8").read().strip()
    pairs = {"auth_date": str(int(time.time())), "query_id": "selftest",
             "user": json.dumps({"id": uid, "first_name": "selftest"})}
    dcs = "\n".join(f"{k}={v}" for k, v in sorted(pairs.items()))
    sec = hmac.new(b"WebAppData", tok.encode(), hashlib.sha256).digest()
    pairs["hash"] = hmac.new(sec, dcs.encode(), hashlib.sha256).hexdigest()
    return urllib.parse.urlencode(pairs)


_op = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def api(method, path, body=None):
    rq = urllib.request.Request(URL + path, method=method, data=json.dumps(body).encode() if body is not None else None)
    rq.add_header("Content-Type", "application/json")
    rq.add_header("X-Telegram-Init-Data", init_data(OWNER))
    with _op.open(rq, timeout=15) as r:
        return json.loads(r.read())


def mine():
    return [n for n in api("GET", "/api/notes") if isinstance(n, dict) and str(n.get("text", "")).startswith(TITLE)]


def main():
    have = mine()
    if have:
        print(f"✓ заметка уже есть (#{have[0].get('id')}) — дубль не создаю")
        return 0
    d = api("POST", "/api/notes", {"text": TEXT, "tags": ["vps", "переезд"]})
    if not d.get("ok"):
        print("❌ не создалась:", d)
        return 1
    got = mine()
    ok = bool(got) and got[0].get("text") == TEXT
    print(("✅" if ok else "❌") + f" заметка #{d.get('id')} «{TITLE}» во вкладке «Заметки»" + ("" if ok else " — не читается обратно"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

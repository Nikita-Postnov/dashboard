#!/bin/bash
# groq_diag.sh — почему Groq отвечает 403. Только чтение: ничего не меняет, ключ не печатает. ~1 мин.
unset LD_PRELOAD ALL_PROXY all_proxy HTTPS_PROXY https_proxy
K=$(cat /root/telegram_bot/Data/groq_key.txt 2>/dev/null)
S=127.0.0.1:1081
U=https://api.groq.com/openai/v1
echo "== VPN (AdGuard)"
/usr/local/bin/adguardvpn-cli status 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | head -4
curl -s -m 10 --socks5 $S https://ipinfo.io/json -o /tmp/gd_ip.json
python3 -c "import json;d=json.load(open('/tmp/gd_ip.json'));print('выход через VPN:',d.get('ip'),d.get('city'),d.get('country'),d.get('org'))" 2>/dev/null || echo "выход через VPN: не ответил"
echo "лучшая локация: $(cat /root/.adguard_best_loc 2>/dev/null || echo —)   страйков подряд: $(cat /root/.adguard_groq_strikes 2>/dev/null || echo 0)"
echo
echo "== Groq через VPN: список моделей, 3 попытки"
for i in 1 2 3; do curl -s -m 15 --socks5 $S -H "Authorization: Bearer $K" $U/models -o /tmp/gd_m.json -w "  HTTP %{http_code} за %{time_total}s\n"; done
echo "  ответ: $(head -c 250 /tmp/gd_m.json | tr '\n' ' ')"
echo
echo "== Groq через VPN: настоящий запрос к модели (5 токенов)"
curl -s -m 30 --socks5 $S -H "Authorization: Bearer $K" -H 'Content-Type: application/json' \
  -d '{"model":"openai/gpt-oss-20b","messages":[{"role":"user","content":"hi"}],"max_tokens":5}' \
  $U/chat/completions -o /tmp/gd_c.json -w "  HTTP %{http_code}\n"
echo "  ответ: $(head -c 250 /tmp/gd_c.json | tr '\n' ' ')"
echo
echo "== Groq напрямую с сервера (RU-IP, для сравнения)"
curl -s -m 15 -H "Authorization: Bearer $K" $U/models -o /tmp/gd_d.json -w "  HTTP %{http_code}\n"
echo "  ответ: $(head -c 150 /tmp/gd_d.json | tr '\n' ' ')"
echo
echo "== OpenRouter (запасной ИИ)"
OK=$(cat /root/telegram_bot/Data/openrouter_key.txt 2>/dev/null)
curl -s -m 15 --socks5 $S -H "Authorization: Bearer $OK" https://openrouter.ai/api/v1/key -o /tmp/gd_o.json -w "  HTTP %{http_code}\n"
echo
echo "== сторож VPN за 3 часа (последнее)"
journalctl -u adguard-groq-watchdog --since "-3 hours" --no-pager -o short-iso 2>/dev/null | grep -vE "Starting|Finished|Deactivated|Consumed" | tail -12
echo
echo "== AI-Ops: последние записи про Groq"
grep -i "groq" /root/ai_ops/ai_ops.log 2>/dev/null | tail -6 | cut -c1-220
echo
echo "== ошибки бота за 30 мин (уникальные)"
python3 - <<'EOF'
import re, time, collections
from datetime import datetime
cut = time.time() - 1800
seen = collections.OrderedDict()
try:
    lines = open("/root/telegram_bot/run.log", encoding="utf-8", errors="replace").read().splitlines()[-4000:]
except Exception as e:
    lines = []; print("  run.log не прочитан:", e)
for ln in lines:
    m = re.match(r"(\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d)", ln)
    if not m or not re.search(r"ERROR|Error|403|Traceback", ln):
        continue
    try:
        if datetime.fromisoformat(m.group(1).replace("T", " ")).timestamp() < cut:
            continue
    except Exception:
        pass
    key = re.sub(r"\d+", "#", ln[20:])[:120]
    seen[key] = seen.get(key, 0) + 1
for k, n in list(seen.items())[-8:]:
    print(f"  ×{n} {k}")
if not seen:
    print("  нет")
EOF
rm -f /tmp/gd_*.json

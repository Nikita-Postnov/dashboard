#!/usr/bin/env bash
set -Eeuo pipefail

repo=/root/dashboard
old_expected=b8e9af10d78134fc52724f2e3e19121df0c22f7c
core_expected=45136b16b3ca8ef89bddbbe83edeb95a2f2b2163
drop=/etc/systemd/system/dashboard.service.d/70-npcore-vosk.conf
backup=/root/npcore-backups/vosk-$(date +%Y%m%d-%H%M%S)

if [[ "$(id -u)" != "0" ]]; then
    echo "ОШИБКА: нужен root"
    exit 1
fi

if [[ "$(git -C "$repo" branch --show-current)" != "master" ]] ||
   [[ -n "$(git -C "$repo" status --porcelain)" ]] ||
   [[ "$(git -C "$repo" rev-parse HEAD)" != "$old_expected" ]]; then
    echo "ОШИБКА: исходное состояние Git изменилось. Обновление отменено."
    exit 1
fi

if [[ -e "$drop" ]]; then
    echo "ОШИБКА: конфигурационный файл уже существует. Не перезаписываю."
    exit 1
fi

if [[ "$(systemctl show dashboard -p WorkingDirectory --value)" != "$repo" ]] ||
   ! systemctl is-active --quiet dashboard ||
   ! systemctl is-active --quiet united_bot ||
   [[ ! -x /root/npcore-stt-lab/venv-ready/bin/python ]] ||
   [[ ! -s /root/npcore-stt-lab/models/vosk-model-small-ru-0.22/am/final.mdl ]]; then
    echo "ОШИБКА: не выполнены условия безопасного обновления."
    exit 1
fi

echo "=== ПРОВЕРКА ОБНОВЛЕНИЯ ==="
git -C "$repo" fetch --no-tags origin master
new="$(git -C "$repo" rev-parse FETCH_HEAD)"
if ! git -C "$repo" merge-base --is-ancestor "$core_expected" "$new" ||
   ! git -C "$repo" merge-base --is-ancestor "$old_expected" "$new" ||
   [[ "$(git -C "$repo" diff --name-only "$core_expected" "$new")" != "scripts/deploy_npcore_vosk.sh" ]]; then
    echo "ОШИБКА: версия GitHub отличается от проверенной. Обновление отменено."
    exit 1
fi

echo "=== РЕЗЕРВНАЯ КОПИЯ ==="
mkdir -p -m 700 "$backup"
printf '%s\n' "$old_expected" > "$backup/previous-commit.txt"
printf '%s\n' "$new" > "$backup/new-commit.txt"
systemctl cat dashboard > "$backup/dashboard-systemd-before.txt"
cp -a /etc/systemd/system/dashboard.service "$backup/"
if [[ -d /etc/systemd/system/dashboard.service.d ]]; then
    cp -a /etc/systemd/system/dashboard.service.d "$backup/drop-ins-before"
fi
git -C "$repo" update-ref "refs/npcore-backup/vosk-$(date +%Y%m%d%H%M%S)" "$old_expected"

modified=0
rollback() {
    rc=$?
    trap - ERR
    echo "ОШИБКА: проверка или запуск не прошли, код $rc."
    if [[ "$modified" == "1" ]]; then
        echo "=== АВТОМАТИЧЕСКИЙ ОТКАТ ==="
        git -C "$repo" reset --hard "$old_expected" || true
        rm -f "$drop"
        systemctl daemon-reload || true
        systemctl restart dashboard || true
    fi
    echo "Резервная копия: $backup"
    exit "$rc"
}
trap rollback ERR

echo "=== ОБНОВЛЕНИЕ КОДА ==="
git -C "$repo" merge --ff-only "$new"
modified=1

echo "=== ПОВТОРНАЯ ПРОВЕРКА ==="
(
    cd "$repo"
    /usr/bin/python3 -m py_compile dashboard.py desk_companion.py npcore_vosk_stt.py
    /usr/bin/python3 -m unittest -q \
        test_quick_voice_diagnostics test_openrouter_voice_fallback test_npcore_vosk_stt
    /usr/bin/python3 -m pytest -q test_companion_voice.py
)

echo "=== ВКЛЮЧЕНИЕ VOSK ==="
mkdir -p /etc/systemd/system/dashboard.service.d
cat > "$drop" <<'EOF'
[Service]
Environment="NPCORE_VOSK_STT_ENABLED=1"
Environment="NPCORE_OPENROUTER_STT_ENABLED=0"
EOF
systemctl daemon-reload
systemctl restart dashboard
sleep 3
systemctl is-active --quiet dashboard
systemctl is-active --quiet united_bot
systemctl is-active --quiet ssh
env_current="$(systemctl show dashboard -p Environment --value)"
[[ "$env_current" == *NPCORE_VOSK_STT_ENABLED=1* ]]
[[ "$env_current" == *NPCORE_OPENROUTER_STT_ENABLED=0* ]]

echo "=== ПРОВЕРКА РЕАЛЬНОГО АУДИО ==="
/usr/bin/python3 - <<'PY'
from pathlib import Path
import sys

sys.path.insert(0, "/root/dashboard")
from npcore_vosk_stt import transcribe

sample = Path("/root/npcore-stt-lab/sample-ru.wav")
if not sample.is_file():
    print("Аудиопример отсутствует; проверка распознавания пропущена.")
else:
    result = transcribe(sample.read_bytes(), sample.name)
    print("VOSK:", result)
    if result.get("ok") is not True:
        raise SystemExit("Ошибка контрольного распознавания")
PY

trap - ERR
echo "ОБНОВЛЕНИЕ УСПЕШНО"
echo "ПРЕДЫДУЩИЙ КОММИТ: $old_expected"
echo "ТЕКУЩИЙ КОММИТ: $(git -C "$repo" rev-parse HEAD)"
echo "КОПИЯ: $backup"
echo "СЕРВИСЫ:"
systemctl is-active dashboard united_bot ssh

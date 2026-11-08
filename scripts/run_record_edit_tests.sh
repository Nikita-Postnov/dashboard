#!/usr/bin/env bash
#НП: Изолированный запуск регрессий без записи в рабочие данные NPCore.
set -Eeuo pipefail
umask 077

repo=/root/dashboard
branch=feat/record-edit-completeness-20261107
stamp=$(date +%Y%m%d-%H%M%S)
report=/root/npcore-backups/record-edit-tests-$stamp
unit=npcore-record-edit-tests-$stamp

if [[ "$(id -u)" != "0" ]]; then
    echo "ОШИБКА: требуются права root"
    exit 2
fi
if [[ ! -d "$repo/.git" ]] || ! systemctl is-active --quiet dashboard; then
    echo "ОШИБКА: NPCore недоступен. Тесты не запущены."
    exit 2
fi
if [[ ! -d /root/npcore-audit-deps/node_modules/jsdom ]] || [[ ! -d /root/npcore-audit-deps/pydeps/pyflakes ]]; then
    echo "ОШИБКА: отсутствуют изолированные зависимости Node.js или pyflakes"
    exit 2
fi
#НП: Исполнитель копируется в каталог отчёта как worker.py; ищем службу, не имя Python-файла.
if systemctl list-units --type=service --state=running --no-legend 'npcore-record-edit-tests-*' \
    | grep -q 'npcore-record-edit-tests-'; then
    echo "ОШИБКА: предыдущая регрессионная проверка ещё выполняется"
    exit 2
fi

echo "=== ПОДГОТОВКА ТЕСТОВОЙ ВЕРСИИ ==="
git -C "$repo" fetch --no-tags origin "$branch"
sha=$(git -C "$repo" rev-parse FETCH_HEAD)
git -C "$repo" cat-file -e "$sha^{commit}"

mkdir -p -m 700 "$report"
git -C "$repo" show "$sha:scripts/record_edit_test_worker.py" > "$report/worker.py"
/usr/bin/python3 -m py_compile "$report/worker.py"
printf 'Тестовый коммит: %s\nРабочая версия: %s\n' \
    "$sha" "$(git -C "$repo" rev-parse HEAD)" > "$report/source.txt"

echo "=== НЕЗАВИСИМАЯ ПРОВЕРКА ==="
systemd-run --quiet --no-block --collect \
    --unit="$unit" \
    -p "MemoryMax=700M" \
    -p "CPUQuota=40%" \
    -p "RuntimeMaxSec=1800s" \
    -p "ProtectSystem=strict" \
    -p "ReadWritePaths=/tmp $report" \
    -p "PrivateTmp=yes" \
    -p "PrivateNetwork=yes" \
    -p "NoNewPrivileges=yes" \
    -p "Nice=10" \
    -p "UMask=0077" \
    /usr/bin/python3 "$report/worker.py" \
        --repo "$repo" --sha "$sha" --report "$report"

echo "ТЕСТОВАЯ СЛУЖБА: $unit"
echo "ОТЧЁТ: $report/status.json"
echo "ЛОГ: journalctl -u $unit --no-pager -n 40"
echo "ТЕКУЩИЕ СЛУЖБЫ:"
systemctl is-active dashboard united_bot ssh

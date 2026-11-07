#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

repo=/root/dashboard
branch=audit/all-records-crud-20261107
stamp=$(date +%Y%m%d-%H%M%S)
report=/root/npcore-backups/records-audit-$stamp
unit=npcore-records-audit-$stamp
only=${1:-all}

case "$only" in
    all|01_core|02_personal|03_shared|04_contacts|05_frontend|06_other|07_missing) ;;
    *) echo "ОШИБКА: неизвестная группа"; exit 2 ;;
esac
if [[ "$#" -gt 1 ]]; then
    echo "ОШИБКА: укажите не более одной группы"
    exit 2
fi

if [[ "$(id -u)" != "0" ]]; then
    echo "ОШИБКА: запускать от root"
    exit 2
fi

if [[ ! -d "$repo/.git" ]] || ! systemctl is-active --quiet dashboard; then
    echo "ОШИБКА: NPCore недоступен. Аудит не запущен."
    exit 2
fi
if [[ "$only" == "07_missing" && ! -s /root/npcore-audit-deps/ready.json ]]; then
    echo "ОШИБКА: тестовые зависимости ещё не подготовлены"
    echo "Сначала запустить scripts/prepare_records_audit_deps.sh"
    exit 2
fi

if pgrep -af '[/]usr/bin/python3 .*audit_records_worker.py' >/dev/null; then
    echo "ОШИБКА: предыдущий аудит ещё выполняется. Второй запуск отменён."
    exit 2
fi

echo "=== ЗАГРУЗКА ТЕСТОВОЙ ВЕТКИ БЕЗ ИЗМЕНЕНИЯ MASTER ==="
git -C "$repo" fetch --no-tags origin "$branch"
sha=$(git -C "$repo" rev-parse FETCH_HEAD)
git -C "$repo" cat-file -e "$sha^{commit}"

mkdir -p -m 700 "$report"
git -C "$repo" show "$sha:scripts/audit_records_worker.py" > "$report/worker.py"
/usr/bin/python3 -m py_compile "$report/worker.py"
printf 'Ветка: %s\nКоммит: %s\nОсновной NPCore: %s\n' \
    "$branch" "$sha" "$(git -C "$repo" rev-parse HEAD)" > "$report/source.txt"

echo "=== ЗАПУСК НЕЗАВИСИМО ОТ SSH ==="
systemd-run --quiet --no-block --collect \
    --unit="$unit" \
    -p "MemoryMax=700M" \
    -p "CPUQuota=40%" \
    -p "RuntimeMaxSec=1350s" \
    -p "ProtectSystem=strict" \
    -p "ReadWritePaths=/tmp $report" \
    -p "PrivateTmp=yes" \
    -p "PrivateNetwork=yes" \
    -p "NoNewPrivileges=yes" \
    -p "Nice=10" \
    -p "UMask=0077" \
    /usr/bin/python3 "$report/worker.py" \
        --repo "$repo" --sha "$sha" --report "$report" --only "$only"

echo "АУДИТ ЗАПУЩЕН: $unit"
echo "ОТЧЁТ: $report/status.json"
echo "ЖУРНАЛ: journalctl -u $unit --no-pager -n 40"
echo "Проверить состояние без повторного запуска:"
echo "systemctl show $unit -p ActiveState -p SubState -p Result --no-pager"
echo "СЛУЖБЫ NPCORE:"
systemctl is-active dashboard united_bot ssh

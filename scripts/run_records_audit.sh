#!/usr/bin/env bash
set -Eeuo pipefail

repo=/root/dashboard
branch=audit/all-records-crud-20261107
now=$(date +%Y%m%d-%H%M%S)
workspace=$(mktemp -d /tmp/npcore-records-audit.XXXXXX)
report_dir=/root/npcore-backups/records-audit-$now

cleanup() {
    if [[ -d "$workspace/code" ]]; then
        git -C "$repo" worktree remove --force "$workspace/code" >/dev/null 2>&1 || true
    fi
    rmdir "$workspace" >/dev/null 2>&1 || true
}
trap cleanup EXIT

if [[ ! -d "$repo/.git" ]]; then
    echo "ОШИБКА: не найден репозиторий NPCore"
    exit 2
fi

echo "=== ПОДГОТОВКА ИЗОЛИРОВАННОЙ КОПИИ ==="
git -C "$repo" fetch --no-tags origin "$branch"
git -C "$repo" worktree add --detach "$workspace/code" FETCH_HEAD
mkdir -p -m 700 "$report_dir"

echo "=== АУДИТ СОЗДАНИЯ И РЕДАКТИРОВАНИЯ ==="
echo "Рабочие данные NPCore защищены от записи в тестовом процессе."

set +e
systemd-run --quiet --wait --pipe --collect \
    --unit="npcore-records-audit-$now" \
    -p "MemoryMax=800M" \
    -p "CPUQuota=75%" \
    -p "RuntimeMaxSec=450s" \
    -p "ProtectSystem=strict" \
    -p "ReadWritePaths=/tmp $report_dir" \
    --setenv="NPCORE_RECORDS_AUDIT_REPORT=$report_dir/result.json" \
    --setenv="PYTHONDONTWRITEBYTECODE=1" \
    /usr/bin/python3 "$workspace/code/scripts/audit_all_records.py" --run
result=$?
set -e

echo "=== ИТОГ ==="
echo "Код тестового процесса: $result"
echo "JSON-отчёт: $report_dir/result.json"
echo "Текущий коммит production: $(git -C "$repo" rev-parse --short HEAD)"
echo "Сервисы:"
systemctl is-active dashboard united_bot ssh || true

if [[ "$result" -ne 0 ]]; then
    echo "АУДИТ С ОШИБКАМИ. Production не изменялся."
    exit "$result"
fi

echo "АУДИТ ЗАВЕРШЁН. Production не изменялся."

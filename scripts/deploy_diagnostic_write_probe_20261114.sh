#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

if (( $# != 1 )) || [[ ! "$1" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Использование: bash deploy_diagnostic_write_probe_20261114.sh <SHA>"
  exit 2
fi

repo=/root/dashboard
service=dashboard.service
marker=/var/lib/npcore/deployments/dashboard.sha
old=a7ca553a2e8f5b590533aa40d50577aa6d54a532
target="$1"
branch=feat/diagnostic-storage-write-probe-20261114

mkdir -p /root/npcore-deploy-backups
backup=$(mktemp -d /root/npcore-deploy-backups/diag-write-XXXXXXXX)
wt="$backup/worktree"
updated=0

finish() {
  rc=$?
  trap - EXIT
  cd /root
  git -C "$repo" worktree remove --force "$wt" >/dev/null 2>&1 || true
  if [ "$rc" -ne 0 ]; then
    echo "=== УСТАНОВКА ОСТАНОВЛЕНА ==="
    if [ "$updated" -eq 1 ]; then
      echo "=== ОТКАТ ==="
      git -C "$repo" reset --hard "$old" || true
      cp -p "$backup/marker.sha" "$marker" || true
      systemctl restart "$service" || true
      if systemctl is-active --quiet "$service"; then
        echo "ROLLBACK_SERVICE_ACTIVE"
      else
        echo "ROLLBACK_SERVICE_FAILED"
      fi
    fi
    echo "DEPLOY_FAILED"
    echo "REPORT=$backup"
  fi
  exit "$rc"
}
trap finish EXIT

echo "=== ПРОВЕРКА РАБОЧЕЙ ВЕРСИИ ==="
test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test "$(cat "$marker")" = "$old"
test "$(git -C "$repo" branch --show-current)" = master
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
systemctl is-active --quiet "$service"
cp -p "$marker" "$backup/marker.sha"

echo "=== ПРОВЕРКА ЦЕЛЕВОЙ ВЕРСИИ ==="
git -C "$repo" fetch origin \
  "refs/heads/$branch:refs/remotes/origin/$branch"
actual=$(git -C "$repo" rev-parse "refs/remotes/origin/$branch")
echo "EXPECTED=$target"
echo "ACTUAL=$actual"
test "$actual" = "$target"
git -C "$repo" merge-base --is-ancestor "$old" "$target"
git -C "$repo" worktree add --detach "$wt" "$target"
cd "$wt"

echo "=== ПРОВЕРКА СИНТАКСИСА ==="
python3 -m py_compile \
  dashboard.py diagnostic_write_probe.py test_diagnostic_write_probe.py
node --check miniapp_resilience.js
node --check test_miniapp_self_diagnostics.cjs
node --check test_miniapp_storage_write.cjs
echo "SYNTAX_PASS"

echo "=== ТЕСТЫ ИЗОЛЯЦИИ И ЗАПИСИ SQLITE ==="
if timeout 720 python3 -m pytest -q \
  test_diagnostic_write_probe.py \
  test_signed_account_isolation.py \
  test_calendar_privacy.py \
  > "$backup/database.log" 2>&1; then
  tail -18 "$backup/database.log"
  grep -Eq '[1-9][0-9]* passed' "$backup/database.log"
  echo "STORAGE_PRIVACY_TESTS_PASS"
else
  tail -85 "$backup/database.log"
  exit 1
fi

echo "=== ТЕСТЫ ИНТЕРФЕЙСА И РЕГРЕССИЯ ==="
if NODE_PATH="$repo/node_modules" timeout 720 \
  node --test --test-concurrency=1 \
  test_miniapp_storage_write.cjs \
  test_miniapp_self_diagnostics.cjs \
  test_resilience.cjs \
  test_system_center_ui.cjs \
  test_calendar_private_ui.cjs \
  test_reminder_smart_input.cjs \
  test_today_weather_mobile_layout.cjs \
  > "$backup/miniapp.log" 2>&1; then
  tail -15 "$backup/miniapp.log"
  grep -qx '# fail 0' "$backup/miniapp.log"
  grep -Eq '^# pass [1-9][0-9]*$' "$backup/miniapp.log"
  echo "MINIAPP_REGRESSION_PASS"
else
  grep -A 25 '^not ok ' "$backup/miniapp.log" || true
  tail -75 "$backup/miniapp.log"
  exit 1
fi

echo "=== УСТАНОВКА ==="
updated=1
git -C "$repo" merge --ff-only "$target"
test "$(git -C "$repo" rev-parse HEAD)" = "$target"

echo "=== ПЕРЕЗАПУСК ==="
systemctl restart "$service"
sleep 5
systemctl is-active --quiet "$service"
pid=$(systemctl show "$service" -p MainPID --value)
test "$pid" -gt 0
kill -0 "$pid"

echo "=== ЗАПИСЬ ВЕРСИИ ==="
tmp="$marker.new.$$"
printf '%s\n' "$target" > "$tmp"
mv -f "$tmp" "$marker"
test "$(cat "$marker")" = "$target"

echo "=== РЕЗУЛЬТАТ ==="
echo "DEPLOY_SUCCESS"
echo "VERSION=$target"
echo "STORAGE_PRIVACY_TESTS_PASS"
echo "MINIAPP_REGRESSION_PASS"
echo "SERVICE_ACTIVE"
echo "REPORT=$backup"

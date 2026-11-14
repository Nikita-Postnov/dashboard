#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

if (( $# != 1 )) || [[ ! "$1" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Использование: bash deploy_calendar_private_20261114.sh <SHA-коммита>"
  exit 2
fi

repo=/root/dashboard
service=dashboard.service
marker=/var/lib/npcore/deployments/dashboard.sha

old=2d995e7d164ff0f2861fce080617459b7a6fca27
target="$1"
branch=feat/personal-unified-calendar-20261114

mkdir -p /root/npcore-deploy-backups
backup=$(mktemp -d /root/npcore-deploy-backups/calendar-private-XXXXXXXX)
wt="$backup/worktree"
updated=0

finish() {
  rc=$?
  trap - EXIT
  cd /root
  git -C "$repo" worktree remove --force "$wt" >/dev/null 2>&1 || true

  if [ "$rc" -ne 0 ]; then
    echo "=== ОШИБКА УСТАНОВКИ (код $rc) ==="
    if [ "$updated" -eq 1 ]; then
      echo "=== ВОССТАНОВЛЕНИЕ ==="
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

echo "=== ПРОВЕРКА СЕРВЕРА ==="
test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test "$(cat "$marker")" = "$old"
test "$(git -C "$repo" branch --show-current)" = master
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
systemctl is-active --quiet "$service"
cp -p "$marker" "$backup/marker.sha"

echo "=== ПОЛУЧЕНИЕ ПРОВЕРЕННОЙ ВЕРСИИ ==="
git -C "$repo" fetch origin \
  "refs/heads/$branch:refs/remotes/origin/$branch"
actual=$(git -C "$repo" rev-parse "refs/remotes/origin/$branch")
echo "EXPECTED=$target"
echo "ACTUAL=$actual"
test "$actual" = "$target"
git -C "$repo" merge-base --is-ancestor "$old" "$target"
git -C "$repo" worktree add --detach "$wt" "$target"
cd "$wt"

echo "=== СИНТАКСИС PYTHON ==="
python3 -m py_compile dashboard.py personal_calendar.py \
  test_calendar_privacy.py test_isolation_audit.py
echo "PYTHON_SYNTAX_PASS"

echo "=== ПРОВЕРКА РАЗГРАНИЧЕНИЯ ДАННЫХ ==="
if timeout 720 python3 -m pytest -q \
  test_calendar_privacy.py \
  test_signed_account_isolation.py \
  test_isolation_audit.py \
  test_today.py > "$backup/privacy.log" 2>&1; then
  tail -18 "$backup/privacy.log"
  echo "PRIVACY_TESTS_PASS"
else
  tail -85 "$backup/privacy.log"
  exit 1
fi

echo "=== ИНТЕРФЕЙС И РЕГРЕССИЯ ==="
node --check test_calendar_private_ui.cjs
node --check test_reminder_smart_input.cjs

if NODE_PATH="$repo/node_modules" timeout 720 \
  node --test --test-concurrency=1 \
  test_calendar_private_ui.cjs \
  test_calendar_async.cjs \
  test_calendar_incremental.cjs \
  test_calendar_real_events.cjs \
  test_calendar_today.cjs \
  test_production_calendar.cjs \
  test_reminder_quick_ui.cjs \
  test_reminder_edit.cjs \
  test_reminder_smart_input.cjs \
  > "$backup/ui.log" 2>&1; then
  tail -16 "$backup/ui.log"
  grep -qx '# fail 0' "$backup/ui.log"
  grep -Eq '^# pass [1-9][0-9]*$' "$backup/ui.log"
  echo "INTERFACE_TESTS_PASS"
else
  grep -A 20 '^not ok ' "$backup/ui.log" || true
  tail -65 "$backup/ui.log"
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

echo "=== ФИКСАЦИЯ ВЕРСИИ ==="
tmp="$marker.new.$$"
printf '%s\n' "$target" > "$tmp"
mv -f "$tmp" "$marker"
test "$(cat "$marker")" = "$target"

echo "=== ИТОГ ==="
echo "DEPLOY_SUCCESS"
echo "VERSION=$target"
echo "PRIVACY_CHECKED"
echo "SERVICE_ACTIVE"
echo "REPORT=$backup"

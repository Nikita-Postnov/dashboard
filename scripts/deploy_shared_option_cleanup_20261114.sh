#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

if (( $# != 1 )) || [[ ! "$1" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Использование: bash deploy_shared_option_cleanup_20261114.sh <SHA>"
  exit 2
fi

repo=/root/dashboard
service=dashboard.service
marker=/var/lib/npcore/deployments/dashboard.sha
old=0bb23dd88c3d7bce60ea09a684e68bb3a515005d
target="$1"
branch=fix/today-shared-select-no-placeholder-20261114

mkdir -p /root/npcore-deploy-backups
backup=$(mktemp -d /root/npcore-deploy-backups/shared-option-cleanup-XXXXXXXX)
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
git -C "$repo" fetch origin   "refs/heads/$branch:refs/remotes/origin/$branch"
actual=$(git -C "$repo" rev-parse "refs/remotes/origin/$branch")
echo "EXPECTED=$target"
echo "ACTUAL=$actual"
test "$actual" = "$target"
git -C "$repo" merge-base --is-ancestor "$old" "$target"
git -C "$repo" worktree add --detach "$wt" "$target"
cd "$wt"

echo "=== ПРОВЕРКА СИНТАКСИСА ==="
node --check miniapp_today_shared_widget.js
node --check test_shared_widget.cjs
node --check test_shared_widget_selection.cjs
node --check shared_widget_integration.cjs
node --check miniapp_workspace.js
echo "SYNTAX_PASS"

echo "=== ПРОВЕРКИ ОБЩИХ СПИСКОВ И MINIAPP ==="
if NODE_PATH="$repo/node_modules" timeout 720   node --test --test-concurrency=1     test_shared_widget.cjs     test_shared_widget_selection.cjs     test_today_shared_widget_boot.cjs     test_shared_groups.cjs     test_shared_item_links.cjs     test_today_local_render.cjs     test_today_order_fix.cjs     test_system_tab_today_isolation.cjs     test_resilience.cjs     test_miniapp_start_today.cjs     test_miniapp_self_diagnostics.cjs     test_miniapp_storage_write.cjs     test_today_weather_mobile_layout.cjs     > "$backup/tests.log" 2>&1; then
  tail -16 "$backup/tests.log"
  grep -qx '# fail 0' "$backup/tests.log"
  grep -Eq '^# pass [1-9][0-9]*$' "$backup/tests.log"
  echo "SHARED_OPTIONS_TESTS_PASS"
else
  grep -A 25 '^not ok ' "$backup/tests.log" || true
  tail -80 "$backup/tests.log"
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
echo "SHARED_OPTIONS_TESTS_PASS"
echo "SERVICE_ACTIVE"
echo "REPORT=$backup"

#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

if (( $# != 1 )) || [[ ! "$1" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Использование: bash deploy_today_weather_layout_20261114.sh <SHA>"
  exit 2
fi

repo=/root/dashboard
service=dashboard.service
marker=/var/lib/npcore/deployments/dashboard.sha
old=d8eed76176425fa18f5074f3fdf6a209c94a7278
target="$1"
branch=fix/today-weather-mobile-layout-20261114

mkdir -p /root/npcore-deploy-backups
backup=$(mktemp -d /root/npcore-deploy-backups/today-weather-XXXXXXXX)
wt="$backup/worktree"
updated=0

finish() {
  local rc=$?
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

echo "=== ПРОВЕРКА СЕРВЕРА ==="
test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test "$(cat "$marker")" = "$old"
test "$(git -C "$repo" branch --show-current)" = master
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
systemctl is-active --quiet "$service"
cp -p "$marker" "$backup/marker.sha"

echo "=== ПОЛУЧЕНИЕ ВЕРСИИ ==="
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
node --check test_today_weather_mobile_layout.cjs
node --check test_today_clean_separators.cjs
echo "SYNTAX_PASS"

echo "=== ТЕСТЫ ПОГОДЫ И МОБИЛЬНОГО ИНТЕРФЕЙСА ==="
if NODE_PATH="$repo/node_modules" timeout 600 \
  node --test --test-concurrency=1 \
  test_today_weather_mobile_layout.cjs \
  test_today_clean_separators.cjs \
  test_today_13_separators.cjs \
  test_today_order_fix.cjs \
  test_today_local_render.cjs \
  test_today_cards_incremental.cjs \
  test_today_shared_widget_boot.cjs \
  test_miniapp_start_today.cjs \
  test_system_floating_buttons.cjs \
  test_button_layout.cjs \
  test_miniapp_self_diagnostics.cjs \
  > "$backup/ui.log" 2>&1; then
  tail -16 "$backup/ui.log"
  grep -qx '# fail 0' "$backup/ui.log"
  grep -Eq '^# pass [1-9][0-9]*$' "$backup/ui.log"
  echo "MOBILE_UI_TESTS_PASS"
else
  grep -A 22 '^not ok ' "$backup/ui.log" || true
  tail -75 "$backup/ui.log"
  exit 1
fi

echo "=== ТЕСТЫ КАРТОЧЕК ПРОГНОЗА ==="
if timeout 120 python3 -m pytest -q test_weather_cards.py \
  > "$backup/weather.log" 2>&1; then
  tail -8 "$backup/weather.log"
  echo "WEATHER_TESTS_PASS"
else
  tail -35 "$backup/weather.log"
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
echo "MOBILE_UI_TESTS_PASS"
echo "WEATHER_TESTS_PASS"
echo "SERVICE_ACTIVE"
echo "REPORT=$backup"

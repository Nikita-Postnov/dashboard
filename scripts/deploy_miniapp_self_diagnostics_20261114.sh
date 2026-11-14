#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

if (( $# != 1 )) || [[ ! "$1" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Применение: bash deploy_miniapp_self_diagnostics_20261114.sh <SHA>"
  exit 2
fi

repo=/root/dashboard
service=dashboard.service
marker=/var/lib/npcore/deployments/dashboard.sha
old=f4971dc215e41c05bd4180d8859ddc1fa5f0d78d
target="$1"
branch=feat/miniapp-self-diagnostics-20261114

mkdir -p /root/npcore-deploy-backups
backup=$(mktemp -d /root/npcore-deploy-backups/self-diagnostics-XXXXXXXX)
wt="$backup/worktree"
updated=0

finish() {
  rc=$?
  trap - EXIT
  cd /root
  git -C "$repo" worktree remove --force "$wt" >/dev/null 2>&1 || true
  if [ "$rc" -ne 0 ]; then
    echo "=== УСТАНОВКА ОСТАНОВЛЕНА (код $rc) ==="
    if [ "$updated" -eq 1 ]; then
      echo "=== АВТОМАТИЧЕСКИЙ ОТКАТ ==="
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

echo "=== ПРОВЕРКА ТЕКУЩЕЙ ВЕРСИИ ==="
test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test "$(cat "$marker")" = "$old"
test "$(git -C "$repo" branch --show-current)" = master
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
systemctl is-active --quiet "$service"
cp -p "$marker" "$backup/marker.sha"

echo "=== ПРОВЕРКА ЦЕЛЕВОГО КОММИТА ==="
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
node --check miniapp_resilience.js
node --check test_miniapp_self_diagnostics.cjs
node --check test_resilience.cjs
python3 -m py_compile dashboard.py
echo "SYNTAX_PASS"

echo "=== НОВЫЕ ТЕСТЫ САМОДИАГНОСТИКИ ==="
if NODE_PATH="$repo/node_modules" timeout 360 \
  node --test --test-concurrency=1 \
  test_miniapp_self_diagnostics.cjs > "$backup/self.log" 2>&1; then
  tail -14 "$backup/self.log"
  grep -qx '# pass 9' "$backup/self.log"
  grep -qx '# fail 0' "$backup/self.log"
  echo "SELF_DIAGNOSTICS_PASS"
else
  grep -A 24 '^not ok ' "$backup/self.log" || true
  tail -65 "$backup/self.log"
  exit 1
fi

echo "=== РЕГРЕССИЯ MINIAPP И АВТОРИЗАЦИИ ==="
if NODE_PATH="$repo/node_modules" timeout 720 \
  node --test --test-concurrency=1 \
  test_resilience.cjs \
  test_system_center_ui.cjs \
  test_fetch_auth.cjs \
  test_calendar_private_ui.cjs \
  test_reminder_smart_input.cjs \
  > "$backup/regression.log" 2>&1; then
  tail -14 "$backup/regression.log"
  grep -qx '# fail 0' "$backup/regression.log"
  echo "REGRESSION_PASS"
else
  grep -A 24 '^not ok ' "$backup/regression.log" || true
  tail -70 "$backup/regression.log"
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
echo "SELF_DIAGNOSTICS_PASS"
echo "REGRESSION_PASS"
echo "SERVICE_ACTIVE"
echo "REPORT=$backup"

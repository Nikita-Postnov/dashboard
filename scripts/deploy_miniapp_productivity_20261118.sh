#!/usr/bin/env bash
# NPCore MiniApp productivity: isolated regressions before any production change.
# Usage: bash SCRIPT check TARGET_SHA EXPECTED_OLD_SHA
#        bash SCRIPT deploy TARGET_SHA EXPECTED_OLD_SHA
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

mode="${1:-}"
target="${2:-}"
old="${3:-}"
source_branch="${NPCORE_DEPLOY_BRANCH:-master}"
repo=/root/dashboard
unit=dashboard.service
marker=/var/lib/npcore/deployments/dashboard.sha
url=http://127.0.0.1:8081

if [[ "$mode" != check && "$mode" != deploy ]] ||
   ! [[ "$target" =~ ^[a-f0-9]{40}$ && "$old" =~ ^[a-f0-9]{40}$ ]]; then
  echo "Usage: SCRIPT check|deploy TARGET_SHA EXPECTED_OLD_SHA" >&2
  exit 2
fi

exec 9>/run/lock/npcore-dashboard-deploy.lock
flock -n 9 || { echo "Другой деплой dashboard уже выполняется" >&2; exit 1; }

test "$(git -C "$repo" branch --show-current)" = master
test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
git -C "$repo" cat-file -e "${target}^{commit}"
git -C "$repo" merge-base --is-ancestor "$old" "$target"

changed_files=$(git -C "$repo" diff --name-only "$old" "$target" | LC_ALL=C sort)
while IFS= read -r path; do
  [ -z "$path" ] && continue
  case "$path" in
    dashboard.py|deploy-dashboard.sh|miniapp.html|miniapp_productivity.py|miniapp_productivity.js|test_miniapp_productivity.py|test_miniapp_productivity.cjs|test_miniapp_serve.py|scripts/deploy_miniapp_productivity_20261118.sh) ;;
    *) echo "Незаявленное изменение: $path" >&2; exit 1 ;;
  esac
done <<< "$changed_files"
echo "=== ПОДТВЕРЖДЕННЫЕ ФАЙЛЫ ==="
printf '%s\n' "$changed_files"

mkdir -p /root/npcore-deploy-backups
dir=$(mktemp -d /root/npcore-deploy-backups/miniapp-productivity-XXXXXXXX)
wt="$dir/candidate"
changed=0
restarted=0
done_ok=0

cleanup() {
  rc=$?
  trap - EXIT
  if [[ $done_ok -eq 0 && $changed -eq 1 ]] &&
     [[ "$(git -C "$repo" rev-parse HEAD)" == "$target" ]]; then
    echo "=== АВТОМАТИЧЕСКИЙ ОТКАТ ==="
    if [[ -z "$(git -C "$repo" status --porcelain --untracked-files=no)" ]]; then
      git -C "$repo" reset --hard "$old" || true
      if [[ $restarted -eq 1 ]]; then
        systemctl restart "$unit" || true
      fi
    else
      echo "ОТКАТ НЕ ВЫПОЛНЕН: обнаружены новые изменения отслеживаемых файлов" >&2
    fi
  fi
  cd /
  git -C "$repo" worktree remove --force "$wt" >/dev/null 2>&1 || true
  echo "Диагностика и резервная версия: $dir"
  exit "$rc"
}
trap cleanup EXIT

echo "=== ИЗОЛИРОВАННАЯ КОПИЯ ==="
git -C "$repo" worktree add --detach "$wt" "$target"
cd "$wt"

echo "=== ПРОВЕРКА СИНТАКСИСА ==="
python3 -m py_compile dashboard.py miniapp_productivity.py \
  test_miniapp_productivity.py test_miniapp_serve.py
node --check miniapp_productivity.js
node --check test_miniapp_productivity.cjs
bash -n deploy-dashboard.sh
bash -n scripts/deploy_miniapp_productivity_20261118.sh

echo "=== РЕГРЕССИЯ JS ==="
if [[ ! -d "$repo/node_modules/jsdom" ]]; then
  echo "jsdom не найден в $repo/node_modules. Тесты остановлены до установки." >&2
  exit 1
fi
NODE_PATH="$repo/node_modules" node --test \
  test_miniapp_productivity.cjs \
  test_miniapp_boot_priority.cjs \
  test_quick_shared_entry.cjs

echo "=== РЕГРЕССИЯ PYTHON И АВТОРИЗАЦИИ ==="
python3 -m pytest -q \
  test_miniapp_productivity.py \
  test_miniapp_serve.py::test_productivity_panel_assets_and_private_api \
  test_auth_signatures.py

echo "=== ПРОВЕРКИ ПРОШЛИ ==="
if [[ "$mode" == check ]]; then
  done_ok=1
  echo "CHECK PASSED — production untouched"
  exit 0
fi

echo "=== ПРЕДУСЛОВИЯ ДЕПЛОЯ ==="
systemctl is-active --quiet "$unit"
git -C "$repo" check-ref-format --branch "$source_branch" >/dev/null
git -C "$repo" fetch origin "refs/heads/$source_branch:refs/remotes/origin/$source_branch"
test "$(git -C "$repo" rev-parse "refs/remotes/origin/$source_branch")" = "$target"
test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
status=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$url/api/health" || true)
test "$status" = 200

for path in dashboard.py miniapp.html deploy-dashboard.sh test_miniapp_serve.py; do
  cp -a "$repo/$path" "$dir/"
done
printf '%s\n' "$old" > "$dir/previous.sha"

echo "=== СОЗДАНИЕ РЕЗЕРВНОЙ КОПИИ SQLITE ==="
python3 - "$dir/reminders-before.db" <<'PY'
import sqlite3
import sys
src = sqlite3.connect('file:/root/telegram_bot/Data/reminders.db?mode=ro', uri=True, timeout=15)
dst = sqlite3.connect(sys.argv[1], timeout=15)
try:
    src.backup(dst, pages=200)
    if dst.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
        raise RuntimeError('SQLite backup integrity check failed')
finally:
    src.close()
    dst.close()
PY

echo "=== FAST-FORWARD И ПЕРЕЗАПУСК ==="
changed=1
git -C "$repo" merge --ff-only "$target"
restarted=1
systemctl restart "$unit"

echo "=== HTTP / MINIAPP / AUTH SMOKE ==="
healthy=0
for attempt in $(seq 1 30); do
  status=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$url/api/health" 2>/dev/null || true)
  if systemctl is-active --quiet "$unit" && [[ "$status" == 200 ]]; then
    healthy=1
    break
  fi
  sleep 2
done
test "$healthy" = 1
curl -fsS --max-time 10 -o "$dir/productivity.js" "$url/miniapp/productivity.js"
grep -q 'window.NPProductivity' "$dir/productivity.js"
curl -fsS --max-time 10 -o "$dir/served-miniapp.html" "$url/miniapp"
grep -q 'src="/miniapp/productivity.js"' "$dir/served-miniapp.html"
auth_code=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$url/api/productivity/projects" || true)
test "$auth_code" = 403
test "$(git -C "$repo" rev-parse HEAD)" = "$target"
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"

echo "=== ОБНОВЛЕНИЕ МАРКЕРА ==="
mkdir -p "$(dirname "$marker")"
printf '%s\n' "$target" > "$dir/installed.sha"
cp "$dir/installed.sha" "$marker.tmp.$$"
mv -f "$marker.tmp.$$" "$marker"

done_ok=1
echo "DEPLOY PASSED — $target"

#!/usr/bin/env bash
# NPCore MiniApp Vault: read-only regression preflight and guarded deployment.
# Usage: bash SCRIPT check|deploy TARGET_SHA EXPECTED_OLD_SHA
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

mode=${1:-}
target=${2:-}
old=${3:-}
repo=/root/dashboard
unit=dashboard.service
marker=/var/lib/npcore/deployments/dashboard.sha
branch=fix/miniapp-vault-card-quick-copy-20261119
url=http://127.0.0.1:8081

if [[ "$mode" != check && "$mode" != deploy ]] ||
   ! [[ "$target" =~ ^[a-f0-9]{40}$ && "$old" =~ ^[a-f0-9]{40}$ ]]; then
  echo "Usage: SCRIPT check|deploy TARGET_SHA EXPECTED_OLD_SHA" >&2
  exit 2
fi

exec 9>/run/lock/npcore-dashboard-deploy.lock
flock -n 9 || { echo "Другой деплой Dashboard уже выполняется" >&2; exit 1; }

echo "=== ПРОВЕРКА ВЕРСИИ И ОТСУТСТВИЯ ЛОКАЛЬНЫХ ИЗМЕНЕНИЙ ==="
test "$(git -C "$repo" branch --show-current)" = master
test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
test -s "$marker"
test "$(tr -d '\r\n' < "$marker")" = "$old"
systemctl is-active --quiet "$unit"

echo "=== ПРОВЕРКА КОММИТА GITHUB ==="
git -C "$repo" fetch origin "refs/heads/$branch:refs/remotes/origin/$branch"
test "$(git -C "$repo" rev-parse "refs/remotes/origin/$branch")" = "$target"
git -C "$repo" merge-base --is-ancestor "$old" "$target"

changed_files=$(git -C "$repo" diff --name-only "$old" "$target" | LC_ALL=C sort)
test -n "$changed_files"
while IFS= read -r file; do
  [[ -z "$file" ]] && continue
  case "$file" in
    miniapp.html|test_vault_card_click.cjs|.github/workflows/vault-copy.yml|scripts/deploy_vault_card_quickcopy_20261119.sh) ;;
    *) echo "Незаявленное изменение: $file" >&2; exit 1 ;;
  esac
done <<< "$changed_files"
echo "$changed_files"

mkdir -p /root/npcore-deploy-backups
dir=$(mktemp -d /root/npcore-deploy-backups/vault-card-XXXXXXXX)
wt="$dir/candidate"
changed=0
restarted=0
success=0

cleanup() {
  rc=$?
  trap - EXIT
  if [[ $changed -eq 1 && $success -eq 0 ]]; then
    echo "=== ОТКАТ УСТАНОВКИ ==="
    if [[ "$(git -C "$repo" rev-parse HEAD)" == "$target" ]] &&
       [[ -z "$(git -C "$repo" status --porcelain --untracked-files=no)" ]]; then
      git -C "$repo" reset --hard "$old" || true
    else
      echo "Автоматический Git-откат пропущен: неожиданное состояние репозитория" >&2
    fi
    if [[ -f "$dir/dashboard-marker.before" ]]; then
      cp -p "$dir/dashboard-marker.before" "$marker" || true
    fi
    if [[ $restarted -eq 1 ]]; then
      systemctl restart "$unit" || true
    fi
  fi
  cd /
  git -C "$repo" worktree remove --force "$wt" >/dev/null 2>&1 || true
  echo "Диагностика и резервная копия: $dir"
  exit "$rc"
}
trap cleanup EXIT

echo "=== ТЕСТОВАЯ КОПИЯ ==="
git -C "$repo" worktree add --detach "$wt" "$target"
cd "$wt"

echo "=== ПРОВЕРКА СИНТАКСИСА ==="
node --check test_vault_card_click.cjs
node --check test_vault_copy_value.cjs
node --check test_vault_notes.cjs
node --check test_shop_password.cjs
bash -n scripts/deploy_vault_card_quickcopy_20261119.sh
node <<'NODE'
const fs = require('fs');
const vm = require('vm');
const html = fs.readFileSync('miniapp.html', 'utf8');
const start = html.indexOf('const _vaultCardBusy = new Set();');
const end = html.indexOf('async function vaultShow(id)', start);
if (start < 0 || end <= start) throw Error('Quick-copy handler missing');
new vm.Script(html.slice(start, end), {filename: 'miniapp-vault-card.js'});
console.log('Vault card JS syntax OK');
NODE

echo "=== РЕГРЕССИЯ ХРАНИЛИЩА И MINIAPP ==="
test -d "$repo/node_modules/jsdom"
NODE_PATH="$repo/node_modules" node --test test_vault_card_click.cjs test_vault_copy_value.cjs \
  test_vault_notes.cjs test_shop_password.cjs test_miniapp_controls.cjs \
  | tee "$dir/vault-tests.log"

echo "=== PYTHON / HTTP-АВТОРИЗАЦИЯ ==="
python3 -m pytest -q test_auth_signatures.py test_miniapp_serve.py \
  | tee "$dir/server-tests.log"

echo "=== ВСЕ ПРЕДВАРИТЕЛЬНЫЕ ПРОВЕРКИ ПРОШЛИ ==="
if [[ "$mode" == check ]]; then
  success=1
  echo "CHECK PASSED — production untouched"
  exit 0
fi

echo "=== РЕЗЕРВНАЯ КОПИЯ ==="
test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
test "$(tr -d '\r\n' < "$marker")" = "$old"
systemctl is-active --quiet "$unit"
test "$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$url/api/health")" = "200"
cp -p "$repo/miniapp.html" "$dir/miniapp-before.html"
cp -p "$marker" "$dir/dashboard-marker.before"
printf '%s\n' "$old" > "$dir/previous.sha"

echo "=== FAST-FORWARD И ПЕРЕЗАПУСК ==="
changed=1
git -C "$repo" merge --ff-only "$target"
restarted=1
systemctl restart "$unit"

echo "=== HTTP / MINIAPP SMOKE ==="
healthy=0
for attempt in $(seq 1 30); do
  code=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$url/api/health" 2>/dev/null || true)
  if systemctl is-active --quiet "$unit" && [[ "$code" == "200" ]]; then
    healthy=1
    break
  fi
  sleep 2
done
test "$healthy" = 1
curl -fsS --max-time 15 -o "$dir/miniapp-after.html" "$url/miniapp"
grep -Fq 'const _vaultCardBusy = new Set();' "$dir/miniapp-after.html"
grep -Fq 'onclick="vaultCardClick(event,' "$dir/miniapp-after.html"
grep -Fq 'title="Изменить">✏️' "$dir/miniapp-after.html"
test "$(git -C "$repo" rev-parse HEAD)" = "$target"
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"

echo "=== ОБНОВЛЕНИЕ МАРКЕРА ==="
printf '%s\n' "$target" > "$dir/installed.sha"
cp "$dir/installed.sha" "$marker.tmp.$$"
mv -f "$marker.tmp.$$" "$marker"
test "$(tr -d '\r\n' < "$marker")" = "$target"
success=1
echo "DEPLOY PASSED — $target"

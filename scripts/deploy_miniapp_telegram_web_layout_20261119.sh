#!/usr/bin/env bash
# Telegram Web K/A MiniApp top inset and themed scrollbar fix.
# Usage: bash SCRIPT check TARGET_SHA EXPECTED_OLD_SHA
#        bash SCRIPT deploy TARGET_SHA EXPECTED_OLD_SHA
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

mode="${1:-}"
target="${2:-}"
old="${3:-}"
source_branch="${NPCORE_DEPLOY_BRANCH:-fix/miniapp-aiops-provider-status-20261118}"
repo=/root/dashboard
unit=dashboard.service
marker=/var/lib/npcore/deployments/dashboard.sha
url=http://127.0.0.1:8081

if [[ "$mode" != check && "$mode" != deploy ]] ||
   ! [[ "$target" =~ ^[a-f0-9]{40}$ && "$old" =~ ^[a-f0-9]{40}$ ]]; then
  echo "Usage: SCRIPT check|deploy TARGET_SHA EXPECTED_OLD_SHA" >&2
  exit 2
fi

git -C "$repo" check-ref-format --branch "$source_branch" >/dev/null
exec 9>/run/lock/npcore-dashboard-deploy.lock
flock -n 9 || { echo "Другой деплой Dashboard уже выполняется" >&2; exit 1; }
git -C "$repo" fetch -q origin "refs/heads/$source_branch:refs/remotes/origin/$source_branch"
test "$(git -C "$repo" rev-parse "refs/remotes/origin/$source_branch")" = "$target"

test "$(git -C "$repo" branch --show-current)" = master
test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
if [[ -f "$marker" ]]; then
  installed=""
  read -r installed < "$marker" || true
  if [[ "$installed" != "$old" ]]; then
    echo "Маркер Dashboard не совпадает с ожидаемой рабочей версией: $installed" >&2
    exit 1
  fi
fi
git -C "$repo" cat-file -e "${target}^{commit}"
git -C "$repo" merge-base --is-ancestor "$old" "$target"

changed_files=$(git -C "$repo" diff --name-only "$old" "$target" | LC_ALL=C sort)
while IFS= read -r path; do
  [[ -z "$path" ]] && continue
  case "$path" in
    miniapp.html|test_miniapp_telegram_web_layout.cjs|.github/workflows/miniapp-resilience.yml|scripts/deploy_miniapp_telegram_web_layout_20261119.sh) ;;
    *) echo "Незаявленное изменение: $path" >&2; exit 1 ;;
  esac
done <<< "$changed_files"

mkdir -p /root/npcore-deploy-backups
dir=$(mktemp -d /root/npcore-deploy-backups/miniapp-telegram-web-layout-XXXXXXXX)
wt="$dir/candidate"
changed=0
restarted=0
finished=0

cleanup() {
  rc=$?
  trap - EXIT
  if [[ $finished -eq 0 && $changed -eq 1 ]] &&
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
  echo "Резервная копия и диагностика: $dir"
  exit "$rc"
}
trap cleanup EXIT

echo "=== ИЗОЛИРОВАННАЯ КОПИЯ ==="
git -C "$repo" worktree add --detach "$wt" "$target"
if [[ ! -d "$repo/node_modules/jsdom" ]]; then
  echo "jsdom не найден в $repo/node_modules. Production не изменён." >&2
  exit 1
fi
ln -s "$repo/node_modules" "$wt/node_modules"
cd "$wt"

echo "=== СИНТАКСИС ==="
node --check test_miniapp_telegram_web_layout.cjs
bash -n scripts/deploy_miniapp_telegram_web_layout_20261119.sh

echo "=== РЕГРЕССИЯ MINIAPP ==="
NODE_PATH="$repo/node_modules" node --test \
  test_miniapp_telegram_web_layout.cjs \
  test_miniapp_keyboard_layout.cjs \
  test_button_layout.cjs

echo "=== ПРОВЕРКА HTTP-ВЕРСИОНИРОВАНИЯ ==="
python3 -m pytest -q \
  test_miniapp_serve.py::test_gzip_etag_304_and_new_version \
  test_miniapp_serve.py::test_liveupdate_client

echo "=== ПРОВЕРКИ ПРОШЛИ ==="
if [[ "$mode" == check ]]; then
  finished=1
  echo "CHECK PASSED — production untouched"
  exit 0
fi

echo "=== ПРЕДУСЛОВИЯ ДЕПЛОЯ ==="
systemctl is-active --quiet "$unit"
git -C "$repo" fetch origin "refs/heads/$source_branch:refs/remotes/origin/$source_branch"
test "$(git -C "$repo" rev-parse "refs/remotes/origin/$source_branch")" = "$target"
test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
status=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$url/api/health" || true)
test "$status" = 200

for file in miniapp.html test_miniapp_telegram_web_layout.cjs; do
  cp -a "$repo/$file" "$dir/"
done
printf '%s\n' "$old" > "$dir/previous.sha"

echo "=== FAST-FORWARD И ПЕРЕЗАПУСК ==="
changed=1
git -C "$repo" merge --ff-only "$target"
restarted=1
systemctl restart "$unit"

echo "=== HTTP / MINIAPP SMOKE ==="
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
curl -fsS --max-time 10 -o "$dir/served-miniapp.html" "$url/miniapp"
grep -q "var webTop = (platform === 'web'" "$dir/served-miniapp.html"
grep -q 'id="npcore-telegram-web-layout"' "$dir/served-miniapp.html"
test "$(git -C "$repo" rev-parse HEAD)" = "$target"
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"

echo "=== ОБНОВЛЕНИЕ МАРКЕРА ==="
mkdir -p "$(dirname "$marker")"
printf '%s\n' "$target" > "$dir/installed.sha"
tmp_marker="$marker.tmp.$BASHPID"
cp "$dir/installed.sha" "$tmp_marker"
mv -f "$tmp_marker" "$marker"

finished=1
echo "DEPLOY PASSED — $target"

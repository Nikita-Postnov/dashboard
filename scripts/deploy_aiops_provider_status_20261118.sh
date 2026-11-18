#!/usr/bin/env bash
# Deploy NPCore AI-Ops provider status in vps-infra and dashboard, with preflight and rollback.
# Usage: bash SCRIPT check|deploy DASHBOARD_TARGET DASHBOARD_OLD VPS_INFRA_TARGET VPS_INFRA_OLD
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

mode=${1:-}
target=${2:-}
old=${3:-}
infra_target=${4:-}
infra_old=${5:-}
repo=/root/dashboard
aiops=/root/ai_ops
watchdog=/root/adguard_groq_connect.sh
service=dashboard.service
marker=/var/lib/npcore/deployments/dashboard.sha
dash_branch=fix/miniapp-aiops-provider-status-20261118
infra_branch=fix/aiops-provider-health-separation-20261118
url=http://127.0.0.1:8081

if [[ "$mode" != check && "$mode" != deploy ]] ||
   ! [[ "$target" =~ ^[a-f0-9]{40}$ && "$old" =~ ^[a-f0-9]{40}$ &&
          "$infra_target" =~ ^[a-f0-9]{40}$ && "$infra_old" =~ ^[a-f0-9]{40}$ ]]; then
  echo "Usage: SCRIPT check|deploy DASHBOARD_TARGET DASHBOARD_OLD VPS_INFRA_TARGET VPS_INFRA_OLD" >&2
  exit 2
fi

exec 9>/run/lock/npcore-dashboard-deploy.lock
flock -n 9 || { echo "Другой деплой Dashboard выполняется" >&2; exit 1; }

test "$(git -C "$repo" branch --show-current)" = master
test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
systemctl is-active --quiet "$service"

git -C "$repo" fetch origin "refs/heads/$dash_branch:refs/remotes/origin/$dash_branch"
test "$(git -C "$repo" rev-parse "refs/remotes/origin/$dash_branch")" = "$target"
git -C "$repo" merge-base --is-ancestor "$old" "$target"

changed_files=$(git -C "$repo" diff --name-only "$old" "$target" | LC_ALL=C sort)
while IFS= read -r file; do
  [[ -z "$file" ]] && continue
  case "$file" in
    dashboard.py|miniapp_aiops_status.js|test_aiops_last.py|test_miniapp_aiops_status.cjs|test_miniapp_serve.py|scripts/deploy_aiops_provider_status_20261118.sh) ;;
    *) echo "Неожиданное изменение Dashboard: $file" >&2; exit 1 ;;
  esac
done <<< "$changed_files"

mkdir -p /root/npcore-deploy-backups
dir=$(mktemp -d /root/npcore-deploy-backups/aiops-provider-status-XXXXXXXX)
worktree="$dir/dashboard-candidate"
infra_repo="$dir/vps-infra"
timer_was_active=0
watchdog_timer_was_active=0
changed_aiops=0
changed_dashboard=0
restarted=0
finished=0

cleanup() {
  rc=$?
  trap - EXIT
  if [[ $finished -eq 0 && ( $changed_aiops -eq 1 || $changed_dashboard -eq 1 ) ]]; then
    echo "=== АВТОМАТИЧЕСКИЙ ОТКАТ ==="
    if [[ $changed_aiops -eq 1 ]]; then
      if [[ -f "$dir/watchdog.before" ]]; then
        cp -p "$dir/watchdog.before" "$watchdog.restore.$BASHPID"
        mv -f "$watchdog.restore.$BASHPID" "$watchdog" || true
      fi
      for file in ai_ops.py network_checks.py; do
        if [[ -f "$dir/$file.before" ]]; then
          cp -p "$dir/$file.before" "$aiops/.$file.restore.$$"
          mv -f "$aiops/.$file.restore.$$" "$aiops/$file" || true
        fi
      done
    fi
    if [[ $changed_dashboard -eq 1 ]] &&
       [[ "$(git -C "$repo" rev-parse HEAD)" == "$target" ]] &&
       [[ -z "$(git -C "$repo" status --porcelain --untracked-files=no)" ]]; then
      git -C "$repo" reset --hard "$old" || true
    fi
    if [[ -f "$dir/dashboard-marker.before" ]]; then
      cp -p "$dir/dashboard-marker.before" "$marker" || true
    fi
    if [[ -f "$dir/aiops-marker.before" ]]; then
      cp -p "$dir/aiops-marker.before" "/var/lib/npcore/deployments/aiops-vpsinfra.sha" || true
    else
      rm -f "/var/lib/npcore/deployments/aiops-vpsinfra.sha" || true
    fi
    if [[ $restarted -eq 1 ]]; then systemctl restart "$service" || true; fi
  fi
  if [[ $timer_was_active -eq 1 ]]; then systemctl start ai_ops.timer || true; fi
  if [[ $watchdog_timer_was_active -eq 1 ]]; then
    systemctl start adguard-groq-watchdog.timer || true
  fi
  cd /
  git -C "$repo" worktree remove --force "$worktree" >/dev/null 2>&1 || true
  echo "Отчёт и резервные копии: $dir"
  exit "$rc"
}
trap cleanup EXIT

echo "=== ЗАГРУЗКА И ПРОВЕРКА ИСТОЧНИКОВ ==="
git -C "$repo" worktree add --detach "$worktree" "$target"
infra_url=$(git -C "$repo" remote get-url origin)
case "$infra_url" in
  *Nikita-Postnov/dashboard*) infra_url="${infra_url/dashboard/vps-infra}" ;;
  *) echo "Неожиданный GitHub origin Dashboard" >&2; exit 1 ;;
esac
git clone --quiet --no-checkout "$infra_url" "$infra_repo"
git -C "$infra_repo" fetch --quiet origin "refs/heads/$infra_branch:refs/remotes/origin/$infra_branch"
test "$(git -C "$infra_repo" rev-parse "refs/remotes/origin/$infra_branch")" = "$infra_target"
git -C "$infra_repo" merge-base --is-ancestor "$infra_old" "$infra_target"
git -C "$infra_repo" checkout --quiet --detach "$infra_target"

for file in ai_ops.py network_checks.py; do
  test -s "$aiops/$file"
  git -C "$infra_repo" show "$infra_old:ai_ops/$file" | cmp -s "$aiops/$file" - || {
    echo "Код $file на VPS отличается от ожидаемой резервной версии. Остановлено без изменений." >&2
    exit 1
  }
done
test -s "$watchdog"
cmp -s "$infra_repo/scripts/adguard_groq_connect.sh" "$watchdog" || {
  echo "Защищённый сторож VPN на VPS отличается от сохранённой в GitHub версии. Установка остановлена без изменений." >&2
  exit 1
}
echo "Защищённый сторож VPN совпадает с GitHub — локальная защита сохранена"

echo "=== СИНТАКСИС ==="
python3 -m py_compile "$worktree/dashboard.py" "$infra_repo/ai_ops/ai_ops.py" "$infra_repo/ai_ops/network_checks.py"
node --check "$worktree/miniapp_aiops_status.js"
node --check "$worktree/test_miniapp_aiops_status.cjs"
bash -n "$infra_repo/scripts/adguard_groq_connect.sh"
bash -n "$worktree/scripts/deploy_aiops_provider_status_20261118.sh"

echo "=== ТЕСТЫ AI-OPS ==="
(
  cd "$infra_repo"
  python3 -m pytest -q tests/test_network_checks.py tests/test_aiops_incidents.py \
    tests/test_aiops_openrouter_fallback.py tests/test_aiops_recovery.py \
    tests/test_adguard_watchdog.py tests/test_deploy_aiops.py
) | tee "$dir/aiops-tests.log"

echo "=== ТЕСТЫ DASHBOARD ==="
test -d "$repo/node_modules/jsdom"
(
  cd "$worktree"
  NODE_PATH="$repo/node_modules" node --test test_miniapp_aiops_status.cjs \
    test_miniapp_productivity.cjs test_miniapp_boot_priority.cjs
  python3 -m pytest -q test_aiops_last.py \
    test_miniapp_serve.py::test_aiops_status_asset_injected_into_miniapp \
    test_miniapp_serve.py::test_gzip_etag_304_and_new_version \
    test_auth_signatures.py
) | tee "$dir/dashboard-tests.log"

echo "=== РЕГРЕССИОННЫЕ ПРОВЕРКИ ПРОШЛИ ==="
if [[ "$mode" == check ]]; then
  finished=1
  echo "CHECK PASSED — production untouched"
  exit 0
fi

echo "=== РЕЗЕРВИРОВАНИЕ И ОСТАНОВКА ТАЙМЕРА ==="
for file in ai_ops.py network_checks.py; do cp -p "$aiops/$file" "$dir/$file.before"; done
cp -p "$watchdog" "$dir/watchdog.before"
printf '%s\n' "$old" > "$dir/dashboard-before.sha"
if [[ -f "$marker" ]]; then cp -p "$marker" "$dir/dashboard-marker.before"; fi
if [[ -f /var/lib/npcore/deployments/aiops-vpsinfra.sha ]]; then
  cp -p /var/lib/npcore/deployments/aiops-vpsinfra.sha "$dir/aiops-marker.before"
fi
if systemctl is-active --quiet ai_ops.timer; then
  timer_was_active=1
  systemctl stop ai_ops.timer
fi
if systemctl is-active --quiet adguard-groq-watchdog.timer; then
  watchdog_timer_was_active=1
  systemctl stop adguard-groq-watchdog.timer
fi
if systemctl is-active --quiet adguard-groq-watchdog.service; then
  echo "Сторож VPN сейчас выполняется — установка отменена без изменений" >&2
  exit 1
fi
if systemctl is-active --quiet ai_ops.service ||
   pgrep -f '/root/ai_ops/ai_ops[.]py' >/dev/null; then
  echo "AI-Ops выполняет проверку — установка отменена без изменений" >&2
  exit 1
fi
exec 8>"$aiops/run.lock"
flock -n 8 || { echo "AI-Ops занят — установка отменена" >&2; exit 1; }

echo "=== УСТАНОВКА AI-OPS ==="
changed_aiops=1
for file in network_checks.py ai_ops.py; do
  install -m 644 "$infra_repo/ai_ops/$file" "$aiops/.$file.npcore.$$"
  mv -f "$aiops/.$file.npcore.$$" "$aiops/$file"
done
python3 -m py_compile "$aiops/ai_ops.py" "$aiops/network_checks.py"
bash -n "$watchdog"
cmp -s "$infra_repo/scripts/adguard_groq_connect.sh" "$watchdog"
echo "Сторож VPN не перезаписывался"

echo "=== ОБНОВЛЕНИЕ DASHBOARD ==="
changed_dashboard=1
git -C "$repo" merge --ff-only "$target"
restarted=1
systemctl restart "$service"

echo "=== HTTP / MINIAPP / AUTH SMOKE ==="
healthy=0
for attempt in $(seq 1 30); do
  status=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$url/api/health" 2>/dev/null || true)
  if systemctl is-active --quiet "$service" && [[ "$status" == 200 ]]; then
    healthy=1
    break
  fi
  sleep 2
done
test "$healthy" = 1
curl -fsS --max-time 10 -o "$dir/aiops-status.js" "$url/miniapp/aiops-status.js"
grep -q 'NPAIOpsProviderStatus' "$dir/aiops-status.js"
curl -fsS --max-time 10 -o "$dir/miniapp.html" "$url/miniapp"
grep -q 'src="/miniapp/aiops-status.js"' "$dir/miniapp.html"
auth_code=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$url/api/aiops/status" || true)
test "$auth_code" = 403
test "$(git -C "$repo" rev-parse HEAD)" = "$target"
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"

echo "=== ОБНОВЛЕНИЕ МАРКЕРА ==="
mkdir -p "$(dirname "$marker")"
printf '%s\n' "$target" > "$dir/dashboard-installed.sha"
cp "$dir/dashboard-installed.sha" "$marker.tmp.$$"
mv -f "$marker.tmp.$$" "$marker"
printf '%s\n' "$infra_target" > "$dir/aiops-installed.sha"
cp "$dir/aiops-installed.sha" "/var/lib/npcore/deployments/aiops-vpsinfra.sha.tmp.$$"
mv -f "/var/lib/npcore/deployments/aiops-vpsinfra.sha.tmp.$$" "/var/lib/npcore/deployments/aiops-vpsinfra.sha"

echo "=== ВОССТАНОВЛЕНИЕ ТАЙМЕРОВ ==="
if [[ $timer_was_active -eq 1 ]]; then
  systemctl start ai_ops.timer
  systemctl is-active --quiet ai_ops.timer
  timer_was_active=0
fi
if [[ $watchdog_timer_was_active -eq 1 ]]; then
  systemctl start adguard-groq-watchdog.timer
  systemctl is-active --quiet adguard-groq-watchdog.timer
  watchdog_timer_was_active=0
fi
finished=1
echo "DEPLOY PASSED — Dashboard $target / AI-Ops $infra_target"

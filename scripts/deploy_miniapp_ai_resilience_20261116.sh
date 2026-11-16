#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

if (( $# != 1 )) || [[ ! "$1" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Использование: bash deploy_miniapp_ai_resilience_20261116.sh <SHA>"
  exit 2
fi

repo=/root/dashboard
service=dashboard.service
branch=fix/miniapp-ai-resilience-20261116
remote_base=f6c6d5742c5d81678e5dc1cd382c0f3035389005
installed_base=aac0f8012277c102a53d0ee51956044477a87558
marker=/var/lib/npcore/deployments/dashboard.sha
target="$1"
report_root=/root/npcore-deploy-backups
mkdir -p "$report_root"
report=$(mktemp -d "$report_root/miniapp-ai-XXXXXXXX")
wt="$report/candidate"
old=""
install_started=0
marker_present=0
git_push_done=0

finish() {
  rc=$?
  trap - EXIT
  cd /root
  if (( rc != 0 && install_started == 1 && git_push_done == 0 )); then
    echo "=== АВТОМАТИЧЕСКИЙ ОТКАТ ==="
    git -C "$repo" merge --abort >/dev/null 2>&1 || true
    git -C "$repo" reset --hard "$old" || true
    if (( marker_present == 1 )); then
      cp "$report/marker.before" "$marker" || true
    else
      rm -f "$marker"
    fi
    systemctl restart "$service" || true
    systemctl is-active --quiet "$service" && echo "ROLLBACK_DASHBOARD_ACTIVE" || true
  fi
  git -C "$repo" worktree remove --force "$wt" >/dev/null 2>&1 || true
  echo "REPORT=$report"
  if (( rc == 0 )); then
    echo "MINIAPP_AI_DEPLOY_PASS"
  else
    echo "MINIAPP_AI_DEPLOY_FAILED"
  fi
  exit "$rc"
}
trap finish EXIT

echo "=== КОНТРОЛЬ ТЕКУЩЕЙ ВЕРСИИ ==="
old=$(git -C "$repo" rev-parse HEAD)
test "$old" = "$installed_base" || {
  echo "UNEXPECTED_INSTALLED_REVISION=$old"
  exit 1
}
test "$(git -C "$repo" branch --show-current)" = master
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
systemctl is-active --quiet "$service"
command -v python3 >/dev/null
if [[ -f "$marker" ]]; then
  cp "$marker" "$report/marker.before"
  marker_present=1
fi

echo "=== ПОЛУЧЕНИЕ ИЗОЛИРОВАННОГО ИСПРАВЛЕНИЯ ==="
git -C "$repo" fetch -q origin \
  "refs/heads/master:refs/remotes/origin/master" \
  "refs/heads/$branch:refs/remotes/origin/$branch"
test "$(git -C "$repo" rev-parse refs/remotes/origin/master)" = "$remote_base" || {
  echo "GITHUB_MASTER_CHANGED"
  exit 1
}
test "$(git -C "$repo" rev-parse "refs/remotes/origin/$branch")" = "$target"
git -C "$repo" merge-base --is-ancestor "$remote_base" "$old"
git -C "$repo" merge-base --is-ancestor "$remote_base" "$target"
git -C "$repo" worktree add --detach "$wt" "$target"
git -C "$repo" diff --name-only "$remote_base" "$target" > "$report/changes.txt"

echo "=== ПРОВЕРКА КОДА И РЕГРЕССИЙ ==="
(
  cd "$wt"
  python3 - <<'PY'
from pathlib import Path
for name in (
    "dashboard.py",
    "miniapp_ai_resilience.py",
    "test_miniapp_ai_resilience.py",
):
    compile(Path(name).read_bytes(), name, "exec")
print("PYTHON_SYNTAX_PASS")
PY
  PYTHONPATH="$wt" timeout 240 python3 -m pytest -q \
    test_miniapp_ai_resilience.py \
    test_groq_fallback.py \
    test_gpt_openrouter_call.py \
    test_gpt_model_recovery.py \
    test_miniapp_serve.py
) > "$report/tests.log" 2>&1 || {
  echo "=== ОШИБКИ ТЕСТОВ ==="
  tail -120 "$report/tests.log"
  exit 1
}
tail -28 "$report/tests.log"
echo "MINIAPP_AI_REGRESSION_PASS"

echo "=== ПРОВЕРКА ВОЗМОЖНОСТИ СИНХРОНИЗАЦИИ ==="
git -C "$repo" push --dry-run origin "$old:refs/heads/master" \
  > "$report/push-check.log" 2>&1 || {
  echo "GITHUB_PUSH_DRY_RUN_FAILED"
  exit 1
}

echo "=== БЕЗОПАСНОЕ ОБЪЕДИНЕНИЕ С УСТАНОВЛЕННЫМИ ИСПРАВЛЕНИЯМИ MINIAPP ==="
install_started=1
git -C "$repo" merge --no-edit --no-ff "$target"
merged=$(git -C "$repo" rev-parse HEAD)
test -z "$(git -C "$repo" status --porcelain --untracked-files=no)"
test -f "$repo/miniapp_ai_resilience.py"
test -f "$repo/test_android_reminder_draft_focus.cjs"

echo "=== ПЕРЕЗАПУСК И HTTP-ПРОВЕРКА ==="
systemctl restart "$service"
sleep 6
systemctl is-active --quiet "$service"
pid=$(systemctl show "$service" -p MainPID --value)
test "$pid" -gt 0
kill -0 "$pid"
test "$(curl -sS --max-time 8 -o /dev/null -w '%{http_code}' \
  http://127.0.0.1:8081/api/health)" = "200"
test "$(curl -sS --max-time 8 -o /dev/null -w '%{http_code}' \
  http://127.0.0.1:8081/miniapp)" = "200"
echo "DASHBOARD_HTTP_PASS"

echo "=== ЗАПИСЬ ВЕРСИИ И GITHUB ==="
mkdir -p "$(dirname "$marker")"
printf '%s\n' "$merged" > "$marker"
git -C "$repo" push origin "$merged:refs/heads/master" \
  > "$report/push.log" 2>&1 || {
  echo "GITHUB_PUSH_FAILED"
  tail -15 "$report/push.log"
  exit 1
}
git_push_done=1
echo "INSTALLED_SHA=$merged"
echo "MINIAPP_AI_ROUTER_READY"

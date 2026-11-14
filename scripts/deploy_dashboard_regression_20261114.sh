#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

if (( $# != 1 )) || [[ ! "$1" =~ ^[a-f0-9]{40}$ ]]; then
  echo "Укажите проверенный SHA исправления"
  exit 2
fi

repo=/root/dashboard
service=dashboard.service
marker=/var/lib/npcore/deployments/dashboard.sha
branch=fix/dashboard-full-regression-20261114
old=b36460745119b9d1e6fb10ba5ddd4b1a8cb1c537
target="$1"
mkdir -p /root/npcore-deploy-backups
report=$(mktemp -d /root/npcore-deploy-backups/dashboard-regression-XXXXXXXX)
wt="$report/worktree"
installed=0

finish() {
  rc=$?
  trap - EXIT
  cd /root
  git -C "$repo" worktree remove --force "$wt" >/dev/null 2>&1 || true
  if (( rc != 0 )); then
    echo "=== ПРОВЕРКА НЕ ПРОЙДЕНА ==="
    if (( installed == 1 )); then
      git -C "$repo" reset --hard "$old" || true
      if [[ -f "$report/marker.before" ]]; then
        cp "$report/marker.before" "$marker" || true
      fi
      systemctl restart "$service" || true
      if systemctl is-active --quiet "$service"; then
        echo "ROLLBACK_SERVICE_ACTIVE"
      fi
    fi
    echo "REGRESSION_DEPLOY_FAILED"
    echo "REPORT=$report"
  fi
  exit "$rc"
}
trap finish EXIT

echo "=== ПРОВЕРКА РАБОЧЕЙ ВЕРСИИ ==="
test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test "$(git -C "$repo" branch --show-current)" = master
test -z "$(git -C "$repo" status --porcelain)"
systemctl is-active --quiet "$service"
test -x /usr/bin/node
command -v python3 >/dev/null

if [[ -f "$marker" ]]; then
  cp "$marker" "$report/marker.before"
  current_marker=$(cat "$marker")
  case "$current_marker" in
    6996f048d88332f942e957c658a2294cac96785c|"$old") ;;
    *) echo "Неожиданный маркер установки: $current_marker"; exit 1 ;;
  esac
fi

echo "=== ПОЛУЧЕНИЕ ЦЕЛЕВОЙ ВЕРСИИ ==="
git -C "$repo" fetch -q origin \
  "refs/heads/$branch:refs/remotes/origin/$branch"
git -C "$repo" fetch -q origin master
test "$(git -C "$repo" rev-parse origin/master)" = "$old"
test "$(git -C "$repo" rev-parse "refs/remotes/origin/$branch")" = "$target"
git -C "$repo" merge-base --is-ancestor "$old" "$target"
git -C "$repo" push --dry-run origin "$target:refs/heads/master" > "$report/push-check.log" 2>&1
git -C "$repo" worktree add --detach "$wt" "$target"

echo "=== ПОДКЛЮЧЕНИЕ ЗАВИСИМОСТЕЙ NODE.JS ==="
# Зависимости уже установлены в рабочем проекте. Тестовая копия
# получает ссылку только для чтения исходного дерева приложения.
test -d "$repo/node_modules"
test ! -e "$wt/node_modules"
ln -s "$repo/node_modules" "$wt/node_modules"
(
  cd "$wt"
  node - <<'JS'
const path = require('node:path');
for (const name of ['jsdom', 'fake-indexeddb']) {
  const modulePath = require.resolve(name);
  const expected = path.resolve('/root/dashboard/node_modules') + path.sep;
  if (!modulePath.startsWith(expected)) {
    throw new Error('Неверный каталог зависимости ' + name + ': ' + modulePath);
  }
  require(name);
}
console.log('NODE_DEPS_PASS');
JS
)

echo "=== ПРОВЕРКА СИНТАКСИСА ==="
(
  cd "$wt"
  python3 - <<'PY'
from pathlib import Path
for filename in (
    'test_desk_link.py',
    'test_creation_attachments.py',
    'test_workspace.py',
):
    compile(Path(filename).read_bytes(), filename, 'exec')
print('PYTHON_SYNTAX_PASS')
PY
  for source in miniapp_today_shared_widget.js shared_widget_integration.cjs test_currency_map.cjs; do
    node --check "$source"
  done
)
echo "JAVASCRIPT_SYNTAX_PASS"

echo "=== СВЕРКА ХЕША КЛИЕНТСКИХ РЕСУРСОВ ==="
(
  cd "$wt"
  python3 - <<'PY'
import hashlib
from pathlib import Path
names = (
 'miniapp_workspace.js', 'miniapp_records.js', 'miniapp_devtools.js',
 'miniapp_qa_tools.js', 'miniapp_receipts.js', 'miniapp_shared_images.js',
 'miniapp_calculator.js', 'miniapp_today_shared_widget.js',
)
hash_ = hashlib.sha256()
for name in names:
    hash_.update(name.encode())
    hash_.update(Path(name).read_bytes())
html = Path('miniapp.html').read_text(encoding='utf-8')
assert '<!-- WORKSPACE-ASSETS:' + hash_.hexdigest() + ' -->' in html
assert '/miniapp/records.js?v=' + hash_.hexdigest()[:16] in html
print('WORKSPACE_ASSETS_HASH_PASS')
PY
)

echo "=== АДРЕСНЫЙ ТЕСТ ОТЛОЖЕННОЙ СИНХРОНИЗАЦИИ ==="
(
  cd "$wt"
  env -u NP_WORKSPACE_FAST -u NP_BENCH_NO_CSS \
    timeout 120 node --test --test-reporter=tap \
    --test-name-pattern 'foreground sync defers during typing and preserves scroll after it resumes' \
    test_workspace.cjs
) > "$report/focus-workspace.log" 2>&1 || {
  grep -A 35 -B 3 'not ok ' "$report/focus-workspace.log" | head -100 || true
  tail -20 "$report/focus-workspace.log"
  exit 1
}
grep -q '^# pass 1
    test_currency_map.cjs \
    test_shared_widget.cjs \
    test_shared_widget_selection.cjs \
    test_today_shared_widget_boot.cjs \
    test_system_tab_today_isolation.cjs
) > "$report/node-tests.log" 2>&1 || {
  tail -100 "$report/node-tests.log"
  exit 1
}
tail -15 "$report/node-tests.log"
echo "NODE_REGRESSION_PASS"

echo "=== РЕГРЕССИЯ API И ИНТЕГРАЦИЙ ==="
(
  cd "$wt"
  PYTHONPATH="$wt" timeout 900 python3 -m pytest -q \
    test_desk_link.py \
    test_shared_link_automation.py \
    test_fx.py \
    test_shared_widget_integration.py \
    test_workspace_api.py \
    test_reminder_precomplete.py \
    test_reminder_done_no_double_skip.py
) > "$report/python-tests.log" 2>&1 || {
  tail -120 "$report/python-tests.log"
  exit 1
}
tail -18 "$report/python-tests.log"
echo "API_REGRESSION_PASS"

echo "=== РЕГРЕССИЯ WORKSPACE ==="
(
  cd "$wt"
  PYTHONPATH="$wt" timeout 1200 python3 -m pytest -q -s test_workspace.py
) > "$report/workspace-tests.log" 2>&1 || {
  echo "=== ОШИБКИ WORKSPACE ==="
  grep -A 32 -B 3 'not ok [0-9]' "$report/workspace-tests.log" | head -150 || true
  grep -E 'Workspace: пакет .*запуск' "$report/workspace-tests.log" | tail -6 || true
  tail -18 "$report/workspace-tests.log"
  exit 1
}
tail -24 "$report/workspace-tests.log"
echo "WORKSPACE_REGRESSION_PASS"

echo "=== УСТАНОВКА ==="
installed=1
git -C "$repo" merge --ff-only "$target"
test "$(git -C "$repo" rev-parse HEAD)" = "$target"
systemctl restart "$service"
sleep 6
systemctl is-active --quiet "$service"
pid=$(systemctl show "$service" -p MainPID --value)
test "$pid" -gt 0
kill -0 "$pid"

if [[ -f "$report/marker.before" ]]; then
  mkdir -p "$(dirname "$marker")"
  printf '%s\n' "$target" > "$report/marker.new"
  mv "$report/marker.new" "$marker"
fi

echo "=== СИНХРОНИЗАЦИЯ С GITHUB ==="
git -C "$repo" push origin HEAD:refs/heads/master
test "$(git -C "$repo" ls-remote origin refs/heads/master | awk '{print $1}')" = "$target"
test -z "$(git -C "$repo" status --porcelain)"

echo "=== РЕЗУЛЬТАТ ==="
echo "DEPLOY_SUCCESS"
echo "VERSION=$target"
echo "WORKSPACE_ASSETS_HASH_PASS"
echo "NODE_REGRESSION_PASS"
echo "API_REGRESSION_PASS"
echo "WORKSPACE_REGRESSION_PASS"
echo "SERVICE_ACTIVE"
echo "GITHUB_SYNC_PASS"
echo "REPORT=$report"
 "$report/focus-workspace.log"
grep -q '^# fail 0
    test_currency_map.cjs \
    test_shared_widget.cjs \
    test_shared_widget_selection.cjs \
    test_today_shared_widget_boot.cjs \
    test_system_tab_today_isolation.cjs
) > "$report/node-tests.log" 2>&1 || {
  tail -100 "$report/node-tests.log"
  exit 1
}
tail -15 "$report/node-tests.log"
echo "NODE_REGRESSION_PASS"

echo "=== РЕГРЕССИЯ API И ИНТЕГРАЦИЙ ==="
(
  cd "$wt"
  PYTHONPATH="$wt" timeout 900 python3 -m pytest -q \
    test_desk_link.py \
    test_shared_link_automation.py \
    test_fx.py \
    test_shared_widget_integration.py \
    test_workspace_api.py \
    test_reminder_precomplete.py \
    test_reminder_done_no_double_skip.py
) > "$report/python-tests.log" 2>&1 || {
  tail -120 "$report/python-tests.log"
  exit 1
}
tail -18 "$report/python-tests.log"
echo "API_REGRESSION_PASS"

echo "=== РЕГРЕССИЯ WORKSPACE ==="
(
  cd "$wt"
  PYTHONPATH="$wt" timeout 1200 python3 -m pytest -q -s test_workspace.py
) > "$report/workspace-tests.log" 2>&1 || {
  tail -110 "$report/workspace-tests.log"
  exit 1
}
tail -24 "$report/workspace-tests.log"
echo "WORKSPACE_REGRESSION_PASS"

echo "=== УСТАНОВКА ==="
installed=1
git -C "$repo" merge --ff-only "$target"
test "$(git -C "$repo" rev-parse HEAD)" = "$target"
systemctl restart "$service"
sleep 6
systemctl is-active --quiet "$service"
pid=$(systemctl show "$service" -p MainPID --value)
test "$pid" -gt 0
kill -0 "$pid"

if [[ -f "$report/marker.before" ]]; then
  mkdir -p "$(dirname "$marker")"
  printf '%s\n' "$target" > "$report/marker.new"
  mv "$report/marker.new" "$marker"
fi

echo "=== СИНХРОНИЗАЦИЯ С GITHUB ==="
git -C "$repo" push origin HEAD:refs/heads/master
test "$(git -C "$repo" ls-remote origin refs/heads/master | awk '{print $1}')" = "$target"
test -z "$(git -C "$repo" status --porcelain)"

echo "=== РЕЗУЛЬТАТ ==="
echo "DEPLOY_SUCCESS"
echo "VERSION=$target"
echo "WORKSPACE_ASSETS_HASH_PASS"
echo "NODE_REGRESSION_PASS"
echo "API_REGRESSION_PASS"
echo "WORKSPACE_REGRESSION_PASS"
echo "SERVICE_ACTIVE"
echo "GITHUB_SYNC_PASS"
echo "REPORT=$report"
 "$report/focus-workspace.log"
echo "FOCUS_WORKSPACE_PASS"

echo "=== РЕГРЕССИЯ JS ==="
(
  cd "$wt"
  timeout 300 node --test \
    test_currency_map.cjs \
    test_shared_widget.cjs \
    test_shared_widget_selection.cjs \
    test_today_shared_widget_boot.cjs \
    test_system_tab_today_isolation.cjs
) > "$report/node-tests.log" 2>&1 || {
  tail -100 "$report/node-tests.log"
  exit 1
}
tail -15 "$report/node-tests.log"
echo "NODE_REGRESSION_PASS"

echo "=== РЕГРЕССИЯ API И ИНТЕГРАЦИЙ ==="
(
  cd "$wt"
  PYTHONPATH="$wt" timeout 900 python3 -m pytest -q \
    test_desk_link.py \
    test_shared_link_automation.py \
    test_fx.py \
    test_shared_widget_integration.py \
    test_workspace_api.py \
    test_reminder_precomplete.py \
    test_reminder_done_no_double_skip.py
) > "$report/python-tests.log" 2>&1 || {
  tail -120 "$report/python-tests.log"
  exit 1
}
tail -18 "$report/python-tests.log"
echo "API_REGRESSION_PASS"

echo "=== РЕГРЕССИЯ WORKSPACE ==="
(
  cd "$wt"
  PYTHONPATH="$wt" timeout 1200 python3 -m pytest -q -s test_workspace.py
) > "$report/workspace-tests.log" 2>&1 || {
  tail -110 "$report/workspace-tests.log"
  exit 1
}
tail -24 "$report/workspace-tests.log"
echo "WORKSPACE_REGRESSION_PASS"

echo "=== УСТАНОВКА ==="
installed=1
git -C "$repo" merge --ff-only "$target"
test "$(git -C "$repo" rev-parse HEAD)" = "$target"
systemctl restart "$service"
sleep 6
systemctl is-active --quiet "$service"
pid=$(systemctl show "$service" -p MainPID --value)
test "$pid" -gt 0
kill -0 "$pid"

if [[ -f "$report/marker.before" ]]; then
  mkdir -p "$(dirname "$marker")"
  printf '%s\n' "$target" > "$report/marker.new"
  mv "$report/marker.new" "$marker"
fi

echo "=== СИНХРОНИЗАЦИЯ С GITHUB ==="
git -C "$repo" push origin HEAD:refs/heads/master
test "$(git -C "$repo" ls-remote origin refs/heads/master | awk '{print $1}')" = "$target"
test -z "$(git -C "$repo" status --porcelain)"

echo "=== РЕЗУЛЬТАТ ==="
echo "DEPLOY_SUCCESS"
echo "VERSION=$target"
echo "WORKSPACE_ASSETS_HASH_PASS"
echo "NODE_REGRESSION_PASS"
echo "API_REGRESSION_PASS"
echo "WORKSPACE_REGRESSION_PASS"
echo "SERVICE_ACTIVE"
echo "GITHUB_SYNC_PASS"
echo "REPORT=$report"

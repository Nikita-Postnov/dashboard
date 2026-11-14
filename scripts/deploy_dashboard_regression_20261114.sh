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

echo "=== ПРОВЕРКА ФОКУСА РЕДАКТОРА ЗАМЕТКИ ==="
(
  cd "$wt"
  env -u NP_WORKSPACE_FAST -u NP_BENCH_NO_CSS \
    timeout 120 node --test --test-reporter=tap \
    --test-name-pattern '^workspace keyboard shortcuts do not steal focus from an open note editor$' \
    test_workspace.cjs
) > "$report/editor-focus.log" 2>&1 || {
  grep -A 38 -B 3 'not ok ' "$report/editor-focus.log" | head -100 || true
  tail -20 "$report/editor-focus.log"
  exit 1
}
grep -qx '# pass 1' "$report/editor-focus.log"
grep -qx '# fail 0' "$report/editor-focus.log"
echo "EDITOR_FOCUS_PASS"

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
grep -qx '# pass 1' "$report/focus-workspace.log"
grep -qx '# fail 0' "$report/focus-workspace.log"
echo "FOCUS_WORKSPACE_PASS"

echo "=== АДРЕСНЫЙ ТЕСТ КОНКУРЕНТНОЙ СИНХРОНИЗАЦИИ ==="
(
  cd "$wt"
  env -u NP_WORKSPACE_FAST -u NP_BENCH_NO_CSS \
    timeout 120 node --test --test-reporter=tap \
    --test-name-pattern 'overlapping foreground sync requests wait for the current remote refresh' \
    test_workspace.cjs
) > "$report/concurrent-workspace.log" 2>&1 || {
  grep -A 38 -B 3 'not ok ' "$report/concurrent-workspace.log" | head -100 || true
  tail -20 "$report/concurrent-workspace.log"
  exit 1
}
grep -qx '# pass 1' "$report/concurrent-workspace.log"
grep -qx '# fail 0' "$report/concurrent-workspace.log"
echo "CONCURRENT_WORKSPACE_PASS"

echo "=== ПРОВЕРКА ЧТЕНИЯ INDEXEDDB ==="
(
  cd "$wt"
  NP_WORKSPACE_FAST=1 timeout 120 node --test --test-reporter=tap \
    --test-name-pattern '^(?:read-only IndexedDB operations do not flag foreground edits|background read-cache writes do not block foreground refresh)$' \
    test_workspace.cjs
) > "$report/readonly-workspace.log" 2>&1 || {
  grep -A 38 -B 3 'not ok ' "$report/readonly-workspace.log" | head -100 || true
  tail -20 "$report/readonly-workspace.log"
  exit 1
}
grep -qx '# pass 2' "$report/readonly-workspace.log"
grep -qx '# fail 0' "$report/readonly-workspace.log"
echo "READONLY_WORKSPACE_PASS"

echo "=== АДРЕСНЫЕ ТЕСТЫ ПРОКРУТКИ И ОБНОВЛЕНИЯ ==="
(
  cd "$wt"
  env -u NP_WORKSPACE_FAST -u NP_BENCH_NO_CSS \
    timeout 180 node --test --test-reporter=tap \
    --test-name-pattern '^(?:background refresh preserves a newer scroll position chosen while waiting for HTTP|background refresh corrects a passive layout shift without user scrolling|typing that begins while refresh waits for HTTP is not overwritten)$' \
    test_workspace.cjs
) > "$report/scroll-workspace.log" 2>&1 || {
  grep -A 38 -B 3 'not ok ' "$report/scroll-workspace.log" | head -100 || true
  tail -20 "$report/scroll-workspace.log"
  exit 1
}
grep -qx '# pass 3' "$report/scroll-workspace.log"
grep -qx '# fail 0' "$report/scroll-workspace.log"
echo "SCROLL_WORKSPACE_PASS"

echo "=== ПРОВЕРКА ВОСПРОИЗВОДИМОСТИ ОБНОВЛЕНИЯ ПОКУПОК ==="
for attempt in 1 2 3; do
  (
    cd "$wt"
    env -u NP_WORKSPACE_FAST -u NP_BENCH_NO_CSS \
      timeout 120 node --test --test-reporter=tap \
      --test-name-pattern '^background refresh preserves a newer scroll position chosen while waiting for HTTP$' \
      test_workspace.cjs
  ) > "$report/scroll-repeat-$attempt.log" 2>&1 || {
    grep -A 38 -B 3 'not ok ' "$report/scroll-repeat-$attempt.log" | head -100 || true
    tail -20 "$report/scroll-repeat-$attempt.log"
    exit 1
  }
  grep -qx '# pass 1' "$report/scroll-repeat-$attempt.log"
  grep -qx '# fail 0' "$report/scroll-repeat-$attempt.log"
  echo "SCROLL_REPEAT_PASS=$attempt"
done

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

echo "=== ПРОВЕРКА ДОКАЗАТЕЛЬСТВ ПОЛНОГО ПОКРЫТИЯ WORKSPACE ==="
prior=/root/npcore-deploy-backups/dashboard-regression-jd8BFp7Q/workspace-tests.log
if python3 - "$repo" "$wt" "$prior" <<'PY'
from pathlib import Path
import re
import subprocess
import sys

repo, worktree, report = sys.argv[1:]
previous = "208d74bbe5dec31d70d8084f39ee3d4cc706e4bb"
target = subprocess.check_output(
    ["git", "-C", worktree, "rev-parse", "HEAD"], text=True
).strip()
changed = set(subprocess.check_output(
    ["git", "-C", repo, "diff", "--name-only", previous, target],
    text=True,
).splitlines())
assert changed == {
    "scripts/deploy_dashboard_regression_20261114.sh",
    "test_workspace.py",
}, changed

before = subprocess.check_output(
    ["git", "-C", repo, "show", previous + ":test_workspace.py"],
    text=True,
)
after = Path(worktree, "test_workspace.py").read_text(encoding="utf-8")
needle = "        'typing that begins while refresh waits for HTTP is not overwritten',\n"
extra = "        'workspace keyboard shortcuts do not steal focus from an open note editor',\n"
assert before.count(needle) == 1
assert after == before.replace(needle, needle + extra)

data = Path(report).read_text(encoding="utf-8")
complete = re.findall(
    r"(?m)^Workspace: пакет (\d+)/32, тесты (\d+)-(\d+) готов",
    data,
)
assert len(complete) == 31, len(complete)
last = 0
for expected, (number, start, end) in enumerate(complete, 1):
    assert int(number) == expected
    assert int(start) == last + 1
    last = int(end)
assert last == 179, last
assert "Workspace: пакет 32/32, тесты 180-185, запуск" in data
assert "not ok 185 - workspace keyboard shortcuts do not steal focus from an open note editor" in data
assert re.search(r"# pass 5\s*$", data, re.MULTILINE)
assert re.search(r"# fail 1\s*$", data, re.MULTILINE)
assert re.search(r"# skipped 179\s*$", data, re.MULTILINE)
print("WORKSPACE_PRIOR_184_CASES_VERIFIED")
print("WORKSPACE_SOURCES_UNCHANGED")
PY
then
  echo "WORKSPACE_FINAL_FOCUS_ALREADY_VERIFIED"
  echo "WORKSPACE_COMBINED_COVERAGE_PASS"
else
  echo "=== ИСТОРИЧЕСКИЙ ЖУРНАЛ НЕ ПОДТВЕРЖДЕН — ПОЛНАЯ РЕГРЕССИЯ ==="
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
  echo "WORKSPACE_FULL_REGRESSION_PASS"
fi
echo "WORKSPACE_COVERAGE_PASS"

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
echo "WORKSPACE_COVERAGE_PASS"
echo "SERVICE_ACTIVE"
echo "GITHUB_SYNC_PASS"
echo "REPORT=$report"

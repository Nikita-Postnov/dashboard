#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

repo=/root/dashboard
service=dashboard.service
branch=fix/android-reminder-text-focus-20261116
base=f6c6d5742c5d81678e5dc1cd382c0f3035389005
source_commit=05e11b7f8cbfd9b1f067fea5dd051d9d009c4329
marker=/var/lib/npcore/deployments/dashboard.sha
report=$(mktemp -d /root/npcore-android-reminder-XXXXXXXX)
wt="$report/source"
installed=0
previous=""
marker_present=0

cleanup() {
  rc=$?
  trap - EXIT
  cd /root
  if (( rc != 0 && installed == 1 )); then
    echo "=== АВТОМАТИЧЕСКИЙ ОТКАТ ==="
    git -C "$repo" reset --hard "$previous" || true
    if (( marker_present == 1 )); then
      cp "$report/marker.before" "$marker" || true
    else
      rm -f "$marker"
    fi
    systemctl restart "$service" || true
  fi
  git -C "$repo" worktree remove --force "$wt" >/dev/null 2>&1 || true
  echo "REPORT=$report"
  if (( rc == 0 )); then echo "ANDROID_REMINDER_DEPLOY_PASS"; else echo "ANDROID_REMINDER_DEPLOY_FAILED"; fi
  exit "$rc"
}
trap cleanup EXIT

echo "=== ПРЕДВАРИТЕЛЬНАЯ ПРОВЕРКА ==="
test -d "$repo/.git"
test -d "$repo/node_modules"
test -z "$(git -C "$repo" status --porcelain)"
test "$(git -C "$repo" branch --show-current)" = master
previous=$(git -C "$repo" rev-parse HEAD)
test "$previous" = "$base"
systemctl is-active --quiet "$service"
if [[ -f "$marker" ]]; then
  cp "$marker" "$report/marker.before"
  marker_present=1
fi

echo "=== ПОЛУЧЕНИЕ ИСХОДНИКОВ ==="
git -C "$repo" fetch origin "refs/heads/$branch:refs/remotes/origin/$branch"
test "$(git -C "$repo" rev-parse "origin/$branch")" = "$source_commit" || {
  echo "Ветка изменилась. Требуется повторная проверка."; exit 1;
}
git -C "$repo" worktree add --detach "$wt" "$source_commit"
ln -s "$repo/node_modules" "$wt/node_modules"

echo "=== ОБНОВЛЕНИЕ КОНТРОЛЬНОЙ СУММЫ MINIAPP ==="
python3 - "$wt" <<'PY'
import hashlib
import re
import sys
from pathlib import Path

folder = Path(sys.argv[1])
names = (
    'miniapp_workspace.js', 'miniapp_records.js', 'miniapp_devtools.js',
    'miniapp_qa_tools.js', 'miniapp_receipts.js', 'miniapp_shared_images.js',
    'miniapp_calculator.js', 'miniapp_today_shared_widget.js',
)
digest = hashlib.sha256()
for name in names:
    digest.update(name.encode())
    digest.update((folder / name).read_bytes())
hash_ = digest.hexdigest()
file = folder / 'miniapp.html'
original = file.read_text(encoding='utf-8')
match = re.search(r'<!-- WORKSPACE-ASSETS:([a-f0-9]{64}) -->', original)
assert match, 'Отсутствует контрольная сумма HTML'
old = match.group(1)
assert original.count(old) >= 1
updated = original.replace(old, hash_).replace(old[:16], hash_[:16])
assert '<!-- WORKSPACE-ASSETS:' + hash_ + ' -->' in updated
assert '/miniapp/records.js?v=' + hash_[:16] in updated
file.write_text(updated, encoding='utf-8')
print('WORKSPACE_ASSETS_HASH_PASS')
PY
(
  cd "$wt"
  git add miniapp.html
  git -c user.name="NPCore Deploy" -c user.email="deploy@localhost" commit -m "Refresh workspace asset hash for Android reminder fix" > "$report/commit.log"
)

echo "=== ТЕСТЫ ==="
(
  cd "$wt"
  node --check miniapp_workspace.js
  node --test test_android_reminder_draft_focus.cjs test_reminder_input_focus.cjs test_miniapp_input_focus_all_forms.cjs test_reminder_smart_input.cjs
  python3 -m pytest -q test_workspace_api.py::test_module_hash_is_part_of_html_version
) > "$report/tests.log" 2>&1 || {
  tail -100 "$report/tests.log"
  exit 1
}
tail -20 "$report/tests.log"

echo "=== УСТАНОВКА И ПРОВЕРКА ==="
target=$(git -C "$wt" rev-parse HEAD)
git -C "$repo" fetch "$wt" "$target"
test "$(git -C "$repo" rev-parse FETCH_HEAD)" = "$target"
git -C "$repo" merge --ff-only "$target"
installed=1
systemctl restart "$service"
sleep 5
systemctl is-active --quiet "$service"
test "$(curl -fsS --max-time 10 -o /dev/null -w '%{http_code}' http://127.0.0.1:8081/api/health)" = 200
mkdir -p "$(dirname "$marker")"
printf '%s\n' "$target" > "$marker"
echo "INSTALLED_SHA=$target"
echo "ANDROID_REMINDER_HEALTH_PASS"

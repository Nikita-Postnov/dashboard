#!/usr/bin/env bash
# Isolated tests for photo-only, document-only and ordinary reminder regressions.
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077
cd /
exec 9>/run/lock/npcore-pr110-reminder-files.lock
flock -n 9 || { echo "REMINDER_FILES_TEST=ALREADY_RUNNING"; exit 1; }

repo=/root/dashboard
branch=fix/pr110-reminder-attachment-only-20261124
base=e4248e2d13ab58f85ddcb508dc26fac08c573f8d
candidate=$(git -C "$repo" rev-parse "refs/remotes/origin/$branch")
test "$(git -C "$repo" rev-parse HEAD)" = "$base"
test -z "$(git -C "$repo" status --porcelain)"
git -C "$repo" merge-base --is-ancestor "$base" "$candidate"

echo "=== WAIT FOR OTHER ISOLATED TEST ==="
for unit in npcore-pr110-offline-ci-20261124.service npcore-pr110-workspace-fix-20261124.service; do
  iterations=0
  while systemctl is-active --quiet "$unit"; do
    iterations=$((iterations+1))
    if test "$iterations" -ge 360; then
      echo "REMINDER_FILES_TEST=NOT_RUN; other CI still active: $unit"
      exit 2
    fi
    sleep 10
  done
done

available=$(awk '/MemAvailable:/ {print $2}' /proc/meminfo)
test "$available" -ge 650000 || {
  echo "REMINDER_FILES_TEST=NOT_RUN; insufficient RAM"
  exit 2
}

for unit in dashboard united_bot tg_userbot npcore-browsec-stable npcore-browsec-proxy; do
  systemctl is-active --quiet "$unit"
done
! systemctl is-active --quiet adguardvpn.service

work=$(mktemp -d /var/tmp/npcore-reminder-files-ci.XXXXXXXX)
mkdir -p "$work/source" "$work/home" "$work/tmp" "$work/empty-bot" "$work/logs"
echo "TEST_SHA=$candidate"
echo "TEST_DIRECTORY=$work"
git -C "$repo" archive "$candidate" | tar -x -C "$work/source"
if test -d "$repo/node_modules/jsdom" && test -d "$repo/node_modules/fake-indexeddb"; then
  cp -a "$repo/node_modules" "$work/source/node_modules"
else
  echo "REMINDER_FILES_TEST=NOT_RUN; missing isolated dependencies"
  exit 2
fi
chmod 755 "$work" "$work/source"
chown -R nobody:nogroup "$work"
pass=0; fail=0; failed=""
run_case() {
  label="$1"; shift
  echo "=== RUN $label ==="
  rc=0
  (
    cd "$work/source"
    nice -n 10 timeout 950 runuser -u nobody -- env \
      HOME="$work/home" TMPDIR="$work/tmp" NPCORE_BOT_DIR="$work/empty-bot" \
      PYTHONPATH="$work/source" PYTHONDONTWRITEBYTECODE=1 \
      NODE_OPTIONS="--max-old-space-size=256" UV_THREADPOOL_SIZE=2 \
      NP_WORKSPACE_FAST=1 "$@"
  ) > "$work/logs/$label.log" 2>&1 || rc=$?
  if test "$rc" -eq 0; then
    echo "PASS $label"; pass=$((pass+1))
  else
    echo "FAIL $label exit=$rc"
    tail -n 90 "$work/logs/$label.log"
    fail=$((fail+1)); failed="$failed $label"
  fi
}
run_case python_attachment_contract \
  python3 -m pytest -q -p no:cacheprovider \
  test_creation_attachments.py test_convert_attachments.py
run_case js_file_creation \
  node --test --test-concurrency=1 \
  test_reminder_attachment_only_ui.cjs test_creation_attachments.cjs
run_case js_reminder_regression \
  node --test --test-concurrency=1 \
  test_reminder_quick_ui.cjs test_reminder_smart_input.cjs \
  test_reminder_modal_layout.cjs test_reminder_edit.cjs \
  test_reminder_input_focus.cjs test_android_reminder_draft_focus.cjs
run_case js_workspace_regression \
  node --test --test-concurrency=1 \
  test_since_workspace.cjs test_miniapp_input_focus_all_forms.cjs \
  test_miniapp_lazy_performance.cjs
echo "=== REMINDER FILE TEST SUMMARY ==="
echo "REMINDER_FILES_PASSED_GROUPS=$pass"
echo "REMINDER_FILES_FAILED_GROUPS=$fail"
echo "REMINDER_FILES_LOGS=$work/logs"
echo "REMINDER_FILES_FAILURES=$failed"
for unit in dashboard united_bot tg_userbot npcore-browsec-stable npcore-browsec-proxy; do
  systemctl is-active --quiet "$unit"
done
test "$fail" -eq 0 && echo "REMINDER_FILES_TEST=PASSED" || {
  echo "REMINDER_FILES_TEST=FAILED"; exit 1
}

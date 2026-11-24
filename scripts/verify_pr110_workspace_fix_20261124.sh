#!/usr/bin/env bash
# Validate targeted Workspace fixes without touching live NPCore data.
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077
cd /

repo=/root/dashboard
candidate=d8bffea1d7114e4d07fca75bdc401e99e434ddf0
old=e4248e2d13ab58f85ddcb508dc26fac08c573f8d
running_unit=npcore-pr110-offline-ci-20261124.service

exec 9>/run/lock/npcore-pr110-workspace-fix.lock
flock -n 9 || { echo "VALIDATION_ALREADY_RUNNING"; exit 1; }

test "$(git -C "$repo" rev-parse HEAD)" = "$old"
test -z "$(git -C "$repo" status --porcelain)"
git -C "$repo" merge-base --is-ancestor "$old" "$candidate"

echo "=== WAIT FOR PREVIOUS TEST RUN TO FINISH ==="
count=0
while systemctl is-active --quiet "$running_unit"; do
  count=$((count+1))
  if test "$count" -ge 390; then
    echo "WORKSPACE_FIX=NOT_RUN; original tests still active"
    exit 2
  fi
  sleep 10
done

echo "=== PREVIOUS TEST SUMMARY ==="
journalctl -u "$running_unit" --no-pager -o cat |
  grep -E '^(PASS|FAIL|PASSED_GROUPS|FAILED_GROUPS|NPCORE_OFFLINE_CI)' || true

available_kb=$(awk '/MemAvailable:/ {print $2}' /proc/meminfo)
test "$available_kb" -ge 650000 || {
  echo "WORKSPACE_FIX=NOT_RUN; insufficient memory headroom"
  exit 2
}

for svc in dashboard united_bot tg_userbot npcore-browsec-stable npcore-browsec-proxy; do
  systemctl is-active --quiet "$svc"
done
! systemctl is-active --quiet adguardvpn.service

work=$(mktemp -d /var/tmp/npcore-pr110-workspace-fix.XXXXXXXX)
mkdir -p "$work/source" "$work/home" "$work/tmp" "$work/logs"
echo "FIX_TEST_DIRECTORY=$work"

git -C "$repo" archive "$candidate" | tar -x -C "$work/source"
if test -d "$repo/node_modules/jsdom" && test -d "$repo/node_modules/fake-indexeddb"; then
  cp -a "$repo/node_modules" "$work/source/node_modules"
else
  echo "MISSING_NODE_DEPENDENCIES"
  exit 2
fi
chmod 755 "$work" "$work/source"
chown -R nobody:nogroup "$work"
pass=0
fail=0
run_case() {
  label="$1"; shift
  echo "=== VERIFY $label ==="
  result=0
  (
    cd "$work/source"
    nice -n 10 timeout 480 runuser -u nobody -- env \
      HOME="$work/home" TMPDIR="$work/tmp" \
      NODE_OPTIONS="--max-old-space-size=256" NP_WORKSPACE_FAST=1 \
      "$@"
  ) > "$work/logs/$label.log" 2>&1 || result=$?
  if test "$result" -eq 0; then
    echo "PASS $label"
    pass=$((pass+1))
  else
    echo "FAIL $label exit=$result"
    tail -n 70 "$work/logs/$label.log"
    fail=$((fail+1))
  fi
}
run_case failed_workspace_cases \
  node --test --test-concurrency=1 \
  --test-name-pattern='today blocks can be hidden|opening any input form dismisses|dictionary, expense and meter forms' \
  test_workspace.cjs
run_case today_since_regression node --test test_since_workspace.cjs
run_case focus_layer_regression node --test test_miniapp_input_focus_all_forms.cjs
run_case lazy_finance_regression node --test test_miniapp_lazy_performance.cjs

echo "=== WORKSPACE FIX SUMMARY ==="
echo "FIX_PASSED_GROUPS=$pass"
echo "FIX_FAILED_GROUPS=$fail"
echo "FIX_LOG_DIRECTORY=$work/logs"
for svc in dashboard united_bot tg_userbot npcore-browsec-stable npcore-browsec-proxy; do
  systemctl is-active --quiet "$svc"
done
if test "$fail" -gt 0; then
  echo "WORKSPACE_FIX=FAILED"
  exit 1
fi
echo "WORKSPACE_FIX=PASSED"

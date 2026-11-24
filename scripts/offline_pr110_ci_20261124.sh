#!/usr/bin/env bash
# NPCore PR #110: seven Actions jobs plus Browsec/vault checks.
# Test commands run as nobody, using an isolated source archive.
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077
cd /

exec 9>/run/lock/npcore-pr110-offline-ci.lock
flock -n 9 || { echo "Another test run is already active"; exit 1; }

repo=/root/dashboard
sha=e4248e2d13ab58f85ddcb508dc26fac08c573f8d

echo "=== VERIFY PRODUCTION UNCHANGED ==="
# Avoid competing with production processes when memory headroom is low.
available_kb=$(awk '/MemAvailable:/ {print $2}' /proc/meminfo)
if test "${available_kb:-0}" -lt 650000; then
  echo "NOT_RUN: less than ~635 MiB memory available"
  exit 2
fi
test -d "$repo/.git"
test "$(git -C "$repo" rev-parse HEAD)" = "$sha"
test -z "$(git -C "$repo" status --porcelain)"
for svc in dashboard united_bot tg_userbot npcore-browsec-stable npcore-browsec-proxy; do
  systemctl is-active --quiet "$svc"
done
! systemctl is-active --quiet adguardvpn.service

work=$(mktemp -d /var/tmp/npcore-pr110-ci.XXXXXXXX)
mkdir -p "$work/source" "$work/home" "$work/tmp" "$work/logs" "$work/npm-cache" "$work/empty-bot"
echo "ISOLATED_RUN=$work"
echo "BOT_IMPORT_PROBE=ISOLATED_NO_ROOT_ACCESS"

git -C "$repo" archive "$sha" | tar -x -C "$work/source"

if test -d "$repo/node_modules/jsdom" && test -d "$repo/node_modules/fake-indexeddb"; then
  echo "=== COPY ISOLATED NODE DEPENDENCIES ==="
  cp -a "$repo/node_modules" "$work/source/node_modules"
else
  echo "=== INSTALL ISOLATED NODE DEPENDENCIES ==="
  (
    cd "$work/source"
    timeout 180 npm ci --ignore-scripts --no-audit --no-fund \
      --prefer-offline --cache "$work/npm-cache"
  ) > "$work/logs/npm-install.log" 2>&1 || {
    echo "WARNING: npm install failed; affected tests may not run"
    tail -n 20 "$work/logs/npm-install.log"
  }
fi

chmod 755 "$work" "$work/source"
chown -R nobody:nogroup "$work"

pass=0
fail=0
failed_names=""
run_case() {
  local label="$1" command="$2" logfile="$work/logs/$1.log" rc=0
  echo "=== TEST $label ==="
  (
    cd "$work/source"
    nice -n 10 timeout 900 runuser -u nobody -- env \
      HOME="$work/home" TMPDIR="$work/tmp" \
      PYTHONPATH="$work/source" PYTHONDONTWRITEBYTECODE=1 \
      NODE_OPTIONS="--max-old-space-size=256" UV_THREADPOOL_SIZE=2 \
      NPCORE_BOT_DIR="$work/empty-bot" \
      NP_WORKSPACE_FAST=1 \
      bash -c 'set -Eeuo pipefail; eval "$1"' _ "$command"
  ) > "$logfile" 2>&1 || rc=$?
  if test "$rc" -eq 0; then
    echo "PASS $label"
    pass=$((pass+1))
  else
    echo "FAIL $label exit=$rc"
    tail -n 55 "$logfile"
    fail=$((fail+1))
    failed_names="$failed_names $label"
  fi
}

run_case system_center '
python3 -m unittest discover -s tests -p test_system_center.py -v
node --test test_system_center_ui.cjs
'
run_case nicholas_voice '
python3 -m py_compile dashboard.py desk_companion.py
python3 -m unittest -v test_nicholas_ai_clarification.py
python3 - <<"PY"
import test_desk_windows_intelligence as tests
for name in sorted(dir(tests)):
    if name.startswith("test_"):
        getattr(tests, name)()
        print(name + ": OK")
PY
'
run_case reminder_precomplete '
python3 -m py_compile dashboard.py reminder_schedule_audit.py test_reminder_precomplete.py
python3 -m pytest -q test_reminder_precomplete.py test_reminder_done_no_double_skip.py
node --test --test-concurrency=1 test_reminder_precomplete_ui.cjs test_reminder_card_buttons_help.cjs test_reminder_pause_until.cjs
'
run_case resilience_focused '
node --check miniapp_workspace.js
node --check miniapp_resilience.js
python3 -m py_compile dashboard.py
node --test --test-concurrency=1 test_resilience.cjs
node --test test_miniapp_telegram_web_layout.cjs test_miniapp_keyboard_layout.cjs
node --test --test-concurrency=2 test_map_saved_places.cjs test_today_shared_widget_boot.cjs test_shared_widget.cjs test_shared_groups.cjs test_shared_link_actions.cjs
'
run_case resilience_workspace '
NP_WORKSPACE_FAST=1 node --test --test-concurrency=1 test_workspace.cjs
'
run_case quick_voice_ai '
python3 -m py_compile dashboard.py
python3 -m unittest -v test_quick_voice_ai_review.py
python3 -m unittest -v test_quick_voice_diagnostics.py test_openrouter_voice_fallback.py test_npcore_vosk_stt.py
node --test test_quick_voice_failure.cjs test_quick_voice_behavior.cjs
node --test test_quick_voice_ai_ui.cjs
node --test test_miniapp_voice_silence.cjs
'
run_case quick_voice_silence '
node --check miniapp_voice_silence.js
python3 -m py_compile dashboard.py
node --test test_miniapp_voice_silence.cjs
'
run_case browsec_and_vault '
python3 -m pytest -q test_browsec_monitoring.py test_system.py
node --test test_system_center_ui.cjs
node --test test_vault_card_click.cjs test_vault_copy_value.cjs
'

echo "=== FINAL REPORT ==="
echo "PASSED_GROUPS=$pass"
echo "FAILED_GROUPS=$fail"
echo "LOG_DIRECTORY=$work/logs"
if test "$fail" -gt 0; then
  echo "FAILED_NAMES=$failed_names"
  echo "NPCORE_OFFLINE_CI=FAILED"
  exit 1
fi
for svc in dashboard united_bot tg_userbot npcore-browsec-stable npcore-browsec-proxy; do
  systemctl is-active --quiet "$svc"
done
! systemctl is-active --quiet adguardvpn.service
echo "SERVICES=UNCHANGED"
echo "NPCORE_OFFLINE_CI=PASSED"

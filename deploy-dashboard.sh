#!/usr/bin/env bash
# Idempotent, health-checked dashboard deploy. Safe to rerun after a failed test or a completed deploy.
# Usage: bash deploy-dashboard.sh TARGET_COMMIT [LAST_WORKING_COMMIT]
set -euo pipefail

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "Usage: bash deploy-dashboard.sh TARGET_COMMIT [LAST_WORKING_COMMIT]" >&2
  exit 2
fi
target="$1"
fallback="${2:-}"
if ! [[ "$target" =~ ^[0-9a-f]{40}$ ]] || { [ -n "$fallback" ] && ! [[ "$fallback" =~ ^[0-9a-f]{40}$ ]]; }; then
  echo "ERR: full 40-character lowercase commit SHA required" >&2
  exit 2
fi

workdir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
state_file="${NPCORE_DASHBOARD_DEPLOY_STATE:-/var/lib/npcore/deployments/dashboard.sha}"
lock_file="${NPCORE_DASHBOARD_DEPLOY_LOCK:-/run/lock/npcore-dashboard-deploy.lock}"
safe_deploy="${NPCORE_SAFE_DEPLOY_SCRIPT:-/root/vps-infra/scripts/safe-deploy.sh}"
health_url="http://127.0.0.1:8081/api/health"

exec 9>"$lock_file"
if ! flock -n 9; then
  echo "Dashboard deploy is already running; duplicate command skipped."
  exit 0
fi

cd "$workdir"
git diff --quiet
git diff --cached --quiet
current=$(git rev-parse HEAD)
installed=""
if [ -f "$state_file" ]; then
  read -r installed < "$state_file" || true
  if ! [[ "$installed" =~ ^[0-9a-f]{40}$ ]]; then
    echo "ERR: invalid deployment state in $state_file" >&2
    exit 2
  fi
fi

if [ "$installed" = "$target" ] && [ "$current" = "$target" ] \
    && systemctl is-active --quiet dashboard \
    && [ "$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$health_url" || true)" = "200" ]; then
  echo "ALREADY DEPLOYED: $target (dashboard active, health 200). Nothing to do."
  exit 0
fi

# Pull only if the requested revision is not already present after a failed run.
if [ "$current" != "$target" ]; then
  git pull --ff-only origin master
  current=$(git rev-parse HEAD)
fi
if [ "$current" != "$target" ]; then
  echo "ERR: checkout $current does not match requested $target" >&2
  exit 2
fi

rollback="${installed:-$fallback}"
if [ -z "$rollback" ]; then
  echo "ERR: first run needs LAST_WORKING_COMMIT for safe rollback" >&2
  exit 2
fi
git rev-parse --verify "${rollback}^{commit}" >/dev/null
if ! git merge-base --is-ancestor "$rollback" "$target"; then
  if [ -n "$installed" ] && [ -n "$fallback" ] && [ "$fallback" != "$target" ] \
      && git rev-parse --verify "${fallback}^{commit}" >/dev/null 2>&1 \
      && git merge-base --is-ancestor "$fallback" "$target"; then
    echo "WARN: installed marker $installed is from a divergent history."
    echo "WARN: using explicit last-working commit $fallback for rollback."
    rollback="$fallback"
  else
    echo "ERR: last working commit $rollback is not an ancestor of $target" >&2
    echo "ERR: supply a distinct known-good ancestor explicitly for rollback" >&2
    exit 2
  fi
fi

node --test test_shared_images.cjs test_button_layout.cjs test_android_widget.cjs
node --test test_shared_widget.cjs
node --test test_miniapp_overview.cjs
node --test test_miniapp_productivity.cjs
python3 -m pytest -q \
  test_miniapp_delivery_status.py \
  test_miniapp_productivity.py \
  test_shared_images.py \
  test_shared_api.py \
  test_ui_controls.py \
  test_deploy_dashboard.py \
  test_miniapp_serve.py::test_today_shared_widget_asset \
  test_workspace_api.py::test_module_hash_is_part_of_html_version

bash "$safe_deploy" dashboard "$rollback"
systemctl is-active --quiet dashboard

# Update the marker only after tests, restart and health-check all succeed.
mkdir -p -- "$(dirname -- "$state_file")"
tmp_state="${state_file}.tmp.$$"
printf '%s\n' "$target" > "$tmp_state"
mv -f -- "$tmp_state" "$state_file"
echo "DEPLOYED: $target. Re-running this command is safe."

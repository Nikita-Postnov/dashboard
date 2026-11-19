#!/usr/bin/env bash
# NPCore MiniApp: collapse navigation before first paint, never persist open state; verified rollback.
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

repo=/root/dashboard
base=5320a2f2590519f4fec4cc725aa0a39525e926f0
target="$1"
test -n "$target" || { echo "ERROR: pass the feature commit SHA"; exit 1; }
marker=/var/lib/npcore/deployments/dashboard.sha
service=dashboard.service
health=http://127.0.0.1:8081/api/health
branch=fix/miniapp-nav-collapsed-first-paint-20261119

exec 9>/run/lock/npcore-dashboard-deploy.lock
flock -n 9 || { echo "ERROR: deployment lock is busy"; exit 1; }

echo "=== PRE-FLIGHT ==="
git -C "$repo" fetch origin \
  "refs/heads/$branch:refs/remotes/origin/$branch"
target=$(git -C "$repo" rev-parse --verify "$target^{commit}")
test "$(git -C "$repo" rev-parse "refs/remotes/origin/$branch")" = "$target"
test "$(git -C "$repo" rev-parse HEAD)" = "$base"
test "$(tr -d '\r\n' < "$marker")" = "$base"
test "$(git -C "$repo" branch --show-current)" = master
test -z "$(git -C "$repo" status --porcelain)"
git -C "$repo" merge-base --is-ancestor "$base" "$target"
systemctl is-active --quiet "$service"
curl -fsS --max-time 10 "$health" >/dev/null

echo "=== EXCLUSIVE FILE CHANGE REVIEW ==="
actual=$(git -C "$repo" diff --name-only "$base" "$target" | LC_ALL=C sort)
expected=$(printf '%s\n' \
  miniapp.html miniapp_next.js test_miniapp_next.cjs \
  test_miniapp_telegram_web_layout.cjs \
  scripts/deploy_miniapp_nav_first_paint_20261119.sh | LC_ALL=C sort)
test "$actual" = "$expected" || {
  diff -u <(printf '%s\n' "$expected") <(printf '%s\n' "$actual") || true
  echo "ERROR: unexpected changed files"
  exit 1
}

workspace=$(mktemp -d /root/npcore-nav-first-paint-test-XXXXXXXX)
wt="$workspace/worktree"
backup=""
switched=0
cleanup() {
  result=$?
  trap - EXIT
  if ((result != 0 && switched)); then
    echo "=== AUTOMATIC ROLLBACK ==="
    if test "$(git -C "$repo" rev-parse HEAD)" = "$target" &&
       test -z "$(git -C "$repo" status --porcelain)"; then
      git -C "$repo" reset --hard "$base" || true
      if [ -n "$backup" ]; then
        cp -a "$backup/dashboard.sha" "$marker" || true
      fi
      systemctl restart "$service" || true
      echo "Old revision restored; verify service and marker"
    else
      echo "ERROR: working tree changed, automatic reset intentionally blocked"
    fi
  fi
  git -C "$repo" worktree remove --force "$wt" >/dev/null 2>&1 || true
  rmdir "$workspace" >/dev/null 2>&1 || true
  if [ -n "$backup" ]; then echo "Backup: $backup"; fi
  exit "$result"
}
trap cleanup EXIT

git -C "$repo" worktree add --detach "$wt" "$target"
cd "$wt"

echo "=== SYNTAX ==="
python3 -m py_compile dashboard.py miniapp_next.py
node --check miniapp_next.js
node --check test_miniapp_next.cjs

echo "=== PYTHON REGRESSIONS ==="
python3 -m pytest -q \
  test_miniapp_next.py test_miniapp_ai_resilience.py \
  test_miniapp_productivity.py test_miniapp_serve.py

echo "=== JAVASCRIPT REGRESSIONS ==="
NODE_PATH="$repo/node_modules" node --test \
  test_miniapp_next.cjs test_gpt_hardening.cjs \
  test_miniapp_overview.cjs test_miniapp_telegram_web_layout.cjs \
  test_miniapp_controls.cjs

echo "=== BACKUP ==="
mkdir -p /root/npcore-deploy-backups
backup=$(mktemp -d /root/npcore-deploy-backups/miniapp-nav-first-paint-XXXXXXXX)
cp -a "$marker" "$backup/dashboard.sha"
for name in miniapp_next.js miniapp.html; do cp -a "$repo/$name" "$backup/$name"; done
git -C "$repo" diff --binary "$base" "$target" > "$backup/revision.patch"

echo "=== FAST FORWARD DEPLOY ==="
git -C "$repo" merge --ff-only "$target"
switched=1
systemctl restart "$service"

echo "=== PRODUCTION HEALTH ==="
healthy=0
for i in $(seq 1 30); do
  if systemctl is-active --quiet "$service" &&
     curl -fsS --max-time 5 "$health" >/dev/null 2>&1; then
    healthy=1; break
  fi
  sleep 2
done
test "$healthy" -eq 1

curl -fsS --max-time 15 http://127.0.0.1:8081/miniapp/next.js \
  -o "$backup/served-next.js"
grep -Fq 'function matchingTabs(query)' "$backup/served-next.js"
grep -Fq 'tabsMenu.parentNode.insertBefore(toolbar,tabsMenu)' "$backup/served-next.js"
grep -Fq "document.body.classList.add('np-next-compact')" "$backup/served-next.js"
! grep -Fq 'np-next-compact-v1' "$backup/served-next.js"
if grep -Eq 'np-tab-search|NPTabSearch' "$backup/served-next.js"; then
  echo 'ERROR: legacy navigation search reference remains in JS'
  exit 1
fi
! grep -Fq "const mode = make('button','▦')" "$backup/served-next.js"

curl -fsS --max-time 15 http://127.0.0.1:8081/miniapp \
  -o "$backup/served-miniapp.html"
grep -Fq 'src="/miniapp/next.js?v=20261119-nav-prepaint1"' "$backup/served-miniapp.html"
grep -Fq '<body class="np-next-compact">' "$backup/served-miniapp.html"
grep -Fq '<style id="npcore-nav-first-paint">' "$backup/served-miniapp.html"
if grep -Eq 'np-tab-search-input|npcore-tab-search-script|class="np-tab-search"' "$backup/served-miniapp.html"; then
  echo 'ERROR: old tab search remains in HTML'
  exit 1
fi

test "$(git -C "$repo" rev-parse HEAD)" = "$target"
test -z "$(git -C "$repo" status --porcelain)"
printf '%s\n' "$target" > "$marker.tmp"
mv -f "$marker.tmp" "$marker"
test "$(tr -d '\r\n' < "$marker")" = "$target"

echo "===================================="
echo "NPCORE MINIAPP NAV FIRST PAINT DEPLOY PASSED"
echo "Version: $target"
echo "Dashboard: ACTIVE"
echo "MiniApp: tabs collapsed before first paint, unified search: HTTP OK"
echo "===================================="

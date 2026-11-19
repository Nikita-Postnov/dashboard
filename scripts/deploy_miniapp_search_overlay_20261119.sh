#!/usr/bin/env bash
# NPCore MiniApp: productivity clarity UX, six tools and real record selection; verified rollback.
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077

repo=/root/dashboard
base=d685ee6c9ba206035ae908c4294893ef90cfd93a
target="$1"
test -n "$target" || { echo "ERROR: pass the feature commit SHA"; exit 1; }
marker=/var/lib/npcore/deployments/dashboard.sha
service=dashboard.service
health=http://127.0.0.1:8081/api/health
branch=fix/miniapp-search-overlay-20261119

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
  scripts/deploy_miniapp_search_overlay_20261119.sh | LC_ALL=C sort)
test "$actual" = "$expected" || {
  diff -u <(printf '%s\n' "$expected") <(printf '%s\n' "$actual") || true
  echo "ERROR: unexpected changed files"
  exit 1
}

workspace=$(mktemp -d /root/npcore-productivity-ux-test-XXXXXXXX)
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
python3 -m py_compile dashboard.py miniapp_productivity.py test_miniapp_user_role_label.py test_miniapp_today_quick_actions.py test_miniapp_summary_wrap.py
node --check miniapp_productivity.js
node --check miniapp_overview.js
node --check miniapp_next.js
node --check test_miniapp_overview.cjs
node --check test_miniapp_next.cjs
node --check test_miniapp_productivity.cjs
node --check test_miniapp_first_frame.cjs

echo "=== PYTHON REGRESSIONS ==="
python3 -m pytest -q \
  test_miniapp_summary_wrap.py test_miniapp_today_quick_actions.py test_miniapp_user_role_label.py test_tab_help.py test_miniapp_productivity.py \
  test_miniapp_serve.py::test_productivity_panel_assets_and_private_api \
  test_auth_signatures.py

echo "=== JAVASCRIPT REGRESSIONS ==="
test -d "$repo/node_modules/jsdom" || { echo "ERROR: jsdom missing"; exit 1; }
NODE_PATH="$repo/node_modules" node --test \
  test_miniapp_productivity.cjs test_miniapp_boot_priority.cjs \
  test_quick_shared_entry.cjs test_miniapp_next.cjs \
  test_miniapp_first_frame.cjs test_miniapp_overview.cjs

echo "=== BACKUP ==="
mkdir -p /root/npcore-deploy-backups
backup=$(mktemp -d /root/npcore-deploy-backups/miniapp-search-overlay-XXXXXXXX)
cp -a "$marker" "$backup/dashboard.sha"
for name in miniapp.html miniapp_next.js test_miniapp_next.cjs; do
  cp -a "$repo/$name" "$backup/$name"
done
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

curl -fsS --max-time 15 http://127.0.0.1:8081/miniapp/productivity.js \
  -o "$backup/served-productivity.js"
grep -Fq 'Подбор выполнен: предложений нет' "$backup/served-productivity.js"
grep -Fq "goals:['Финансовые цели',renderGoals" "$backup/served-productivity.js"
grep -Fq "rules:['Контроль и уведомления',renderRules" "$backup/served-productivity.js"
grep -Fq 'Для чего нужен:' "$backup/served-productivity.js"
if grep -Fq "input('number', '', 'Номер записи')" "$backup/served-productivity.js"; then
  echo 'ERROR: obsolete manual ID field remains'
  exit 1
fi

curl -fsS --max-time 15 http://127.0.0.1:8081/miniapp \
  -o "$backup/served-miniapp.html"
grep -Fq 'Планирование и цели' "$backup/served-miniapp.html"
grep -Fq "var owner = uid === 507121583" "$backup/served-miniapp.html"
grep -Fq "window.getComputedStyle(t).display === 'none'" "$backup/served-miniapp.html"
grep -Fq "var roleLbl = u.role === 'owner'" "$backup/served-miniapp.html"
grep -Fq "'Пользователь';" "$backup/served-miniapp.html"
grep -Fq 'npcore-first-frame-script' "$backup/served-miniapp.html"
grep -Fq 'np-first-frame-pending' "$backup/served-miniapp.html"
grep -Fq 'id="today-quick-entry"' "$backup/served-miniapp.html"
grep -Fq 'id="qadd-fab"' "$backup/served-miniapp.html"
grep -Fq 'id="fx-peek"' "$backup/served-miniapp.html"
grep -Fq 'id="cd-peek"' "$backup/served-miniapp.html"
grep -Fq '/* Flex-wrap keeps full countdown and exchange-rate previews readable' "$backup/served-miniapp.html"
grep -Fq 'display:flex;flex-wrap:wrap;align-items:center;column-gap:8px;row-gap:4px;' "$backup/served-miniapp.html"
grep -Fq '/miniapp/overview.js?v=20261119-focus-dedup1' "$backup/served-miniapp.html"
grep -Fq '/miniapp/next.js?v=20261119-search-flex1' "$backup/served-miniapp.html"
curl -fsS --max-time 15 http://127.0.0.1:8081/miniapp/next.js \
  -o "$backup/served-next.js"
grep -Fq '#np-next-tabs{flex:0 0 auto;min-height:0' "$backup/served-next.js"
grep -Fq '#np-next-filters{display:flex;flex:0 0 auto;' "$backup/served-next.js"
grep -Fq '#np-next-results{flex:1 1 auto;min-height:0;overflow-y:auto' "$backup/served-next.js"
if grep -Fq 'NPMiniappOverview?.updateToday(d)' "$backup/served-miniapp.html"; then
  echo 'ERROR: stale duplicate-focus render call'
  exit 1
fi
curl -fsS --max-time 15 http://127.0.0.1:8081/miniapp/overview.js \
  -o "$backup/served-overview.js"
grep -Fq 'addQuickCenter(host);' "$backup/served-overview.js"
grep -Fq "document.getElementById('today-quick-entry')" "$backup/served-overview.js"
grep -Fq 'np-overview-delivery' "$backup/served-overview.js"
if grep -Fq 'np-overview-focus' "$backup/served-overview.js" ||
   grep -Fq 'np-overview-priority' "$backup/served-overview.js"; then
  echo 'ERROR: duplicate Today focus remains'
  exit 1
fi
if grep -Fq 'id="today-quick-voice"' "$backup/served-miniapp.html" || grep -Fq 'id="today-quick-text"' "$backup/served-miniapp.html"; then
  echo 'ERROR: duplicate quick-capture buttons remain'
  exit 1
fi
curl -sS --max-time 10 -o /dev/null \
  -w '%{http_code}' http://127.0.0.1:8081/api/productivity/projects | grep -qx '403'

test "$(git -C "$repo" rev-parse HEAD)" = "$target"
test -z "$(git -C "$repo" status --porcelain)"
printf '%s\n' "$target" > "$marker.tmp"
mv -f "$marker.tmp" "$marker"
test "$(tr -d '\r\n' < "$marker")" = "$target"

echo "===================================="
echo "NPCORE MINIAPP SEARCH OVERLAY DEPLOY PASSED"
echo "Version: $target"
echo "Dashboard: ACTIVE"
echo "MiniApp: search tab matches and category filters no longer overlap: HTTP OK"
echo "===================================="

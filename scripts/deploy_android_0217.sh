#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077
export LC_ALL=C
repo=/root/dashboard
previous=55b0e14c583d257f0f7f17d096ff65eedb074b4b
branch=feature/android-native-integration-0217-20261212
target="${1:?Exact candidate SHA required}"
[[ "$target" =~ ^[0-9a-f]{40}$ ]]
release=/root/npcore-android-releases/0.2.17
old=/root/npcore-android-releases/0.2.16/NPCore_0.2.16.apk
registry=/var/lib/npcore/deployments
signing=/root/.config/npcore/android-app-signing
sdk=/opt/android-sdk
bt="$sdk/build-tools/35.0.0"
stamp=$(date +%Y%m%d-%H%M%S)
test "$(id -u)" = 0
cd "$repo"
test "$(git branch --show-current)" = master
test -z "$(git status --porcelain)"
test "$(git rev-parse HEAD)" = "$previous"
test "$(cat "$registry/dashboard.sha")" = "$previous"
test -s "$old"
test ! -e "$release" && test ! -L "$release"
systemctl is-active --quiet dashboard
systemctl is-active --quiet tg_userbot
cmp -s /root/tg_userbot/npcore_telegram_bridge.py "$repo/npcore_telegram_bridge.py"
curl -fsS --max-time 10 http://127.0.0.1:8081/api/health
echo
git fetch origin master
test "$(git rev-parse origin/master)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
git merge-base --is-ancestor "$previous" "$target"
git branch "backup/before-android-0217-$stamp" "$previous"
stage=$(mktemp -d /root/.npcore-0217-stage.XXXXXX)
worktree=0
changed=0
published=0
registered=0
success=0
health() {
  for n in $(seq 1 30); do
    if systemctl is-active --quiet dashboard &&
       curl -fsS --max-time 3 http://127.0.0.1:8081/api/health; then echo; return 0; fi
    sleep 2
  done
  return 1
}
write_sha() {
  local tmp
  tmp=$(mktemp "$registry/.dashboard.sha.XXXXXX")
  printf '%s\n' "$1" > "$tmp"
  mv -f "$tmp" "$registry/dashboard.sha"
}
cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$success" -ne 1 ]; then
    local bad=0
    if [ "$registered" -eq 1 ]; then
      write_sha "$previous" || bad=1
      rm -f "$registry/dashboard-before-$stamp.sha" || bad=1
    fi
    if [ "$changed" -eq 1 ]; then
      git -C "$repo" reset --keep "$previous" || bad=1
      systemctl restart dashboard || bad=1
      health || bad=1
    fi
    if [ "$published" -eq 1 ]; then
      rm -f "$release/NPCore_0.2.17.apk" || bad=1
      rmdir "$release" || bad=1
    fi
    if [ "$bad" -eq 0 ]; then echo "NPCORE_0217_ROLLBACK_OK"; else echo "NPCORE_0217_ROLLBACK_FAILED"; rc=2; fi
  fi
  if [ "$worktree" -eq 1 ]; then git -C "$repo" worktree remove --force "$stage"; else rmdir "$stage"; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
git worktree add --detach "$stage" "$target"
worktree=1
(
  cd "$stage"
  mkdir -p .test-bot
  export NPCORE_BOT_DIR="$stage/.test-bot"
  unset NPCORE_ANDROID_USER_PILOT NPCORE_ANDROID_USERS_ENABLED
  /usr/bin/python3 -m py_compile android_app_api.py android_telegram_api.py
  /usr/bin/python3 -m pytest -q \
    test_android_telegram_startup.py test_android_telegram_access.py \
    test_android_telegram_bridge.py test_android_telegram_performance_privacy.py \
    test_android_telegram_native_privacy.py test_android_telegram_native_integration.py test_telegram_userbot_bridge_patch.py \
    test_android_app_api.py test_android_sessions.py test_android_user_pilot.py
  /root/tg_userbot/venv/bin/python scripts/check_android_media_patch.py npcore_telegram_bridge.py
  /root/tg_userbot/venv/bin/python scripts/check_android_conversation_ui.py npcore_telegram_bridge.py
  /root/tg_userbot/venv/bin/python scripts/check_android_chats_2_0.py .
  if [ -d "$repo/node_modules/jsdom" ]; then
    export NODE_PATH="$repo/node_modules"
  else
    timeout 180 npm ci --ignore-scripts --no-audit --no-fund
  fi
  node --check android_telegram_ui.js
  node --check android_native_quick.js
  node --test test_android_telegram_ui.cjs test_tab_navigation_search.cjs \
    test_android_biometrics.cjs test_android_capture.cjs test_android_native_quick.cjs
)
echo "NPCORE_0217_PREFLIGHT=PASS"
export ANDROID_SDK_ROOT="$sdk"
export NPCORE_APP_ORIGIN=https://45-15-252-19.sslip.io
export NPCORE_APP_KEYSTORE="$signing/npcore-app.p12"
export NPCORE_APP_PASSWORD_FILE="$signing/signing.password"
export NPCORE_APP_VARIANT=owner
bash "$stage/android-app/build-direct-release.sh"
apk="$stage/android-app/out/npcore.apk"
old_cert=$("$bt/apksigner" verify --print-certs "$old" | awk -F ': ' '/Signer #1 certificate SHA-256 digest:/ {print $2}')
new_cert=$("$bt/apksigner" verify --print-certs "$apk" | awk -F ': ' '/Signer #1 certificate SHA-256 digest:/ {print $2}')
test -n "$old_cert"
test "$old_cert" = "$new_cert"
"$bt/aapt" dump permissions "$apk" | grep -F 'android.permission.ACCESS_NETWORK_STATE'
echo "EXISTING_SIGNER_AND_NETWORK_PERMISSION=PASS"
test "$(git rev-parse HEAD)" = "$previous"
test -z "$(git status --porcelain)"
mkdir "$release"
published=1
install -m 644 "$apk" "$release/NPCore_0.2.17.apk"
changed=1
git merge --ff-only "$target"
systemctl restart dashboard
health
test "$(git rev-parse HEAD)" = "$target"
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$(sha256sum "$release/NPCore_0.2.17.apk" | cut -d' ' -f1)"
systemctl is-active --quiet tg_userbot
test -S /var/lib/npcore/telegram-chats/bridge.sock
cmp -s /root/tg_userbot/npcore_telegram_bridge.py "$repo/npcore_telegram_bridge.py"
for p in command notification-status; do
  code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'X-NPCore-Notification-Preview: full' "http://127.0.0.1:8081/api/android/telegram/$p")
  [[ "$code" = 401 || "$code" = 403 ]]
done
for p in widget-summary quick.js; do
  code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:8081/api/android/$p")
  [[ "$code" = 401 || "$code" = 403 ]]
done
echo "NPCORE_0217_UNAUTHENTICATED_GATE=PASS"
registered=1
printf '%s\n' "$previous" > "$registry/dashboard-before-$stamp.sha"
write_sha "$target"
test "$(cat "$registry/dashboard.sha")" = "$target"
echo "HEAD=$target"
sha256sum "$release/NPCore_0.2.17.apk"
success=1
echo "NPCORE_ANDROID_0217_DEPLOY_OK"
if git push origin "$target:refs/heads/master"; then
  echo "GITHUB_MASTER_SYNC=PASS"
else
  echo "GITHUB_MASTER_SYNC=FAIL"
  exit 3
fi
echo "NPCORE_NATIVE_INTEGRATION_0217_DEPLOY=PASS"

#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH NPCORE_ANDROID_USER_PILOT NPCORE_ANDROID_USERS_ENABLED
umask 077
export LC_ALL=C
repo=/root/dashboard
previous=e09a1c49b5e0c9110c4f6d9e7fa7f41605b27f8b
branch=feature/npcore-user-autologin-1.0.3
target="${1:?Exact candidate SHA required}"
[[ "$target" =~ ^[0-9a-f]{40}$ ]]
registry=/var/lib/npcore/deployments
module=/root/tg_userbot/npcore_telegram_bridge.py
release=/root/npcore-android-releases/user/1.0.3
old=/root/npcore-android-releases/user/1.0.2/NPCore_User_1.0.2.apk
owner_apk=/root/npcore-android-releases/1.0.3/NPCore_1.0.3.apk
signing=/root/.config/npcore/android-app-signing
sdk=/opt/android-sdk
bt="$sdk/build-tools/35.0.0"
stamp=$(date +%Y%m%d-%H%M%S)
test "$(id -u)" = 0
exec 9>/run/lock/npcore-recording-1.0.3-deploy.lock
flock -n 9
cd "$repo"
check_base() {
    test "$(git branch --show-current)" = master
    test -z "$(git status --porcelain)"
    test "$(git rev-parse HEAD)" = "$previous"
    test "$(cat "$registry/dashboard.sha")" = "$previous"
    test -f "$module"
    test ! -L "$module"
    cmp -s "$module" "$repo/npcore_telegram_bridge.py"
    test -s "$old"
    test -s "$owner_apk"
    test ! -e "$release"
    test ! -L "$release"
    systemctl is-active --quiet dashboard
    systemctl is-active --quiet tg_userbot
}
health() {
    local n
    for n in $(seq 1 30); do
        if systemctl is-active --quiet dashboard &&
           curl -fsS --max-time 3 http://127.0.0.1:8081/api/health 2>/dev/null |
           /usr/bin/python3 -c 'import json,sys; assert json.load(sys.stdin)["ok"] is True' 2>/dev/null; then
            echo DASHBOARD_HEALTH=PASS
            return 0
        fi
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
check_base
health
owner_hash=$(sha256sum "$owner_apk" | cut -d' ' -f1)
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$owner_hash"
git fetch origin master
test "$(git rev-parse FETCH_HEAD)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
git merge-base --is-ancestor "$previous" "$target"
echo BASE_AND_CANDIDATE=PASS
stage=$(mktemp -d /root/.npcore-user-1.0.3-stage.XXXXXX)
backup="/root/npcore-android-telegram-backups/user-1.0.3-$stamp"
worktree=0
changed=0
published=0
registered=0
success=0
cleanup() {
    local rc=$? bad=0 started
    trap - EXIT INT TERM
    set +e
    if [ "$success" -ne 1 ]; then
        if [ "$changed" -eq 1 ]; then
            systemctl stop dashboard || bad=1
            git -C "$repo" reset --keep "$previous" || bad=1
            if [ "$registered" -eq 1 ]; then
                write_sha "$previous" || bad=1
                rm -f "$registry/dashboard-before-$stamp.sha" || bad=1
            fi
            systemctl is-active --quiet tg_userbot || bad=1
            systemctl start dashboard || bad=1
            health || bad=1
        fi
        if [ "$published" -eq 1 ] && [ "$bad" -eq 0 ]; then
            rm -f "$release/NPCore_User_1.0.3.apk" || bad=1
            rmdir "$release" || bad=1
        fi
        if [ "$bad" -eq 0 ]; then echo NPCORE_USER_1_0_3_ROLLBACK_OK; else echo NPCORE_USER_1_0_3_ROLLBACK_FAILED; rc=2; fi
    fi
    if [ "$worktree" -eq 1 ]; then
        git -C "$repo" worktree remove --force "$stage" || echo STAGE_CLEANUP_FAILED
    else
        rmdir "$stage" || echo STAGE_CLEANUP_FAILED
    fi
    exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
git worktree add --detach "$stage" "$target"
worktree=1
(
    cd "$stage"
    export NPCORE_TEST_PYTHON=/usr/bin/python3
    export NPCORE_BRIDGE_TEST_PYTHON=/root/tg_userbot/venv/bin/python
    if [ -d "$repo/node_modules/jsdom" ] && [ -d "$repo/node_modules/fake-indexeddb" ]; then
        export NODE_PATH="$repo/node_modules"
    fi
    if ! node -e "require.resolve('jsdom');require.resolve('fake-indexeddb')" >/dev/null 2>&1; then
        timeout 240 npm ci --ignore-scripts --no-audit --no-fund
    fi
    isolated=$(mktemp -d "$stage/.private-test.XXXXXX")
    mkdir -m 700 "$isolated/bot" "$isolated/userbot" "$isolated/npcore" "$isolated/config"
    unshare --mount --net --propagation private --fork /bin/bash -s -- "$isolated" <<'ISOLATED'
set -Eeuo pipefail
mount --bind "$1/bot" /root/telegram_bot/Data
mount --bind "$1/userbot" /root/tg_userbot/Data
mount --bind "$1/npcore" /var/lib/npcore
mount --bind "$1/config" /root/.config/npcore
echo ISOLATED_PRODUCTION_DATA_AND_NETWORK=PASS
bash scripts/preflight_npcore_1_0.sh
/usr/bin/python3 -m pytest -q test_android_adaptive_icon.py test_android_user_manifest.py test_android_recording.py
for f in android_assistant_ui.js npcore_assistant.py npcore_automation.py; do test ! -e "$f"; done
echo ASSISTANT_MODULE_ABSENT=PASS
echo ADAPTIVE_ICON_GEOMETRY=PASS
node --check miniapp_next.js
node --test test_android_user_login.cjs
echo USER_AUTOLOGIN_REGRESSION=PASS
ISOLATED
    rm -rf -- "$isolated"
)
export ANDROID_SDK_ROOT="$sdk"
export NPCORE_APP_ORIGIN=https://45-15-252-19.sslip.io
export NPCORE_APP_KEYSTORE="$signing/npcore-app.p12"
export NPCORE_APP_PASSWORD_FILE="$signing/signing.password"
export NPCORE_APP_VARIANT=user
bash "$stage/android-app/build-direct-release.sh"
apk="$stage/android-app/out/npcore.apk"
old_cert=$("$bt/apksigner" verify --print-certs "$old" | awk -F ': ' '/Signer #1 certificate SHA-256 digest:/ {print $2}')
new_cert=$("$bt/apksigner" verify --print-certs "$apk" | awk -F ': ' '/Signer #1 certificate SHA-256 digest:/ {print $2}')
test -n "$old_cert"
test "$old_cert" = "$new_cert"
"$bt/aapt" dump permissions "$apk" > "$stage/android-app/out/user-permissions.txt"
if grep -Fq 'android.permission.FOREGROUND_SERVICE' "$stage/android-app/out/user-permissions.txt"; then
    echo UNEXPECTED_OWNER_PERMISSION >&2; exit 1
fi
"$bt/aapt" dump xmltree "$apk" AndroidManifest.xml > "$stage/android-app/out/user-manifest.txt"
if grep -E 'TelegramNotifyJob|TelegramLiveService|TodayWidget|android.intent.action.SEND|android.app.shortcuts' "$stage/android-app/out/user-manifest.txt"; then
    echo UNEXPECTED_OWNER_COMPONENT >&2; exit 1
fi
grep -Fq "name='ru.npcore.user'" "$stage/android-app/out/badging.txt"
echo USER_APK_SCOPE=PASS
"$bt/aapt" dump permissions "$apk" | grep -F 'android.permission.ACCESS_NETWORK_STATE'
"$bt/aapt" dump resources "$apk" > "$stage/android-app/out/icon-resources.txt"
for resource in mipmap/npcore_adaptive mipmap/npcore_adaptive_round drawable/npcore_adaptive_foreground drawable/npcore_adaptive_background drawable/npcore_adaptive_monochrome; do
    grep -Fq "$resource" "$stage/android-app/out/icon-resources.txt"
done
echo ADAPTIVE_ICON_PACKAGED=PASS
echo EXISTING_SIGNER_AND_PERMISSIONS=PASS
check_base
git fetch origin master
test "$(git rev-parse FETCH_HEAD)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
mkdir -m 700 "$backup"
cmp -s "$module" "$stage/npcore_telegram_bridge.py"
printf '%s\n' "$previous" > "$backup/previous.sha"
sha256sum "$old" > "$backup/previous-apk.sha256"
git branch "backup/before-npcore-user-1.0.3-$stamp" "$previous"
mkdir "$release"
published=1
chmod 755 "$release"
install -m 644 "$apk" "$release/NPCore_User_1.0.3.apk"
changed=1
systemctl stop dashboard
git merge --ff-only "$target"
systemctl start dashboard
systemctl is-active --quiet tg_userbot
echo USERBOT_UNCHANGED=PASS
health
test "$(git rev-parse HEAD)" = "$target"
test -z "$(git status --porcelain)"
cmp -s "$module" "$repo/npcore_telegram_bridge.py"
for p in full/user-link/approve telegram/command telegram/notification-status telegram/notification-watch offline-create; do
    code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{}' "http://127.0.0.1:8081/api/android/$p")
    [[ "$code" = 401 || "$code" = 403 ]]
done
for p in widget-summary quick.js offline-snapshot telegram/ui.js; do
    code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:8081/api/android/$p")
    [[ "$code" = 401 || "$code" = 403 ]]
done
code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{}' "http://127.0.0.1:8081/api/android/full/user-link/redeem")
test "$code" = 422
echo NPCORE_USER_1_0_3_UNAUTHENTICATED_GATE=PASS
for p in ui.js context ask reminder-lookup automation; do
    code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:8081/api/android/assistant/$p")
    [[ "$code" = 401 || "$code" = 403 || "$code" = 404 || "$code" = 405 ]]
done
echo ASSISTANT_REMOVAL=PASS
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/user.apk | sha256sum | cut -d' ' -f1)" = "$(sha256sum "$release/NPCore_User_1.0.3.apk" | cut -d' ' -f1)"
test "$(sha256sum "$owner_apk" | cut -d' ' -f1)" = "$owner_hash"
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$owner_hash"
echo OWNER_APK_UNCHANGED=PASS
/usr/bin/python3 - "$(systemctl show dashboard -p MainPID --value)" <<'PY_GATE'
import sys
from pathlib import Path
pid = int(sys.argv[1])
assert pid > 0
entries = Path(f"/proc/{pid}/environ").read_bytes().split(b"\0")
assert all(x == b"NPCORE_ANDROID_USERS_ENABLED=1" for x in entries if x.startswith(b"NPCORE_ANDROID_USERS_ENABLED=")), "Registered Android access explicitly disabled in service environment"
print("REGISTERED_USER_ROLLOUT=PASS")
PY_GATE
echo APK_HTTP_HASH=PASS
registered=1
printf '%s\n' "$previous" > "$registry/dashboard-before-$stamp.sha"
write_sha "$target"
test "$(cat "$registry/dashboard.sha")" = "$target"
echo "HEAD=$target"
echo "BACKUP=$backup"
sha256sum "$release/NPCore_User_1.0.3.apk"
success=1
echo NPCORE_USER_1_0_3_SERVER_DEPLOY=PASS
if git push origin "$target:refs/heads/master"; then
    echo GITHUB_MASTER_SYNC=PASS
else
    echo GITHUB_MASTER_SYNC=FAIL_SERVER_ALREADY_DEPLOYED
    exit 3
fi
echo NPCORE_USER_1_0_3_DEPLOY=PASS

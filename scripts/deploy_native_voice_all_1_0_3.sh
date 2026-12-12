#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH NPCORE_ANDROID_USER_PILOT NPCORE_ANDROID_USERS_ENABLED
umask 077
export LC_ALL=C
repo=/root/dashboard
previous=687082054c1506be10905f832b17e007b0438ea5
branch=fix/android-native-voice-all-1.0.3
target="$1"
[[ "$target" =~ ^[0-9a-f]{40}$ ]]
registry=/var/lib/npcore/deployments
owner_apk=/root/npcore-android-releases/1.0.3/NPCore_1.0.3.apk
user_apk=/root/npcore-android-releases/user/1.0.2/NPCore_User_1.0.2.apk
stamp=$(date +%Y%m%d-%H%M%S)
test "$(id -u)" = 0
exec 9>/run/lock/npcore-recording-1.0.3-deploy.lock
flock -n 9
cd "$repo"
health(){
    local n
    for n in $(seq 1 30); do
        if systemctl is-active --quiet dashboard && curl -fsS --max-time 3 http://127.0.0.1:8081/api/health 2>/dev/null | /usr/bin/python3 -c 'import json,sys; assert json.load(sys.stdin)["ok"] is True' 2>/dev/null; then
            echo DASHBOARD_HEALTH=PASS
            return 0
        fi
        sleep 2
    done
    return 1
}
check_base(){
    test "$(git branch --show-current)" = master
    test -z "$(git status --porcelain)"
    test "$(git rev-parse HEAD)" = "$previous"
    test "$(cat "$registry/dashboard.sha")" = "$previous"
    test -s "$owner_apk"
    test -s "$user_apk"
    systemctl is-active --quiet dashboard
    systemctl is-active --quiet tg_userbot
    cmp -s /root/tg_userbot/npcore_telegram_bridge.py "$repo/npcore_telegram_bridge.py"
}
write_sha(){
    local tmp
    tmp=$(mktemp "$registry/.dashboard.sha.XXXXXX")
    printf '%s\n' "$1" > "$tmp"
    mv -f "$tmp" "$registry/dashboard.sha"
}
check_base
health
owner_hash=$(sha256sum "$owner_apk" | cut -d' ' -f1)
user_hash=$(sha256sum "$user_apk" | cut -d' ' -f1)
git fetch origin master
test "$(git rev-parse FETCH_HEAD)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
git merge-base --is-ancestor "$previous" "$target"
test "$(git diff --name-only "$previous" "$target" | sort)" = "$(printf '%s\n' android_platform.js miniapp.html scripts/deploy_native_voice_all_1_0_3.sh test_android_capture.cjs | sort)"
stage=$(mktemp -d /root/.npcore-native-voice-stage.XXXXXX)
worktree=0
changed=0
registered=0
success=0
cleanup(){
    local rc=$? bad=0
    trap - EXIT INT TERM
    set +e
    if [ "$success" -ne 1 ] && [ "$changed" -eq 1 ]; then
        systemctl stop dashboard || bad=1
        git -C "$repo" reset --keep "$previous" || bad=1
        if [ "$registered" -eq 1 ]; then
            write_sha "$previous" || bad=1
            rm -f "$registry/dashboard-before-$stamp.sha" || bad=1
        fi
        systemctl start dashboard || bad=1
        health || bad=1
        if [ "$bad" -eq 0 ]; then echo NATIVE_VOICE_ROLLBACK=PASS; else echo NATIVE_VOICE_ROLLBACK=FAIL; rc=2; fi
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
    if [ -d "$repo/node_modules/jsdom" ] && [ -d "$repo/node_modules/fake-indexeddb" ]; then export NODE_PATH="$repo/node_modules"; fi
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
node --check android_platform.js
bash scripts/preflight_npcore_1_0.sh
node --test test_miniapp_voice_silence.cjs
/usr/bin/python3 -m pytest -q test_android_recording.py test_android_adaptive_icon.py test_android_user_manifest.py
echo NATIVE_VOICE_ALL_REGRESSION=PASS
ISOLATED
    rm -rf -- "$isolated"
)
check_base
git fetch origin master
test "$(git rev-parse FETCH_HEAD)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
git branch "backup/before-native-voice-all-$stamp" "$previous"
changed=1
git merge --ff-only "$target"
systemctl restart dashboard
health
test "$(git rev-parse HEAD)" = "$target"
test -z "$(git status --porcelain)"
systemctl is-active --quiet tg_userbot
test "$(sha256sum "$owner_apk" | cut -d' ' -f1)" = "$owner_hash"
test "$(sha256sum "$user_apk" | cut -d' ' -f1)" = "$user_hash"
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$owner_hash"
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/user.apk | sha256sum | cut -d' ' -f1)" = "$user_hash"
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/android/platform.js | sha256sum | cut -d' ' -f1)" = "$(sha256sum "$repo/android_platform.js" | cut -d' ' -f1)"
echo APK_FILES_UNCHANGED=PASS
echo NATIVE_PLATFORM_HTTP_HASH=PASS
registered=1
printf '%s\n' "$previous" > "$registry/dashboard-before-$stamp.sha"
write_sha "$target"
test "$(cat "$registry/dashboard.sha")" = "$target"
echo "HEAD=$target"
success=1
echo NATIVE_VOICE_SERVER_DEPLOY=PASS
if git push origin "$target:refs/heads/master"; then
    echo GITHUB_MASTER_SYNC=PASS
else
    echo GITHUB_MASTER_SYNC=FAIL_SERVER_ALREADY_DEPLOYED
    exit 3
fi
echo NATIVE_VOICE_ALL_DEPLOY=PASS

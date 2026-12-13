#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH NPCORE_ANDROID_USER_PILOT NPCORE_ANDROID_USERS_ENABLED NPCORE_USER_TELEGRAM_ENABLED
umask 077
export LC_ALL=C
repo=/root/dashboard
previous=9848d27fc52f6b62e37980171c797f61f44c6878
target="${1:?Exact candidate SHA required}"
branch=feature/npcore-live-camera-switch
registry=/var/lib/npcore/deployments/dashboard.sha
worker=/opt/npcore-user-telegram/app/npcore_user_telegram_worker.py
worker_service=npcore-user-telegram.service
owner_apk=/root/npcore-android-releases/1.0.4/NPCore_1.0.4.apk
user_apk=/root/npcore-android-releases/user/1.0.5/NPCore_User_1.0.5.apk
owner_release=/root/npcore-android-releases/1.0.5
user_release=/root/npcore-android-releases/user/1.0.6
new_owner="$owner_release/NPCore_1.0.5.apk"
new_user="$user_release/NPCore_User_1.0.6.apk"
signing=/root/.config/npcore/android-app-signing
sdk=/opt/android-sdk
bt="$sdk/build-tools/35.0.0"
owner_bridge=/root/tg_userbot/npcore_telegram_bridge.py
user_bridge=/opt/npcore-user-telegram/app/npcore_telegram_bridge.py
user_commands=/opt/npcore-user-telegram/app/user_telegram_commands.py
config=/etc/npcore/user-telegram.env
stamp=$(date +%Y%m%d-%H%M%S)
trap 'echo "DEPLOY_ERROR_LINE=$LINENO STATUS=$?" >&2' ERR
test "$(id -u)" = 0
[[ "$target" =~ ^[0-9a-f]{40}$ ]]
exec 9>/run/lock/npcore-recording-1.0.3-deploy.lock
flock -n 9
cd "$repo"
health(){
    local i
    for i in $(seq 1 30); do
        if systemctl is-active --quiet dashboard &&
           curl -fsS --max-time 3 http://127.0.0.1:8081/api/health 2>/dev/null |
           /usr/bin/python3 -c 'import json,sys; assert json.load(sys.stdin)["ok"] is True' 2>/dev/null; then
            return 0
        fi
        sleep 2
    done
    return 1
}
write_sha(){
    local tmp
    tmp=$(mktemp "$(dirname "$registry")/.dashboard.sha.XXXXXX")
    printf '%s\n' "$1" > "$tmp"
    mv -f "$tmp" "$registry"
}
base_check(){
    test "$(git -C "$repo" branch --show-current)" = master || { echo BASE_BRANCH_FAIL; return 1; }
    test -z "$(git -C "$repo" status --porcelain)" || { echo BASE_WORKTREE_DIRTY; return 1; }
    test "$(git -C "$repo" rev-parse HEAD)" = "$previous" || { echo BASE_SHA_MISMATCH; return 1; }
    test "$(cat "$registry")" = "$previous" || { echo BASE_REGISTRY_MISMATCH; return 1; }
    test -f "$worker"
    test ! -L "$worker"
    test -s "$owner_apk"
    test -s "$user_apk"
    test ! -e "$owner_release"
    test ! -L "$owner_release"
    test ! -e "$user_release"
    test ! -L "$user_release"
    cmp -s "$worker" "$repo/npcore_user_telegram_worker.py"
    for module in "$owner_bridge" "$user_bridge" "$user_commands"; do
        test -f "$module"
        test ! -L "$module"
        cmp -s "$module" "$repo/$(basename "$module")" || { echo BRIDGE_BASE_MISMATCH; return 1; }
    done
    test -f "$config"
    test ! -L "$config"
    test "$(stat -c '%u:%a' "$config")" = 0:600
    systemctl is-active --quiet "$worker_service"
    systemctl is-active --quiet tg_userbot
    health
}
probe(){
    local i
    for i in $(seq 1 30); do
        if systemctl is-active --quiet "$worker_service" && test -S /var/lib/npcore-user-telegram/bridge.sock; then break; fi
        sleep 1
    done
    systemctl is-active --quiet "$worker_service"
    /usr/bin/python3 - <<'PY'
import json,socket
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(100)
    s.connect("/var/lib/npcore-user-telegram/bridge.sock")
    s.sendall(json.dumps({"uid":0,"device":"a"*64,"payload":{"op":"service_probe"}}).encode()+b"\n")
    with s.makefile("rb") as f:
        assert json.loads(f.readline())=={"ok":True,"data":{"ok":True}}
print("USER_TELEGRAM_QR_CONNECTIVITY=PASS")
PY
}
if [ "$(git rev-parse HEAD)" = "$target" ] && [ "$(cat "$registry")" = "$target" ]; then
    health
    test -s "$new_owner"
    test -s "$new_user"
    test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$(sha256sum "$new_owner" | cut -d' ' -f1)"
    test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/user.apk | sha256sum | cut -d' ' -f1)" = "$(sha256sum "$new_user" | cut -d' ' -f1)"
    echo NPCORE_LIVE_CAMERA_ALREADY_INSTALLED=PASS
    exit 0
fi
base_check
git fetch origin master
test "$(git rev-parse FETCH_HEAD)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
git merge-base --is-ancestor "$previous" "$target"
while IFS= read -r path; do
    case "$path" in android-app/src/ru/npcore/app/NativeChatRecorder.java|android-app/src/ru/npcore/app/CameraPreviewGeometry.java|android-app/build-direct-release.sh|android-app/build-direct-test.sh|android-app/build.gradle|android_app_api.py|test_android_adaptive_icon.py|test_android_telegram_native_privacy.py|test_android_user_manifest.py|test_android_user_pilot.py|test_android_camera_preview.py|scripts/deploy_npcore_live_camera.sh) ;; *) echo "Unexpected changed path: $path"; exit 1;; esac
done < <(git diff --name-only "$previous" "$target")
owner_hash=$(sha256sum "$owner_apk" | cut -d' ' -f1)
user_hash=$(sha256sum "$user_apk" | cut -d' ' -f1)
config_hash=$(sha256sum "$config" | cut -d' ' -f1)
owner_pid=$(systemctl show tg_userbot -p MainPID --value)
worker_pid=$(systemctl show "$worker_service" -p MainPID --value)
stage=$(mktemp -d /root/.npcore-user-qr-stage.XXXXXX)
backup="/root/npcore-android-telegram-backups/live-camera-$stamp"
changed=0
worktree=0
success=0
owner_published=0
user_published=0
cleanup(){
    local rc=$? bad=0
    trap - EXIT INT TERM
    set +e
    if [ "$success" -ne 1 ] && [ "$changed" -eq 1 ]; then
        systemctl stop dashboard || bad=1
        git -C "$repo" reset --keep "$previous" || bad=1
        write_sha "$previous" || bad=1
        systemctl start dashboard || bad=1
        health || bad=1
        test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$owner_hash" || bad=1
        test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/user.apk | sha256sum | cut -d' ' -f1)" = "$user_hash" || bad=1
        systemctl is-active --quiet "$worker_service" || bad=1
        if [ "$bad" -eq 0 ]; then echo NPCORE_LIVE_CAMERA_ROLLBACK=PASS; else echo NPCORE_LIVE_CAMERA_ROLLBACK=FAIL; rc=2; fi
    fi
    if [ "$success" -ne 1 ] && [ "$bad" -eq 0 ]; then
        if [ "$owner_published" -eq 1 ]; then rm -f -- "$new_owner" && rmdir -- "$owner_release" || rc=2; fi
        if [ "$user_published" -eq 1 ]; then rm -f -- "$new_user" && rmdir -- "$user_release" || rc=2; fi
    fi
    if [ "$worktree" -eq 1 ]; then git -C "$repo" worktree remove --force "$stage" || echo STAGE_CLEANUP_FAILED; else rmdir "$stage"; fi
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
    if ! node -e "require.resolve('jsdom');require.resolve('fake-indexeddb')" >/dev/null 2>&1; then timeout 240 npm ci --ignore-scripts --no-audit --no-fund; fi
    isolated=$(mktemp -d "$stage/.private-test.XXXXXX")
    mkdir -m 700 "$isolated/bot" "$isolated/userbot" "$isolated/npcore" "$isolated/config" "$isolated/user-telegram"
    unshare --mount --net --propagation private --fork /bin/bash -s -- "$isolated" <<'ISOLATED'
set -Eeuo pipefail
mount --bind "$1/bot" /root/telegram_bot/Data
mount --bind "$1/userbot" /root/tg_userbot/Data
mount --bind "$1/npcore" /var/lib/npcore
mount --bind "$1/config" /root/.config/npcore
mount --bind "$1/user-telegram" /var/lib/npcore-user-telegram
echo ISOLATED_PRODUCTION_DATA_AND_NETWORK=PASS
bash scripts/preflight_npcore_1_0.sh
/usr/bin/python3 -m pytest -q test_android_adaptive_icon.py test_android_user_manifest.py test_android_recording.py test_android_camera_preview.py
node --test test_android_user_login.cjs
node --check miniapp_records.js
node --test --test-concurrency=1 test_miniapp_record_quick.cjs test_global_incremental_refresh.cjs test_local_account_isolation.cjs test_record_edit_ui.cjs test_record_gallery.cjs test_stage4_today.cjs
/usr/bin/python3 -m pytest -q test_calendar_picker_layout.py test_task_order.py test_signed_account_isolation.py test_isolation_audit.py test_stage2_search.py test_stage3_bulk.py
ISOLATED
    rm -rf -- "$isolated"
)
echo NPCORE_LIVE_CAMERA_REGRESSION=PASS
export ANDROID_SDK_ROOT="$sdk"
export NPCORE_APP_ORIGIN=https://45-15-252-19.sslip.io
export NPCORE_APP_KEYSTORE="$signing/npcore-app.p12"
export NPCORE_APP_PASSWORD_FILE="$signing/signing.password"
mkdir -m 700 "$stage/releases"
build_check(){
    local variant="$1" old="$2" pkg="$3" code="$4" version="$5" artifact="$6"
    local old_cert new_cert
    export NPCORE_APP_VARIANT="$variant"
    bash "$stage/android-app/build-direct-release.sh"
    install -m 600 "$stage/android-app/out/npcore.apk" "$artifact"
    old_cert=$("$bt/apksigner" verify --print-certs "$old" | awk -F ': ' '/Signer #1 certificate SHA-256 digest:/ {print $2}')
    new_cert=$("$bt/apksigner" verify --print-certs "$artifact" | awk -F ': ' '/Signer #1 certificate SHA-256 digest:/ {print $2}')
    test -n "$old_cert"
    test -n "$new_cert"
    test "$old_cert" = "$new_cert"
    "$bt/aapt" dump badging "$artifact" > "$stage/releases/$variant.badging"
    grep -Fq "package: name='$pkg' versionCode='$code' versionName='$version'" "$stage/releases/$variant.badging"
    "$bt/aapt" dump permissions "$old" | sed '/^package:/d' | sort > "$stage/releases/$variant.old-permissions"
    "$bt/aapt" dump permissions "$artifact" | sed '/^package:/d' | sort > "$stage/releases/$variant.new-permissions"
    cmp -s "$stage/releases/$variant.old-permissions" "$stage/releases/$variant.new-permissions"
    "$bt/aapt" dump xmltree "$artifact" AndroidManifest.xml > "$stage/releases/$variant.manifest"
    if [ "$variant" = user ]; then
        if grep -E "TelegramLiveService|TodayWidget|android.intent.action.SEND|android.app.shortcuts" "$stage/releases/$variant.manifest"; then
            echo UNEXPECTED_OWNER_COMPONENT; exit 1
        fi
        grep -Fq 'ru.npcore.app.TelegramNotifyJob' "$stage/releases/$variant.manifest"
        echo USER_APK_SCOPE=PASS
    fi
    mv -- "$stage/android-app/out" "$stage/releases/$variant-build"
    echo "$variant SIGNER_AND_PERMISSIONS=PASS"
}
owner_artifact="$stage/releases/NPCore_1.0.5.apk"
user_artifact="$stage/releases/NPCore_User_1.0.6.apk"
build_check owner "$owner_apk" ru.npcore.app 25 1.0.5 "$owner_artifact"
build_check user "$user_apk" ru.npcore.user 9 1.0.6 "$user_artifact"
echo BOTH_APKS_BUILT=PASS
base_check
git fetch origin master
test "$(git rev-parse FETCH_HEAD)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
mkdir -m 700 "$backup"
cp -a -- "$repo/android_app_api.py" "$repo/android-app/src/ru/npcore/app/NativeChatRecorder.java" "$repo/android-app/src/ru/npcore/app/CameraPreviewGeometry.java" "$backup/"
sha256sum "$owner_apk" "$user_apk" > "$backup/previous-apks.sha256"
printf '%s\n' "$previous" > "$backup/previous.sha"
git branch "backup/before-live-camera-$stamp" "$previous"
mkdir -m 755 "$owner_release"
owner_published=1
install -m 644 "$owner_artifact" "$new_owner"
mkdir -m 755 "$user_release"
user_published=1
install -m 644 "$user_artifact" "$new_user"
changed=1
git diff --quiet "$previous" "$target" -- npcore_user_telegram_worker.py npcore_telegram_bridge.py user_telegram_commands.py user_telegram_gateway.py
systemctl stop dashboard
git merge --ff-only "$target"
systemctl start dashboard
health
test "$(systemctl show tg_userbot -p MainPID --value)" = "$owner_pid"
systemctl is-active --quiet tg_userbot
systemctl is-active --quiet "$worker_service"
test "$(systemctl show "$worker_service" -p MainPID --value)" = "$worker_pid"
test -S /var/lib/npcore-user-telegram/bridge.sock
echo USER_TELEGRAM_WORKER_UNCHANGED=PASS
cmp -s "$worker" "$repo/npcore_user_telegram_worker.py"
test "$(sha256sum "$config" | cut -d' ' -f1)" = "$config_hash"
test "$(sha256sum "$owner_apk" | cut -d' ' -f1)" = "$owner_hash"
test "$(sha256sum "$user_apk" | cut -d' ' -f1)" = "$user_hash"
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/user.apk | sha256sum | cut -d' ' -f1)" = "$(sha256sum "$new_user" | cut -d' ' -f1)"
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$(sha256sum "$new_owner" | cut -d' ' -f1)"
for p in user-telegram/command telegram/command; do
    code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{}' "http://127.0.0.1:8081/api/android/$p")
    [[ "$code" = 401 || "$code" = 403 ]]
done
for module in "$owner_bridge" "$user_bridge" "$user_commands"; do
    cmp -s "$module" "$repo/$(basename "$module")"
done
echo BOTH_TELEGRAM_BRIDGES_UNCHANGED=PASS
echo OWNER_USERBOT_UNCHANGED=PASS
echo PREVIOUS_APKS_UNCHANGED=PASS
echo BOTH_NEW_APK_HTTP_HASHES=PASS
sha256sum "$new_owner" "$new_user"
echo USER_TELEGRAM_CONFIG_UNCHANGED=PASS
write_sha "$target"
test "$(git rev-parse HEAD)" = "$target"
test -z "$(git status --porcelain)"
echo "HEAD=$target"
echo "BACKUP=$backup"
success=1
echo NPCORE_LIVE_CAMERA_SERVER_DEPLOY=PASS
if git push origin "$target:refs/heads/master"; then echo GITHUB_MASTER_SYNC=PASS; else echo GITHUB_MASTER_SYNC=FAIL_SERVER_ALREADY_DEPLOYED; exit 3; fi
echo NPCORE_LIVE_CAMERA_DEPLOY=PASS

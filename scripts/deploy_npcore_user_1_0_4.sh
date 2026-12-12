#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH NPCORE_ANDROID_USER_PILOT NPCORE_ANDROID_USERS_ENABLED NPCORE_USER_TELEGRAM_ENABLED
umask 077
export LC_ALL=C
repo=/root/dashboard
worker_root=/opt/npcore-user-telegram
worker_unit=/etc/systemd/system/npcore-user-telegram.service
worker_config=/etc/npcore/user-telegram.env
dropin=/etc/systemd/system/dashboard.service.d/90-user-telegram.conf
previous=4f493ff156636d55ab7aca3a06e3e82c8f3b8e5b
branch=feature/npcore-user-chats-1.0.4
target="${1:?Exact candidate SHA required}"
[[ "$target" =~ ^[0-9a-f]{40}$ ]]
registry=/var/lib/npcore/deployments
module=/root/tg_userbot/npcore_telegram_bridge.py
release=/root/npcore-android-releases/user/1.0.4
old=/root/npcore-android-releases/user/1.0.3/NPCore_User_1.0.3.apk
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
test ! -e "$worker_root" && test ! -L "$worker_root"
test ! -e "$worker_unit" && test ! -L "$worker_unit"
test ! -e "$dropin" && test ! -L "$dropin"
if [ -e "$worker_config" ] || [ -L "$worker_config" ]; then
    test -f "$worker_config" && test ! -L "$worker_config"
    test "$(stat -c '%u:%a' "$worker_config")" = 0:600
fi
health
owner_hash=$(sha256sum "$owner_apk" | cut -d' ' -f1)
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$owner_hash"
git fetch origin master
test "$(git rev-parse FETCH_HEAD)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
git merge-base --is-ancestor "$previous" "$target"
echo BASE_AND_CANDIDATE=PASS
stage=$(mktemp -d /root/.npcore-user-1.0.4-stage.XXXXXX)
backup="/root/npcore-android-telegram-backups/user-1.0.4-$stamp"
worktree=0
changed=0
published=0
registered=0
success=0
worker_created=0
unit_created=0
dropin_created=0
cleanup() {
    local rc=$? bad=0 started
    trap - EXIT INT TERM
    set +e
    if [ "$success" -ne 1 ]; then
        if [ "$dropin_created" -eq 1 ]; then
            rm -f "$dropin" || bad=1
            systemctl daemon-reload || bad=1
        fi
        if [ "$unit_created" -eq 1 ]; then
            systemctl disable --now npcore-user-telegram.service || bad=1
            rm -f "$worker_unit" || bad=1
            systemctl daemon-reload || bad=1
        fi
        if [ "$worker_created" -eq 1 ] && [ "$bad" -eq 0 ]; then
            rm -rf -- "$worker_root"
        fi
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
            rm -f "$release/NPCore_User_1.0.4.apk" || bad=1
            rmdir "$release" || bad=1
        fi
        if [ "$bad" -eq 0 ]; then echo NPCORE_USER_1_0_4_ROLLBACK_OK; else echo NPCORE_USER_1_0_4_ROLLBACK_FAILED; rc=2; fi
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
/usr/bin/python3 -B "$stage/scripts/autoconfigure_npcore_user_telegram.py"
test -f "$worker_config" && test ! -L "$worker_config"
test "$(stat -c '%u:%a' "$worker_config")" = 0:600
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
if grep -E 'TelegramLiveService|TodayWidget|android.intent.action.SEND|android.app.shortcuts' "$stage/android-app/out/user-manifest.txt"; then
    echo UNEXPECTED_OWNER_COMPONENT >&2; exit 1
fi
grep -Fq 'ru.npcore.app.TelegramNotifyJob' "$stage/android-app/out/user-manifest.txt"
grep -Fq "name='ru.npcore.user'" "$stage/android-app/out/badging.txt"
echo USER_APK_SCOPE=PASS
"$bt/aapt" dump permissions "$apk" | grep -F 'android.permission.ACCESS_NETWORK_STATE'
"$bt/aapt" dump resources "$apk" > "$stage/android-app/out/icon-resources.txt"
for resource in mipmap/npcore_adaptive mipmap/npcore_adaptive_round drawable/npcore_adaptive_foreground drawable/npcore_adaptive_background drawable/npcore_adaptive_monochrome; do
    grep -Fq "$resource" "$stage/android-app/out/icon-resources.txt"
done
echo ADAPTIVE_ICON_PACKAGED=PASS
echo EXISTING_SIGNER_AND_PERMISSIONS=PASS
if ! getent passwd npcore-user-telegram >/dev/null; then
    useradd --system --user-group --no-create-home --shell /usr/sbin/nologin npcore-user-telegram
fi
test "$(id -u npcore-user-telegram)" -ne 0
install -d -m 755 "$worker_root"
worker_created=1
install -d -m 755 "$worker_root/app"
for f in npcore_user_telegram_worker.py user_telegram_commands.py npcore_telegram_bridge.py android_telegram_access.py android_app_api.py android_sessions.py user_telegram_gateway.py; do
    install -m 644 "$stage/$f" "$worker_root/app/$f"
done
/usr/bin/python3 -m venv "$worker_root/venv"
timeout 300 "$worker_root/venv/bin/python" -m pip --disable-pip-version-check --no-input install -r "$stage/requirements-user-telegram.txt"
chmod 755 "$worker_root" "$worker_root/app"
# umask 077 above keeps generated files private; only the service's own code/venv is shared for execution.
chown -R root:npcore-user-telegram "$worker_root"
chmod -R g+rX "$worker_root"
install -m 644 "$stage/deploy/npcore-user-telegram.service" "$worker_unit"
unit_created=1
systemctl daemon-reload
systemctl enable --now npcore-user-telegram.service
for i in $(seq 1 30); do
    if systemctl is-active --quiet npcore-user-telegram.service && test -S /var/lib/npcore-user-telegram/bridge.sock; then break; fi
    sleep 1
done
systemctl is-active --quiet npcore-user-telegram.service
/usr/bin/python3 - <<'PY_PROBE'
import json,socket
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(100)
    s.connect("/var/lib/npcore-user-telegram/bridge.sock")
    s.sendall(json.dumps({"uid":0,"device":"a"*64,"payload":{"op":"service_probe"}}).encode()+b"\n")
    with s.makefile("rb") as f:
        assert json.loads(f.readline())=={"ok":True,"data":{"ok":True}}
print("USER_TELEGRAM_QR_CONNECTIVITY=PASS")
PY_PROBE
check_base
git fetch origin master
test "$(git rev-parse FETCH_HEAD)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
mkdir -m 700 "$backup"
cmp -s "$module" "$stage/npcore_telegram_bridge.py"
printf '%s\n' "$previous" > "$backup/previous.sha"
sha256sum "$old" > "$backup/previous-apk.sha256"
git branch "backup/before-npcore-user-1.0.4-$stamp" "$previous"
mkdir "$release"
published=1
chmod 755 "$release"
install -m 644 "$apk" "$release/NPCore_User_1.0.4.apk"
changed=1
systemctl stop dashboard
install -d -m 755 /etc/systemd/system/dashboard.service.d
printf '[Service]\nEnvironment=NPCORE_USER_TELEGRAM_ENABLED=1\n' > "$dropin"
chmod 644 "$dropin"
dropin_created=1
systemctl daemon-reload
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
code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8081/api/android/user-telegram/notification-status)
test "$code" = 401
code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' http://127.0.0.1:8081/api/android/user-telegram/ui.js)
test "$code" = 403
echo NPCORE_USER_1_0_4_UNAUTHENTICATED_GATE=PASS
for p in ui.js context ask reminder-lookup automation; do
    code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:8081/api/android/assistant/$p")
    [[ "$code" = 401 || "$code" = 403 || "$code" = 404 || "$code" = 405 ]]
done
echo ASSISTANT_REMOVAL=PASS
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/user.apk | sha256sum | cut -d' ' -f1)" = "$(sha256sum "$release/NPCore_User_1.0.4.apk" | cut -d' ' -f1)"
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
assert b"NPCORE_USER_TELEGRAM_ENABLED=1" in entries
print("REGISTERED_USER_ROLLOUT=PASS")
PY_GATE
echo APK_HTTP_HASH=PASS
registered=1
printf '%s\n' "$previous" > "$registry/dashboard-before-$stamp.sha"
write_sha "$target"
test "$(cat "$registry/dashboard.sha")" = "$target"
echo "HEAD=$target"
echo "BACKUP=$backup"
sha256sum "$release/NPCore_User_1.0.4.apk"
success=1
echo NPCORE_USER_1_0_4_SERVER_DEPLOY=PASS
if git push origin "$target:refs/heads/master"; then
    echo GITHUB_MASTER_SYNC=PASS
else
    echo GITHUB_MASTER_SYNC=FAIL_SERVER_ALREADY_DEPLOYED
    exit 3
fi
echo NPCORE_USER_1_0_4_DEPLOY=PASS

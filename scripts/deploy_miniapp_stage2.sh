#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH NPCORE_ANDROID_USER_PILOT NPCORE_ANDROID_USERS_ENABLED NPCORE_USER_TELEGRAM_ENABLED
umask 077
export LC_ALL=C
repo=/root/dashboard
previous=905ab58b8eeb0d536e025c1b9c909654c04b6297
target="${1:?Exact candidate SHA required}"
branch=feature/miniapp-record-workspace-stage2
registry=/var/lib/npcore/deployments/dashboard.sha
worker=/opt/npcore-user-telegram/app/npcore_user_telegram_worker.py
worker_service=npcore-user-telegram.service
owner_apk=/root/npcore-android-releases/1.0.3/NPCore_1.0.3.apk
user_apk=/root/npcore-android-releases/user/1.0.4/NPCore_User_1.0.4.apk
config=/etc/npcore/user-telegram.env
stamp=$(date +%Y%m%d-%H%M%S)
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
    test "$(git -C "$repo" branch --show-current)" = master
    test -z "$(git -C "$repo" status --porcelain)"
    test "$(git -C "$repo" rev-parse HEAD)" = "$previous"
    test "$(cat "$registry")" = "$previous"
    test -f "$worker" && test ! -L "$worker"
    cmp -s "$worker" "$repo/npcore_user_telegram_worker.py"
    test -f "$config" && test ! -L "$config"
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
base_check
git fetch origin master
test "$(git rev-parse FETCH_HEAD)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
git merge-base --is-ancestor "$previous" "$target"
while IFS= read -r path; do
    case "$path" in miniapp.html|miniapp_records.js|record_features.py|test_miniapp_record_quick.cjs|test_stage2_search.py|scripts/deploy_miniapp_stage2.sh) ;; *) echo "Unexpected changed path: $path"; exit 1;; esac
done < <(git diff --name-only "$previous" "$target")
owner_hash=$(sha256sum "$owner_apk" | cut -d' ' -f1)
user_hash=$(sha256sum "$user_apk" | cut -d' ' -f1)
config_hash=$(sha256sum "$config" | cut -d' ' -f1)
owner_pid=$(systemctl show tg_userbot -p MainPID --value)
worker_pid=$(systemctl show "$worker_service" -p MainPID --value)
stage=$(mktemp -d /root/.npcore-user-qr-stage.XXXXXX)
backup="/root/npcore-android-telegram-backups/miniapp-stage2-$stamp"
changed=0
worktree=0
success=0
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
        systemctl is-active --quiet "$worker_service" || bad=1
        if [ "$bad" -eq 0 ]; then echo MINIAPP_STAGE2_ROLLBACK=PASS; else echo MINIAPP_STAGE2_ROLLBACK=FAIL; rc=2; fi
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
/usr/bin/python3 -m pytest -q test_android_adaptive_icon.py test_android_user_manifest.py test_android_recording.py
node --test test_android_user_login.cjs
node --check miniapp_records.js
node --test --test-concurrency=1 test_miniapp_record_quick.cjs test_global_incremental_refresh.cjs test_local_account_isolation.cjs test_record_edit_ui.cjs test_record_gallery.cjs
/usr/bin/python3 -m pytest -q test_calendar_picker_layout.py test_task_order.py test_signed_account_isolation.py test_isolation_audit.py test_stage2_search.py
ISOLATED
    rm -rf -- "$isolated"
)
echo MINIAPP_STAGE2_REGRESSION=PASS
base_check
git fetch origin master
test "$(git rev-parse FETCH_HEAD)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
mkdir -m 700 "$backup"
cp -a -- "$repo/miniapp.html" "$repo/miniapp_records.js" "$repo/record_features.py" "$backup/"
printf '%s\n' "$previous" > "$backup/previous.sha"
git branch "backup/before-miniapp-stage2-$stamp" "$previous"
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
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/user.apk | sha256sum | cut -d' ' -f1)" = "$user_hash"
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$owner_hash"
for p in user-telegram/command telegram/command; do
    code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{}' "http://127.0.0.1:8081/api/android/$p")
    [[ "$code" = 401 || "$code" = 403 ]]
done
echo OWNER_USERBOT_UNCHANGED=PASS
echo BOTH_APKS_UNCHANGED=PASS
echo USER_TELEGRAM_CONFIG_UNCHANGED=PASS
write_sha "$target"
test "$(git rev-parse HEAD)" = "$target"
test -z "$(git status --porcelain)"
echo "HEAD=$target"
echo "BACKUP=$backup"
success=1
echo MINIAPP_STAGE2_SERVER_DEPLOY=PASS
if git push origin "$target:refs/heads/master"; then echo GITHUB_MASTER_SYNC=PASS; else echo GITHUB_MASTER_SYNC=FAIL_SERVER_ALREADY_DEPLOYED; exit 3; fi
echo MINIAPP_STAGE2_DEPLOY=PASS

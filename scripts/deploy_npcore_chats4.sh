#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH NPCORE_ANDROID_USER_PILOT NPCORE_ANDROID_USERS_ENABLED NPCORE_USER_TELEGRAM_ENABLED
umask 077
export LC_ALL=C
repo=/root/dashboard
previous=bdd5d1332899872890bb6129f0fd6586f944ec54
target="${1:?Exact candidate SHA required}"
branch=feature/npcore-chats-4
registry=/var/lib/npcore/deployments/dashboard.sha
worker=/opt/npcore-user-telegram/app/npcore_user_telegram_worker.py
worker_service=npcore-user-telegram.service
owner_apk=/root/npcore-android-releases/1.0.5/NPCore_1.0.5.apk
user_apk=/root/npcore-android-releases/user/1.0.6/NPCore_User_1.0.6.apk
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
    cmp -s "$owner_bridge" "$repo/npcore_telegram_bridge.py"
    cmp -s "$user_bridge" "$repo/npcore_telegram_bridge.py"
    systemctl is-active --quiet tg_userbot
    systemctl is-active --quiet "$worker_service"
    echo NPCORE_CHATS4_ALREADY_INSTALLED=PASS
    exit 0
fi
base_check
git fetch origin master
test "$(git rev-parse FETCH_HEAD)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
git merge-base --is-ancestor "$previous" "$target"
while IFS= read -r path; do
    case "$path" in android_telegram_ui.js|npcore_telegram_bridge.py|test_android_telegram_ui.cjs|scripts/check_android_chats_2_0.py|scripts/deploy_npcore_chats4.sh) ;; *) echo "Unexpected changed path: $path"; exit 1;; esac
done < <(git diff --name-only "$previous" "$target")
owner_hash=$(sha256sum "$owner_apk" | cut -d' ' -f1)
user_hash=$(sha256sum "$user_apk" | cut -d' ' -f1)
config_hash=$(sha256sum "$config" | cut -d' ' -f1)
stage=$(mktemp -d /root/.npcore-user-qr-stage.XXXXXX)
backup="/root/npcore-android-telegram-backups/chats4-$stamp"
changed=0
worktree=0
success=0
replace_code(){
    local source="$1" destination="$2" tmp
    tmp=$(mktemp "$(dirname "$destination")/.npcore-trim.XXXXXX")
    if ! cp -- "$source" "$tmp" || ! chmod --reference="$destination" "$tmp" || ! chown --reference="$destination" "$tmp" || ! mv -f -- "$tmp" "$destination"; then
        rm -f -- "$tmp"
        return 1
    fi
}
owner_probe(){
    local n
    for n in $(seq 1 45); do
        if systemctl is-active --quiet tg_userbot &&
           test -S /var/lib/npcore/telegram-chats/bridge.sock &&
           /usr/bin/python3 - 2>/dev/null <<'PY_OWNER'
import ast,json,socket
from pathlib import Path
src=ast.parse(Path("/root/dashboard/dashboard.py").read_text(encoding="utf-8"))
ids=[ast.literal_eval(n.value) for n in src.body if isinstance(n,ast.Assign)
     and any(isinstance(t,ast.Name) and t.id=="_ADMIN_USER_ID" for t in n.targets)]
assert len(ids)==1 and type(ids[0]) is int
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(5)
    s.connect("/var/lib/npcore/telegram-chats/bridge.sock")
    s.sendall((json.dumps({"owner":ids[0],"op":"identity"})+"\n").encode())
    data=json.loads(s.makefile("rb").readline(4096))
assert data=={"ok":True,"data":{"owner":ids[0]}}
PY_OWNER
        then echo OWNER_BRIDGE_IDENTITY=PASS; return 0; fi
        sleep 2
    done
    return 1
}
cleanup(){
    local rc=$? bad=0
    trap - EXIT INT TERM
    set +e
    if [ "$success" -ne 1 ] && [ "$changed" -eq 1 ]; then
        systemctl stop dashboard tg_userbot "$worker_service" || bad=1
        replace_code "$backup/owner_bridge.py" "$owner_bridge" || bad=1
        replace_code "$backup/user_bridge.py" "$user_bridge" || bad=1
        git -C "$repo" reset --keep "$previous" || bad=1
        write_sha "$previous" || bad=1
        systemctl start tg_userbot "$worker_service" || bad=1
        owner_probe || bad=1
        probe || bad=1
        systemctl start dashboard || bad=1
        health || bad=1
        test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$owner_hash" || bad=1
        test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/user.apk | sha256sum | cut -d' ' -f1)" = "$user_hash" || bad=1
        if [ "$bad" -eq 0 ]; then echo NPCORE_CHATS4_ROLLBACK=PASS; else echo NPCORE_CHATS4_ROLLBACK=FAIL; rc=2; fi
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
echo NPCORE_CHATS4_REGRESSION=PASS
base_check
git fetch origin master
test "$(git rev-parse FETCH_HEAD)" = "$previous"
git fetch origin "$branch"
test "$(git rev-parse FETCH_HEAD)" = "$target"
mkdir -m 700 "$backup"
cp -a -- "$repo/android_telegram_ui.js" "$backup/"
cp -a -- "$owner_bridge" "$backup/owner_bridge.py"
cp -a -- "$user_bridge" "$backup/user_bridge.py"
printf '%s\n' "$previous" > "$backup/previous.sha"
git branch "backup/before-chats4-$stamp" "$previous"
changed=1
git diff --quiet "$previous" "$target" -- npcore_user_telegram_worker.py user_telegram_commands.py user_telegram_gateway.py
systemctl stop dashboard tg_userbot "$worker_service"
replace_code "$stage/npcore_telegram_bridge.py" "$owner_bridge"
replace_code "$stage/npcore_telegram_bridge.py" "$user_bridge"
git merge --ff-only "$target"
systemctl start tg_userbot "$worker_service"
owner_probe
probe
systemctl start dashboard
health
systemctl is-active --quiet tg_userbot
systemctl is-active --quiet "$worker_service"
echo USER_TELEGRAM_WORKER_CODE_UNCHANGED=PASS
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
for module in "$owner_bridge" "$user_bridge" "$user_commands"; do
    cmp -s "$module" "$repo/$(basename "$module")"
done
echo BOTH_TELEGRAM_BRIDGES_UPDATED=PASS
echo OWNER_USERBOT_AND_USER_WORKER_HEALTH=PASS
echo BOTH_APKS_UNCHANGED=PASS
echo USER_TELEGRAM_CONFIG_UNCHANGED=PASS
write_sha "$target"
test "$(git rev-parse HEAD)" = "$target"
test -z "$(git status --porcelain)"
echo "HEAD=$target"
echo "BACKUP=$backup"
success=1
echo NPCORE_CHATS4_SERVER_DEPLOY=PASS
if git push origin "$target:refs/heads/master"; then echo GITHUB_MASTER_SYNC=PASS; else echo GITHUB_MASTER_SYNC=FAIL_SERVER_ALREADY_DEPLOYED; exit 3; fi
echo NPCORE_CHATS4_DEPLOY=PASS

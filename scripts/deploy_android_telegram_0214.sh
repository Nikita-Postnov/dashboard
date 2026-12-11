#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077
export LC_ALL=C

test "$(id -u)" = 0
repo=/root/dashboard
previous=d2187449766a0ab182ab38ab839c02df03b99121
target="${1:?Pass exact tested master commit}"
[[ "$target" =~ ^[0-9a-f]{40}$ ]]
userbot=/root/tg_userbot
source="$userbot/tg_userbot.py"
module="$userbot/npcore_telegram_bridge.py"
release=/root/npcore-android-releases/0.2.14
old_apk=/root/npcore-android-releases/0.2.13/NPCore_0.2.13.apk
registry=/var/lib/npcore/deployments
signing=/root/.config/npcore/android-app-signing
sdk=/opt/android-sdk
bt="$sdk/build-tools/35.0.0"
stamp=$(date +%Y%m%d-%H%M%S)
backup="/root/npcore-android-telegram-backups/$stamp"
stage=""
worktree=0
changed=0
module_installed=0
release_installed=0
registry_changed=0
success=0

cd "$repo"
test "$(git branch --show-current)" = master
test -z "$(git status --porcelain)"
test "$(git rev-parse HEAD)" = "$previous"
test -f "$source" && test ! -L "$source"
test ! -e "$module" && test ! -L "$module"
test ! -e "$release" && test ! -L "$release"
test -s "$old_apk"
test -f "$signing/npcore-app.p12"
test -f "$signing/signing.password"
test -x "$bt/apksigner"
systemctl is-active --quiet dashboard
systemctl is-active --quiet tg_userbot
curl -fsS --max-time 10 http://127.0.0.1:8081/api/health
echo
git fetch origin master
test "$(git rev-parse origin/master)" = "$target"
git merge-base --is-ancestor "$previous" "$target"
test "$(git show "$target:android-app/build-direct-release.sh" | grep -c '^version_name=0.2.14$')" = 1

health() {
  local n
  for n in $(seq 1 30); do
    if systemctl is-active --quiet dashboard &&
       curl -fsS --max-time 3 http://127.0.0.1:8081/api/health; then echo; return 0; fi
    sleep 2
  done
  return 1
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$success" -ne 1 ] && [ "$changed" -eq 1 ]; then
    echo "=== ROLLBACK ==="
    local failed=0
    if [ "$registry_changed" -eq 1 ]; then
      if [ -f "$backup/dashboard.sha" ]; then
        cp -p "$backup/dashboard.sha" "$registry/.dashboard.sha.rollback" &&
          mv -f "$registry/.dashboard.sha.rollback" "$registry/dashboard.sha" || failed=1
      else rm -f "$registry/dashboard.sha" || failed=1
      fi
      rm -f "$registry/dashboard-before-$stamp.sha" || failed=1
    fi
    systemctl stop tg_userbot || failed=1
    cp -a "$backup/tg_userbot.py" "$source" || failed=1
    if [ "$module_installed" -eq 1 ]; then rm -f "$module" || failed=1; fi
    git -C "$repo" reset --keep "$previous" || failed=1
    systemctl start tg_userbot || failed=1
    systemctl restart dashboard || failed=1
    health || failed=1
    if [ "$release_installed" -eq 1 ]; then rm -f "$release/NPCore_0.2.14.apk"; rmdir "$release" || failed=1; fi
    systemctl is-active --quiet tg_userbot || failed=1
    if [ "$failed" -eq 0 ]; then echo "NPCORE_TELEGRAM_ROLLBACK_OK"; else echo "NPCORE_TELEGRAM_ROLLBACK_FAILED"; rc=2; fi
  fi
  if [ "$worktree" -eq 1 ]; then
    git -C "$repo" worktree remove --force "$stage" || echo "STAGING_WORKTREE_CLEANUP_REQUIRED"
  elif [ -n "$stage" ]; then
    rmdir "$stage" 2>/dev/null || true
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "=== STAGE AND BUILD ==="
mkdir -p "$backup"
chmod 700 "$backup"
cp -a "$source" "$backup/tg_userbot.py"
source_hash=$(sha256sum "$source" | cut -d' ' -f1)
mkdir -p "$registry"
if [ -f "$registry/dashboard.sha" ]; then cp -p "$registry/dashboard.sha" "$backup/dashboard.sha"; fi
git branch "backup/before-android-telegram-$stamp" "$previous"

stage=$(mktemp -d /root/.npcore-telegram-stage.XXXXXX)
git worktree add --detach "$stage" "$target"
worktree=1

/usr/bin/python3 "$stage/scripts/prepare_telegram_userbot_bridge.py" "$source" --output "$backup/tg_userbot.patched.py"
"$userbot/venv/bin/python" -c 'import telethon, aiohttp; print("TELETHON_IMPORT=PASS")'
"$userbot/venv/bin/python" -m py_compile "$backup/tg_userbot.patched.py" "$stage/npcore_telegram_bridge.py"

export ANDROID_SDK_ROOT="$sdk"
export NPCORE_APP_ORIGIN=https://45-15-252-19.sslip.io
export NPCORE_APP_KEYSTORE="$signing/npcore-app.p12"
export NPCORE_APP_PASSWORD_FILE="$signing/signing.password"
export NPCORE_APP_VARIANT=owner
bash "$stage/android-app/build-direct-release.sh"
new_apk="$stage/android-app/out/npcore.apk"
old_cert=$("$bt/apksigner" verify --print-certs "$old_apk" | awk -F ': ' '/Signer #1 certificate SHA-256 digest:/ {print $2}')
new_cert=$("$bt/apksigner" verify --print-certs "$new_apk" | awk -F ': ' '/Signer #1 certificate SHA-256 digest:/ {print $2}')
test -n "$old_cert"
test "$old_cert" = "$new_cert"
echo "EXISTING_SIGNER=PASS"

test "$(sha256sum "$source" | cut -d' ' -f1)" = "$source_hash"
test "$(git rev-parse HEAD)" = "$previous"
test -z "$(git status --porcelain)"
test ! -e "$module" && test ! -L "$module"
test ! -e "$release" && test ! -L "$release"
changed=1
mkdir "$release"
release_installed=1
install -m 644 "$new_apk" "$release/NPCore_0.2.14.apk"
module_installed=1
install -m 600 "$stage/npcore_telegram_bridge.py" "$module"
temp_source=$(mktemp "$userbot/.tg_userbot.XXXXXX")
cp "$backup/tg_userbot.patched.py" "$temp_source"
chmod --reference="$source" "$temp_source"
chown --reference="$source" "$temp_source"
mv -f "$temp_source" "$source"

git merge --ff-only "$target"
test "$(git rev-parse HEAD)" = "$target"
echo "=== RESTART USERBOT ==="
started=$(date +%s)
systemctl restart tg_userbot
bridge_ok=0
for n in $(seq 1 45); do
  if systemctl is-active --quiet tg_userbot &&
     test -S /var/lib/npcore/telegram-chats/bridge.sock &&
     /usr/bin/python3 - "$started" <<'PY'
import ast, json, socket, sys, time
from pathlib import Path
src = ast.parse(Path("/root/dashboard/dashboard.py").read_text(encoding="utf-8"))
ids = [ast.literal_eval(n.value) for n in src.body if isinstance(n, ast.Assign)
       and any(isinstance(t, ast.Name) and t.id == "_ADMIN_USER_ID" for t in n.targets)]
assert len(ids) == 1 and type(ids[0]) is int
heartbeat = Path("/root/tg_userbot/Data/dm_monitor_heartbeat.txt")
assert int(heartbeat.read_text().strip()) >= int(sys.argv[1])
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(5)
    s.connect("/var/lib/npcore/telegram-chats/bridge.sock")
    s.sendall((json.dumps({"owner": ids[0], "op": "identity"}) + "\n").encode())
    data = json.loads(s.makefile("rb").readline(4096))
assert data == {"ok": True, "data": {"owner": ids[0]}}
print("USERBOT_IDENTITY_AND_HEARTBEAT=PASS")
PY
  then bridge_ok=1; break; fi
  sleep 2
done
test "$bridge_ok" -eq 1

echo "=== RESTART DASHBOARD ==="
systemctl restart dashboard
health
test "$(git rev-parse HEAD)" = "$target"
test -z "$(git status --porcelain)"
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$(sha256sum "$release/NPCore_0.2.14.apk" | cut -d' ' -f1)"
for p in command notification-status; do
  code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:8081/api/android/telegram/$p")
  [[ "$code" = 401 || "$code" = 403 ]]
done
echo "APK_AND_UNAUTHORIZED_GATE=PASS"

registry_changed=1
printf '%s\n' "$previous" > "$registry/dashboard-before-$stamp.sha"
tmp=$(mktemp "$registry/.dashboard.sha.XXXXXX")
printf '%s\n' "$target" > "$tmp"
mv -f "$tmp" "$registry/dashboard.sha"
test "$(cat "$registry/dashboard.sha")" = "$(git rev-parse HEAD)"
systemctl is-active --quiet tg_userbot
systemctl is-active --quiet dashboard
echo "HEAD=$target"
echo "APK=$release/NPCore_0.2.14.apk"
sha256sum "$release/NPCore_0.2.14.apk"
echo "BACKUP=$backup"
success=1
echo "NPCORE_ANDROID_TELEGRAM_0214_DEPLOY_OK"

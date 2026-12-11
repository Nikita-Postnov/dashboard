#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077
export LC_ALL=C
repo=/root/dashboard
previous=67585ca3eb522460218ee37202318ac5402bf6af
target="${1:?Exact tested master SHA required}"
[[ "$target" =~ ^[0-9a-f]{40}$ ]]
module=/root/tg_userbot/npcore_telegram_bridge.py
registry=/var/lib/npcore/deployments
stamp=$(date +%Y%m%d-%H%M%S)
backup="/root/npcore-android-telegram-backups/saved-attachments-$stamp"
test "$(id -u)" = 0
cd "$repo"
test "$(git branch --show-current)" = master
test -z "$(git status --porcelain)"
test "$(git rev-parse HEAD)" = "$previous"
test "$(cat "$registry/dashboard.sha")" = "$previous"
test -f "$module" && test ! -L "$module"
cmp -s "$module" "$repo/npcore_telegram_bridge.py"
systemctl is-active --quiet dashboard
systemctl is-active --quiet tg_userbot
curl -fsS --max-time 10 http://127.0.0.1:8081/api/health
echo
git fetch origin master
test "$(git rev-parse origin/master)" = "$target"
git merge-base --is-ancestor "$previous" "$target"
mkdir -p "$backup"
chmod 700 "$backup"
cp -a "$module" "$backup/npcore_telegram_bridge.py"
git show "$target:npcore_telegram_bridge.py" > "$backup/new.py"
/root/tg_userbot/venv/bin/python -m py_compile "$backup/new.py"
git show "$target:scripts/check_android_conversation_ui.py" > "$backup/check_android_conversation_ui.py"
/root/tg_userbot/venv/bin/python "$backup/check_android_conversation_ui.py" "$backup/new.py"
git show "$target:android_telegram_api.py" > "$backup/android_telegram_api.py"
/root/tg_userbot/venv/bin/python -m py_compile "$backup/android_telegram_api.py"
git show "$target:android_telegram_ui.js" > "$backup/android_telegram_ui.js"
if command -v node >/dev/null 2>&1; then
  node --check "$backup/android_telegram_ui.js"
  echo "SAVED_ATTACHMENTS_JS_SYNTAX=PASS"
else
  echo "CONVERSATION_JS_SYNTAX=NOT_RUN_NODE_UNAVAILABLE"
fi
git branch "backup/before-android-saved-attachments-$stamp" "$previous"
changed=0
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
restore_module() {
  local tmp
  tmp=$(mktemp /root/tg_userbot/.bridge.XXXXXX)
  cp "$1" "$tmp"
  chmod --reference="$backup/npcore_telegram_bridge.py" "$tmp"
  chown --reference="$backup/npcore_telegram_bridge.py" "$tmp"
  mv -f "$tmp" "$module"
}
cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$success" -ne 1 ] && [ "$changed" -eq 1 ]; then
    local bad=0
    if [ "$registered" -eq 1 ]; then
      write_sha "$previous" || bad=1
      rm -f "$registry/dashboard-before-$stamp.sha" || bad=1
    fi
    systemctl stop tg_userbot || bad=1
    restore_module "$backup/npcore_telegram_bridge.py" || bad=1
    git -C "$repo" reset --keep "$previous" || bad=1
    systemctl start tg_userbot || bad=1
    systemctl restart dashboard || bad=1
    health || bad=1
    systemctl is-active --quiet tg_userbot || bad=1
    if [ "$bad" -eq 0 ]; then echo "NPCORE_SAVED_ATTACHMENTS_ROLLBACK_OK"; else echo "NPCORE_SAVED_ATTACHMENTS_ROLLBACK_FAILED"; rc=2; fi
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
test "$(git rev-parse HEAD)" = "$previous"
test -z "$(git status --porcelain)"
cmp -s "$module" "$backup/npcore_telegram_bridge.py"
changed=1
systemctl stop tg_userbot
restore_module "$backup/new.py"
git merge --ff-only "$target"
started=$(date +%s)
systemctl start tg_userbot
bridge_ok=0
for n in $(seq 1 45); do
  if systemctl is-active --quiet tg_userbot &&
     test -S /var/lib/npcore/telegram-chats/bridge.sock &&
     /usr/bin/python3 - "$started" <<'PY'
import ast, json, socket, sys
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
systemctl restart dashboard
health
test "$(git rev-parse HEAD)" = "$target"
test -z "$(git status --porcelain)"
for p in command notification-status; do
  code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:8081/api/android/telegram/$p")
  [[ "$code" = 401 || "$code" = 403 ]]
done
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$(sha256sum /root/npcore-android-releases/0.2.15/NPCore_0.2.15.apk | cut -d' ' -f1)"
registered=1
printf '%s\n' "$previous" > "$registry/dashboard-before-$stamp.sha"
write_sha "$target"
test "$(cat "$registry/dashboard.sha")" = "$target"
echo "HEAD=$target"
echo "BACKUP=$backup"
success=1
echo "NPCORE_ANDROID_SAVED_ATTACHMENTS_DEPLOY_OK"

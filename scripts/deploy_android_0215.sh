#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077
export LC_ALL=C
repo=/root/dashboard
previous=1cfa3c2cea0cba54fbc8f32d3d878bdaa866c5a9
target="${1:?Exact tested master SHA required}"
[[ "$target" =~ ^[0-9a-f]{40}$ ]]
release=/root/npcore-android-releases/0.2.15
old=/root/npcore-android-releases/0.2.14/NPCore_0.2.14.apk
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
curl -fsS --max-time 10 http://127.0.0.1:8081/api/health
echo
git fetch origin master
test "$(git rev-parse origin/master)" = "$target"
git merge-base --is-ancestor "$previous" "$target"
git branch "backup/before-android-0215-$stamp" "$previous"
stage=$(mktemp -d /root/.npcore-0215-stage.XXXXXX)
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
      rm -f "$release/NPCore_0.2.15.apk" || bad=1
      rmdir "$release" || bad=1
    fi
    if [ "$bad" -eq 0 ]; then echo "NPCORE_0215_ROLLBACK_OK"; else echo "NPCORE_0215_ROLLBACK_FAILED"; rc=2; fi
  fi
  if [ "$worktree" -eq 1 ]; then git -C "$repo" worktree remove --force "$stage"; else rmdir "$stage"; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
git worktree add --detach "$stage" "$target"
worktree=1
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
install -m 644 "$apk" "$release/NPCore_0.2.15.apk"
changed=1
git merge --ff-only "$target"
systemctl restart dashboard
health
test "$(git rev-parse HEAD)" = "$target"
test "$(curl -fsS --max-time 20 http://127.0.0.1:8081/api/android/npcore.apk | sha256sum | cut -d' ' -f1)" = "$(sha256sum "$release/NPCore_0.2.15.apk" | cut -d' ' -f1)"
systemctl is-active --quiet tg_userbot
test -S /var/lib/npcore/telegram-chats/bridge.sock
registered=1
printf '%s\n' "$previous" > "$registry/dashboard-before-$stamp.sha"
write_sha "$target"
test "$(cat "$registry/dashboard.sha")" = "$target"
echo "HEAD=$target"
sha256sum "$release/NPCore_0.2.15.apk"
success=1
echo "NPCORE_ANDROID_0215_DEPLOY_OK"

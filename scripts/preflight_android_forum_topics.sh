#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH NPCORE_ANDROID_USER_PILOT NPCORE_ANDROID_USERS_ENABLED NPCORE_USER_TELEGRAM_ENABLED
umask 077
cd "$(dirname "$0")/.."
work=$(pwd -P)
[[ "$work" == /root/npcore-forum-topics-test.* ]]
test "$(git rev-parse --show-toplevel)" = "$work"
test -z "$(git status --porcelain)"
tested=$(git rev-parse HEAD)
export NPCORE_BOT_DIR="$work/.test-bot"
mkdir -p "$NPCORE_BOT_DIR"
python3 -m venv --system-site-packages "$work/.test-venv"
py="$work/.test-venv/bin/python"
if ! "$py" -c 'import telethon' 2>/dev/null; then
    "$py" -m pip install telethon==1.46.0
fi
npm ci --ignore-scripts --no-audit --no-fund
echo "=== PYTHON TESTS ==="
"$py" -m py_compile android_app_api.py android_reminder_notifications.py dashboard.py miniapp_navigation.py npcore_telegram_bridge.py android_telegram_api.py user_telegram_commands.py user_telegram_gateway.py npcore_user_telegram_worker.py
"$py" -m pytest -q --noconftest \
    test_miniapp_navigation.py test_android_app_api.py test_android_user_pilot.py test_android_reminder_notifications.py test_android_manual_offline.py test_android_forum_topics.py \
    test_android_user_manifest.py test_android_adaptive_icon.py \
    test_android_telegram_native_privacy.py test_android_telegram_native_integration.py \
    test_android_telegram_bridge.py test_android_telegram_access.py \
    test_android_telegram_chats3.py test_android_telegram_live.py \
    test_android_recording.py test_android_camera_preview.py \
    test_android_offline.py test_android_sessions.py \
    test_user_telegram_gateway.py test_user_telegram_worker.py
echo "=== JAVASCRIPT TESTS ==="
node --check android_native_quick.js
node --check android_telegram_ui.js
node --test --test-concurrency=1 \
    test_android_native_quick.cjs test_android_telegram_ui.cjs \
    test_android_user_login.cjs test_android_biometrics.cjs \
    test_android_capture.cjs test_tab_navigation_search.cjs \
    test_android_widget.cjs
echo "=== APK BUILD ==="
export NPCORE_APP_ORIGIN=https://45-15-252-19.sslip.io
export NPCORE_APP_KEYSTORE=/root/.config/npcore/android-app-signing/npcore-app.p12
export NPCORE_APP_PASSWORD_FILE=/root/.config/npcore/android-app-signing/signing.password
export NPCORE_APP_VARIANT=owner
bash android-app/build-direct-release.sh
mv android-app/out "$work/owner-build"
export NPCORE_APP_VARIANT=user
bash android-app/build-direct-release.sh
bt=/opt/android-sdk/build-tools/35.0.0
old_owner=/root/npcore-android-releases/1.0.8/NPCore_1.0.8.apk
old_user=/root/npcore-android-releases/user/1.0.9/NPCore_User_1.0.9.apk
cert() {
    "$bt/apksigner" verify --print-certs "$1" |
    awk -F ': ' '/Signer #1 certificate SHA-256 digest:/ {print $2}'
}
check_upgrade() {
    local old="$1" new="$2" tag="$3" digest
    digest=$(cert "$old")
    test -n "$digest"
    test "$(cert "$new")" = "$digest"
    "$bt/aapt" dump permissions "$old" | grep -E '^[[:space:]]*uses-permission' | sort -u > "$work/$tag.old.permissions"
    "$bt/aapt" dump permissions "$new" | grep -E '^[[:space:]]*uses-permission' | sort -u > "$work/$tag.new.permissions"
    test -s "$work/$tag.old.permissions"
    test -s "$work/$tag.new.permissions"
    cmp "$work/$tag.old.permissions" "$work/$tag.new.permissions"
    echo "${tag}_UPGRADE_SIGNATURE_AND_PERMISSIONS=PASS"
}
check_upgrade "$old_owner" "$work/owner-build/npcore.apk" OWNER
check_upgrade "$old_user" "$work/android-app/out/npcore.apk" USER
ready=$(mktemp -d /root/npcore-forum-topics-ready.XXXXXX)
install -m 600 "$work/owner-build/npcore.apk" "$ready/NPCore_1.0.9.apk"
install -m 600 "$work/android-app/out/npcore.apk" "$ready/NPCore_User_1.0.10.apk"
printf '%s\n' "$tested" > "$ready/commit.sha"
(cd "$ready"; sha256sum ./*.apk | tee SHA256SUMS)
echo "TESTED_COMMIT=$tested"
echo "READY=$ready"
echo "ANDROID_FORUM_TOPICS_PREFLIGHT=PASS"

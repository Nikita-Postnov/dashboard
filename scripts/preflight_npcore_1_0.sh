#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH NPCORE_ANDROID_USER_PILOT NPCORE_ANDROID_USERS_ENABLED NPCORE_USER_TELEGRAM_ENABLED
umask 077
export LC_ALL=C
root="$(cd "$(dirname "$0")/.." && pwd -P)"
if [ "$root" = /root/dashboard ]; then
    echo "Use an isolated candidate worktree, not the live checkout" >&2
    exit 2
fi
cd "$root"
test "$(git rev-parse --show-toplevel)" = "$root"
export NPCORE_BOT_DIR="$(mktemp -d "$root/.npcore-test-bot.XXXXXX")"
trap 'rm -rf -- "$NPCORE_BOT_DIR"' EXIT
python="${NPCORE_TEST_PYTHON:-python3}"
bridge_python="${NPCORE_BRIDGE_TEST_PYTHON:-$python}"
echo "TESTED_COMMIT=$(git rev-parse HEAD)"
if ! node -e "require.resolve('jsdom');require.resolve('fake-indexeddb')" >/dev/null 2>&1; then
    timeout 240 npm ci --ignore-scripts --no-audit --no-fund
fi
"$python" -m py_compile android_app_api.py android_telegram_api.py android_telegram_access.py \
    npcore_telegram_bridge.py workspace_api.py user_telegram_gateway.py user_telegram_commands.py npcore_user_telegram_worker.py
"$python" -m pytest -q \
    test_android_telegram_startup.py test_android_telegram_access.py test_android_telegram_bridge.py test_android_forum_topics.py \
    test_android_telegram_performance_privacy.py test_android_telegram_native_privacy.py \
    test_android_telegram_native_integration.py test_android_telegram_chats3.py test_android_telegram_live.py \
    test_android_offline.py test_telegram_userbot_bridge_patch.py test_android_app_api.py \
    test_android_sessions.py test_android_user_pilot.py test_workspace_api.py test_creation_attachments.py \
    test_user_telegram_gateway.py test_user_telegram_worker.py test_user_telegram_autoconfig.py
"$bridge_python" scripts/check_android_media_patch.py npcore_telegram_bridge.py
"$bridge_python" scripts/check_android_conversation_ui.py npcore_telegram_bridge.py
"$bridge_python" scripts/check_android_chats_2_0.py .
for file in android_telegram_ui.js android_native_quick.js; do
    node --check "$file"
done
node --test --test-concurrency=1 test_android_telegram_ui.cjs test_tab_navigation_search.cjs \
    test_android_biometrics.cjs test_android_capture.cjs test_android_native_quick.cjs
echo NPCORE_1_0_PREFLIGHT=PASS

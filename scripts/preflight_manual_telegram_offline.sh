#!/usr/bin/env bash
set -Eeuo pipefail
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH NPCORE_ANDROID_USER_PILOT NPCORE_ANDROID_USERS_ENABLED NPCORE_USER_TELEGRAM_ENABLED
umask 077
cd "$(dirname "$0")/.."
work=$(pwd -P)
[[ "$work" == /root/npcore-manual-offline-test.* ]]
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
"$py" -m py_compile npcore_telegram_bridge.py android_telegram_api.py user_telegram_commands.py
"$py" -m pytest -q --noconftest \
    test_android_manual_offline.py test_android_telegram_bridge.py \
    test_android_telegram_access.py test_android_telegram_chats3.py \
    test_android_telegram_live.py test_android_app_api.py \
    test_user_telegram_gateway.py test_user_telegram_worker.py \
    test_android_reminder_notifications.py test_android_user_pilot.py
node --check android_telegram_ui.js
node --test --test-concurrency=1 test_android_telegram_ui.cjs test_android_native_quick.cjs
echo "TESTED_COMMIT=$tested"
echo MANUAL_TELEGRAM_OFFLINE_PREFLIGHT=PASS

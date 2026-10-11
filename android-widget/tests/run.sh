#!/usr/bin/env bash
# Run with an already booted Android emulator/device; only an isolated fixture DB is used.
set -euo pipefail
widget_root=$(cd -- "$(dirname -- "$0")/.." && pwd)
export WIDGET_PREVIOUS_APK=${WIDGET_PREVIOUS_APK:-}
widget_sdk=${ANDROID_SDK_ROOT:?Set ANDROID_SDK_ROOT}
widget_adb="$widget_sdk/platform-tools/adb"
widget_test=$(mktemp -d)
widget_server_pid=''
cleanup() {
  if [[ -n "$widget_server_pid" ]]; then kill "$widget_server_pid" 2>/dev/null || true; fi
  "$widget_adb" reverse --remove tcp:8444 >/dev/null 2>&1 || true
  rm -rf -- "$widget_test"
}
trap cleanup EXIT
mkdir -p "$widget_test/assets"
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$widget_test/ca.key" -out "$widget_test/ca.pem" \
  -days 1 -subj '/CN=Widget Local Fixture' -addext 'subjectAltName=IP:127.0.0.1,DNS:localhost' >/dev/null 2>&1
cp "$widget_test/ca.pem" "$widget_test/assets/ca.pem"
bash "$widget_root/build.sh"
WIDGET_TEST_ASSETS="$widget_test/assets" "${WIDGET_GRADLE:-gradle}" -p "$widget_root" assembleReleaseAndroidTest --no-daemon
cp "$widget_root/build/outputs/apk/androidTest/release/NPCoreWidget-release-androidTest.apk" "$widget_test/tests.apk"
WIDGET_TEST_DIR="$widget_test" python3 "$widget_root/tests/serve_fixture.py" > "$widget_test/server.log" 2>&1 &
widget_server_pid=$!
for widget_attempt in {1..30}; do
  if curl -fsS --max-time 2 --noproxy '*' --cacert "$widget_test/ca.pem" https://127.0.0.1:8444/fixture >/dev/null 2>&1; then break; fi
  if ! kill -0 "$widget_server_pid" 2>/dev/null; then cat "$widget_test/server.log"; exit 1; fi
  sleep .2
done
if [[ -n "${WIDGET_PREVIOUS_APK:-}" ]]; then
  "$widget_adb" install --no-incremental -r "$WIDGET_PREVIOUS_APK"
else
  "$widget_adb" install --no-incremental -r "$widget_root/dist/npcore-widget.apk"
fi
"$widget_adb" install --no-incremental -r "$widget_test/tests.apk"
"$widget_adb" shell appwidget grantbind --package ru.npcore.widget --user 0
"$widget_adb" reverse tcp:8444 tcp:8444
"$widget_adb" shell am force-stop ru.npcore.widget
if [[ -n "${WIDGET_PREVIOUS_APK:-}" ]]; then
  widget_upgrade_seed=$("$widget_adb" shell am instrument -w -e stage upgrade-seed ru.npcore.widget.test/ru.npcore.widget.WidgetInstrumentation)
  printf '%s\n' "$widget_upgrade_seed"
  [[ "$widget_upgrade_seed" == *'PASS: seeded old APK'* && "$widget_upgrade_seed" != *'FAIL:'* ]]
  "$widget_adb" install --no-incremental -r "$widget_root/dist/npcore-widget.apk"
  widget_upgrade_check=$("$widget_adb" shell am instrument -w -e stage upgrade-check ru.npcore.widget.test/ru.npcore.widget.WidgetInstrumentation)
  printf '%s\n' "$widget_upgrade_check"
  [[ "$widget_upgrade_check" == *'PASS: APK upgrade'* && "$widget_upgrade_check" != *'FAIL:'* ]]
fi
widget_result=$("$widget_adb" shell am instrument -w ru.npcore.widget.test/ru.npcore.widget.WidgetInstrumentation)
printf '%s\n' "$widget_result"
[[ "$widget_result" == *'PASS: pairing UI'* && "$widget_result" == *'real refresh button with job-independent HTTP and offline retry'* && "$widget_result" != *'FAIL:'* ]]

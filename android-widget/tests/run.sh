#!/usr/bin/env bash
# Run with an already booted Android emulator/device; only an isolated fixture DB is used.
set -euo pipefail
widget_root=$(cd -- "$(dirname -- "$0")/.." && pwd)
widget_sdk=${ANDROID_SDK_ROOT:?Set ANDROID_SDK_ROOT}
widget_tools="$widget_sdk/build-tools/35.0.0"
widget_android="$widget_sdk/platforms/android-35/android.jar"
widget_adb="$widget_sdk/platform-tools/adb"
widget_test=$(mktemp -d)
widget_server_pid=''
cleanup() {
  if [[ -n "$widget_server_pid" ]]; then kill "$widget_server_pid" 2>/dev/null || true; fi
  "$widget_adb" reverse --remove tcp:8444 >/dev/null 2>&1 || true
  rm -rf -- "$widget_test"
}
trap cleanup EXIT
bash "$widget_root/build.sh"
mkdir -p "$widget_test/classes" "$widget_test/dex" "$widget_test/assets"
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$widget_test/ca.key" -out "$widget_test/ca.pem" \
  -days 1 -subj '/CN=Widget Local Fixture' -addext 'subjectAltName=IP:127.0.0.1,DNS:localhost' >/dev/null 2>&1
cp "$widget_test/ca.pem" "$widget_test/assets/ca.pem"
"$widget_tools/aapt2" link -o "$widget_test/base.apk" --manifest "$widget_root/tests/AndroidManifest.xml" \
  -I "$widget_android" -A "$widget_test/assets"
javac --release 8 -encoding UTF-8 -classpath "$widget_android:$widget_root/build/classes" \
  -d "$widget_test/classes" "$widget_root/tests/WidgetInstrumentation.java"
find "$widget_test/classes" -name '*.class' -print0 | xargs -0 "$widget_tools/d8" --release --min-api 26 \
  --lib "$widget_android" --classpath "$widget_root/build/classes" --output "$widget_test/dex"
cp "$widget_test/base.apk" "$widget_test/unsigned.apk"
(cd "$widget_test/dex" && zip -q "$widget_test/unsigned.apk" classes.dex)
"$widget_tools/zipalign" -f -p 4 "$widget_test/unsigned.apk" "$widget_test/aligned.apk"
"$widget_tools/apksigner" sign --ks "$WIDGET_KEYSTORE" --ks-key-alias widget --ks-pass "file:$WIDGET_PASSWORD_FILE" \
  --out "$widget_test/tests.apk" "$widget_test/aligned.apk"
WIDGET_TEST_DIR="$widget_test" python3 "$widget_root/tests/serve_fixture.py" > "$widget_test/server.log" 2>&1 &
widget_server_pid=$!
for widget_attempt in {1..30}; do
  if curl -fsS --cacert "$widget_test/ca.pem" https://127.0.0.1:8444/fixture >/dev/null 2>&1; then break; fi
  if ! kill -0 "$widget_server_pid" 2>/dev/null; then cat "$widget_test/server.log"; exit 1; fi
  sleep .2
done
"$widget_adb" install --no-incremental -r "$widget_root/dist/npcore-widget.apk"
"$widget_adb" install --no-incremental -r "$widget_test/tests.apk"
"$widget_adb" shell appwidget grantbind --package ru.npcore.widget --user 0
"$widget_adb" reverse tcp:8444 tcp:8444
"$widget_adb" shell am force-stop ru.npcore.widget
widget_result=$("$widget_adb" shell am instrument -w ru.npcore.widget.test/ru.npcore.widget.WidgetInstrumentation)
printf '%s\n' "$widget_result"
[[ "$widget_result" == *'PASS: pairing UI'* && "$widget_result" != *'FAIL:'* ]]

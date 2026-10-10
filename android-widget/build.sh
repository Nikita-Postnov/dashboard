#!/usr/bin/env bash
# Java 17 + Android SDK platform 35/build-tools 35.0.0, no Gradle or runtime dependencies.
set -euo pipefail
widget_root=$(cd -- "$(dirname -- "$0")" && pwd)
widget_sdk=${ANDROID_SDK_ROOT:?Set ANDROID_SDK_ROOT}
widget_tools="$widget_sdk/build-tools/35.0.0"
widget_android="$widget_sdk/platforms/android-35/android.jar"
widget_out="$widget_root/build"
rm -rf -- "$widget_out"
mkdir -p "$widget_out/gen" "$widget_out/classes" "$widget_out/dex" "$widget_root/dist"
"$widget_tools/aapt2" compile --dir "$widget_root/res" -o "$widget_out/resources.zip"
"$widget_tools/aapt2" link -o "$widget_out/base.apk" --manifest "$widget_root/AndroidManifest.xml" \
  -I "$widget_android" --java "$widget_out/gen" "$widget_out/resources.zip"
find "$widget_root/src" "$widget_out/gen" -name '*.java' -print0 | \
  xargs -0 javac --release 8 -encoding UTF-8 -classpath "$widget_android" -d "$widget_out/classes"
find "$widget_out/classes" -name '*.class' -print0 | \
  xargs -0 "$widget_tools/d8" --release --min-api 26 --lib "$widget_android" --output "$widget_out/dex"
cp "$widget_out/base.apk" "$widget_out/unsigned.apk"
(cd "$widget_out/dex" && zip -q "$widget_out/unsigned.apk" classes.dex)
"$widget_tools/zipalign" -f -p 4 "$widget_out/unsigned.apk" "$widget_out/aligned.apk"
"$widget_tools/apksigner" sign --ks "${WIDGET_KEYSTORE:?Set WIDGET_KEYSTORE}" --ks-key-alias widget \
  --ks-pass "file:${WIDGET_PASSWORD_FILE:?Set WIDGET_PASSWORD_FILE}" \
  --out "$widget_root/dist/npcore-widget.apk" "$widget_out/aligned.apk"
"$widget_tools/apksigner" verify --verbose --print-certs "$widget_root/dist/npcore-widget.apk"
(cd "$widget_root/dist" && sha256sum npcore-widget.apk > SHA256SUMS)

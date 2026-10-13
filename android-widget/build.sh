#!/usr/bin/env bash
# JDK 17, Gradle 8.13, SDK platform 35/build-tools 35.0.0, private signing key.
set -euo pipefail
widget_root=$(cd -- "$(dirname -- "$0")" && pwd)
widget_sdk=${ANDROID_SDK_ROOT:?Set ANDROID_SDK_ROOT}
widget_gradle=${WIDGET_GRADLE:-gradle}
: "${WIDGET_KEYSTORE:?Set WIDGET_KEYSTORE}" "${WIDGET_PASSWORD_FILE:?Set WIDGET_PASSWORD_FILE}"
"$widget_gradle" -p "$widget_root" assembleRelease --no-daemon
mkdir -p "$widget_root/dist"
cp "$widget_root/build/outputs/apk/release/NPCoreWidget-release.apk" "$widget_root/dist/npcore-widget.apk"
"$widget_sdk/build-tools/35.0.0/apksigner" verify --verbose --print-certs "$widget_root/dist/npcore-widget.apk"
(cd "$widget_root/dist" && sha256sum npcore-widget.apk > SHA256SUMS)

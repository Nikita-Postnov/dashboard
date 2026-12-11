#!/usr/bin/env bash
# Dependency-free build using Android SDK 35 and JDK 17. Test APK only.
set -Eeuo pipefail
export LC_ALL=C
unset LD_PRELOAD LD_LIBRARY_PATH PYTHONPATH
umask 077
cd "$(dirname "$0")"
export JAVA_HOME="${JAVA_HOME:-/usr/lib/jvm/java-17-openjdk-amd64}"
export PATH="$JAVA_HOME/bin:$PATH"
sdk="${ANDROID_SDK_ROOT:-/opt/android-sdk}"
bt="$sdk/build-tools/35.0.0"
jar="$sdk/platforms/android-35/android.jar"
test -f "$jar"
test ! -e out
mkdir -p out/classes out/dex out/generated/ru/npcore/app
/usr/bin/python3 - <<'PY_ORIGIN'
from pathlib import Path
import os
import re
origin = os.environ.get("NPCORE_APP_ORIGIN", "")
if origin and not re.fullmatch(r"https://[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", origin):
    raise SystemExit("Invalid NPCORE_APP_ORIGIN")
Path("out/generated/ru/npcore/app/BuildOrigin.java").write_text(
    'package ru.npcore.app; final class BuildOrigin { static final String VALUE = "' + origin + '"; }\n',
    encoding="utf-8")
PY_ORIGIN
nice -n 10 "$bt/aapt2" compile --dir res -o out/resources.zip
nice -n 10 "$bt/aapt2" link -I "$jar" --manifest AndroidManifest.xml \
    --min-sdk-version 26 --target-sdk-version 35 --version-code 17 \
    --version-name 0.2.15 --java out -o out/resources.apk out/resources.zip
echo RESOURCES=PASS
find src out -type f -name '*.java' > out/sources.txt
nice -n 10 "$JAVA_HOME/bin/javac" -J-Xmx256m -encoding UTF-8 \
    -source 8 -target 8 -classpath "$jar" -d out/classes @out/sources.txt
echo JAVA_COMPILE=PASS
"$JAVA_HOME/bin/jar" cf out/classes.jar -C out/classes .
nice -n 10 "$bt/d8" -JXmx256m --min-api 26 --lib "$jar" \
    --output out/dex out/classes.jar
test -s out/dex/classes.dex
echo DEX=PASS
/usr/bin/python3 - <<'PY'
from pathlib import Path
import shutil
import zipfile
shutil.copyfile("out/resources.apk", "out/unsigned.apk")
with zipfile.ZipFile("out/unsigned.apk", "a") as apk:
    for dex in sorted(Path("out/dex").glob("*.dex")):
        apk.write(dex, dex.name, compress_type=zipfile.ZIP_STORED)
with zipfile.ZipFile("out/unsigned.apk") as apk:
    assert apk.testzip() is None
    assert "classes.dex" in apk.namelist()
    assert "AndroidManifest.xml" in apk.namelist()
print("APK_PACKAGE=PASS")
PY
"$bt/zipalign" -f -p 4 out/unsigned.apk out/aligned.apk
"$bt/zipalign" -c -p 4 out/aligned.apk
echo ZIPALIGN=PASS
"$JAVA_HOME/bin/keytool" -genkeypair -keystore out/test-signing.p12 \
    -storetype PKCS12 -storepass android-test-only -keypass android-test-only \
    -alias npcore-test -keyalg RSA -keysize 2048 -validity 30 \
    -dname "CN=NPCore Temporary Test"
"$bt/apksigner" sign --ks out/test-signing.p12 \
    --ks-pass pass:android-test-only --ks-key-alias npcore-test \
    --out out/npcore-test.apk out/aligned.apk
"$bt/apksigner" verify --verbose out/npcore-test.apk
"$bt/aapt" dump badging out/npcore-test.apk > out/badging.txt
grep -Fq "name='ru.npcore.app'" out/badging.txt
grep -Fq "launchable-activity: name='ru.npcore.app.MainActivity'" out/badging.txt
head -n 15 out/badging.txt
ls -lh out/npcore-test.apk
sha256sum out/npcore-test.apk
echo DIRECT_TEST_APK_BUILD=PASS

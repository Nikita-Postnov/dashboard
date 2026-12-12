#!/usr/bin/env bash
# Dependency-free SDK build with persistent private release signing.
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
: "${NPCORE_APP_ORIGIN:?Set trusted HTTPS origin}"
: "${NPCORE_APP_KEYSTORE:?Set release keystore}"
: "${NPCORE_APP_PASSWORD_FILE:?Set private password file}"
test -f "$NPCORE_APP_KEYSTORE"
test -f "$NPCORE_APP_PASSWORD_FILE"
test ! -e out
mkdir -p out/classes out/dex out/generated/ru/npcore/app
variant="${NPCORE_APP_VARIANT:-owner}"
manifest=AndroidManifest.xml
package=ru.npcore.app
version_code=23
version_name=1.0.3
case "$variant" in
  owner) ;;
  user)
    manifest=out/user-manifest.xml
    package=ru.npcore.user
    version_code=5
    version_name=1.0.2
    /usr/bin/python3 - <<'PY_USER'
from pathlib import Path
import re
src = Path("AndroidManifest.xml").read_text(encoding="utf-8")
assert src.count('package="ru.npcore.app"') == 1
assert src.count('android:name=".MainActivity"') == 1
src = src.replace('package="ru.npcore.app"', 'package="ru.npcore.user"')
src = src.replace('android:name=".MainActivity"', 'android:name="ru.npcore.app.MainActivity"')
for name in ("WIDGET", "ACTIONS", "LIVE_PERMISSIONS", "LIVE_SERVICE"):
    src, count = re.subn(r"<!-- NPCORE_OWNER_"+name+r"_BEGIN -->.*?<!-- NPCORE_OWNER_"+name+r"_END -->", "", src, flags=re.S)
    assert count == 1
src = src.replace(' android:launchMode="singleTop"', "")
src, count = re.subn(r'\s*<service android:name="ru\.npcore\.app\.TelegramNotifyJob"[^>]*/>', "", src)
assert count == 1
# Distinguish the two independently installed packages on the launcher.
src = src.replace('android:label="NPCore"', 'android:label="NPCore User"')
Path("out/user-manifest.xml").write_text(src, encoding="utf-8")
PY_USER
    ;;
  *) echo "Invalid NPCore variant" >&2; exit 2 ;;
esac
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
nice -n 10 "$bt/aapt2" link -I "$jar" --manifest "$manifest" \
    --min-sdk-version 26 --target-sdk-version 35 --version-code "$version_code" \
    --version-name "$version_name" --custom-package ru.npcore.app --java out -o out/resources.apk out/resources.zip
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
"$bt/apksigner" sign --ks "$NPCORE_APP_KEYSTORE" \
    --ks-pass "file:$NPCORE_APP_PASSWORD_FILE" --ks-key-alias npcore-app \
    --out out/npcore.apk out/aligned.apk
"$bt/apksigner" verify --verbose --print-certs out/npcore.apk
"$bt/aapt" dump badging out/npcore.apk > out/badging.txt
grep -Fq "name='$package'" out/badging.txt
grep -Fq "versionCode='$version_code'" out/badging.txt
grep -Fq "versionName='$version_name'" out/badging.txt
grep -Fq "launchable-activity: name='ru.npcore.app.MainActivity'" out/badging.txt
head -n 15 out/badging.txt
ls -lh out/npcore.apk
sha256sum out/npcore.apk
echo DIRECT_RELEASE_APK_BUILD=PASS

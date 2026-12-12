from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET

APP = Path(__file__).parent / "android-app"
A = "{http://schemas.android.com/apk/res/android}"


def test_generated_user_manifest(tmp_path):
    source = (APP / "build-direct-release.sh").read_text()
    code = source.split("<<'PY_USER'\n", 1)[1].split("\nPY_USER", 1)[0]
    (tmp_path / "AndroidManifest.xml").write_bytes((APP / "AndroidManifest.xml").read_bytes())
    (tmp_path / "out").mkdir()
    subprocess.run([sys.executable, "-c", code], cwd=tmp_path, check=True)
    root = ET.parse(tmp_path / "out/user-manifest.xml").getroot()
    assert root.get("package") == "ru.npcore.user"
    app = root.find("application")
    assert app.get(A+"label") == "NPCore User"
    assert app.get(A+"icon") == "@mipmap/npcore_adaptive"
    assert app.get(A+"roundIcon") == "@mipmap/npcore_adaptive_round"
    assert app.get(A+"allowBackup") == "false"
    assert app.get(A+"usesCleartextTraffic") == "false"
    assert app.findall("service") == app.findall("receiver") == []
    activity, = app.findall("activity")
    assert activity.get(A+"name") == "ru.npcore.app.MainActivity"
    assert activity.get(A+"launchMode") is None
    assert activity.findall("meta-data") == []
    assert {a.get(A+"name") for a in activity.findall("intent-filter/action")} == {"android.intent.action.MAIN"}
    permissions = {p.get(A+"name") for p in root.findall("uses-permission")}
    assert not any(p.startswith("android.permission.FOREGROUND_SERVICE") for p in permissions)
    assert "android.permission.INTERNET" in permissions


def test_user_uses_separate_pair_and_session():
    source = (APP / "src/ru/npcore/app/MainActivity.java").read_text()
    assert '"ru.npcore.user".equals(getPackageName())' in source
    assert 'userEdition() ? "full/user-pair" : "full/pair"' in source
    assert 'userEdition() ? "full/user-web-session" : "full/web-session"' in source
    assert 'if(userEdition()||!quickResumed||privacyBlocked()' in source
    assert 'if(userEdition()||busy||opening||privacyBlocked()' in source

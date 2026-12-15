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
    receivers = app.findall("receiver")
    assert {r.get(A+"name") for r in receivers} == {"ru.npcore.app.ReminderNotifyJob$ActionReceiver", "ru.npcore.app.TodayWidget", *{"ru.npcore.app.TodayWidget$"+x for x in ("Tasks","Reminders","Notes","Chats")}}
    reminder_receiver = next(r for r in receivers if r.get(A+"name") == "ru.npcore.app.ReminderNotifyJob$ActionReceiver")
    assert not reminder_receiver.findall("intent-filter")
    assert all(r.get(A+"exported") == "false" for r in receivers)
    services = {s.get(A+"name"):s for s in app.findall("service")}
    assert set(services) == {"ru.npcore.app.TelegramNotifyJob","ru.npcore.app.TodayWidget$RefreshJob","ru.npcore.app.ReminderNotifyJob"}
    reminder_job = services["ru.npcore.app.ReminderNotifyJob"]
    assert reminder_job.get(A+"exported") == "false"
    assert reminder_job.get(A+"permission") == "android.permission.BIND_JOB_SERVICE"
    assert services["ru.npcore.app.TodayWidget$RefreshJob"].get(A+"exported") == "false"
    assert services["ru.npcore.app.TodayWidget$RefreshJob"].get(A+"permission") == "android.permission.BIND_JOB_SERVICE"
    job = services["ru.npcore.app.TelegramNotifyJob"]
    assert job.get(A+"name") == "ru.npcore.app.TelegramNotifyJob"
    assert job.get(A+"exported") == "false" and job.get(A+"permission") == "android.permission.BIND_JOB_SERVICE"
    activity, = app.findall("activity")
    assert activity.get(A+"name") == "ru.npcore.app.MainActivity"
    assert activity.get(A+"launchMode") == "singleTop"
    assert [x.get(A+"resource") for x in activity.findall("meta-data")] == ["@xml/npcore_user_shortcuts"]
    assert {a.get(A+"name") for a in activity.findall("intent-filter/action")} == {"android.intent.action.MAIN", "android.intent.action.SEND", "android.intent.action.SEND_MULTIPLE"}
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

def test_user_first_launch_uses_telegram_without_manual_code():
    source = (APP / "src/ru/npcore/app/MainActivity.java").read_text()
    assert 'if(userEdition()){maybeBeginInitialUserLogin();if(loginProof!=null)pollUserLogin();}' in source
    assert 'getSharedPreferences("user_onboarding",MODE_PRIVATE)' in source
    assert 'onboarding.edit().putBoolean("telegram_started",true).commit()' in source
    assert 'button("Войти через Telegram",this::beginTelegramLogin)' in source
    assert 'button("Вход по коду (резервный способ)"' in source
    assert 'full/user-link/redeem' in source
    assert 'credentials.savePending(loginProof,loginUntil)' in source
    assert "version_code=13\n    version_name=1.0.10" in (APP / "build-direct-release.sh").read_text()

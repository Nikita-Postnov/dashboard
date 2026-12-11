import xml.etree.ElementTree as ET
from pathlib import Path

APP = Path(__file__).parent / "android-app"
ANDROID = "{http://schemas.android.com/apk/res/android}"
JAVA = APP / "src/ru/npcore/app"


def test_network_jobs_declare_required_permission():
    manifest = ET.parse(APP / "AndroidManifest.xml").getroot()
    permissions = {n.attrib[ANDROID+"name"] for n in manifest.findall("uses-permission")}
    assert "android.permission.ACCESS_NETWORK_STATE" in permissions
    assert "android.permission.POST_NOTIFICATIONS" in permissions
    assert "android.permission.INTERNET" in permissions


def test_restore_never_precedes_main_workspace_startup():
    activity = (JAVA / "MainActivity.java").read_text()
    assert "startup(); if (!userEdition()) TelegramNotifyJob.restore(this);" in activity
    assert "if(TelegramNotifyJob.enabled(this)) TelegramNotifyJob.enable(this); startup();" not in activity


def test_optional_scheduler_guards_and_persist_after_schedule():
    source = (JAVA / "TelegramNotifyJob.java").read_text()
    start = source.index("static synchronized boolean enable(Context c)")
    end = source.index("static void immediate(Context c)", start)
    enable = source[start:end]
    assert enable.index("js.schedule(job)") < enable.index('putBoolean("enabled", true)')
    assert "catch (RuntimeException e)" in enable
    assert "disable(c);" in enable
    assert 'checkSelfPermission("android.permission.ACCESS_NETWORK_STATE")' in source

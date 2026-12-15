from pathlib import Path
import xml.etree.ElementTree as ET

ROOT = Path(__file__).parent
APP = ROOT / "android-app"
JAVA = APP / "src/ru/npcore/app"
A = "{http://schemas.android.com/apk/res/android}"


def test_owner_native_components_and_shortcut_destinations():
    app = ET.parse(APP / "AndroidManifest.xml").getroot().find("application")
    activity = app.find("activity")
    assert activity.get(A+"launchMode") == "singleTop"
    actions = {a.get(A+"name") for a in activity.findall("intent-filter/action")}
    assert {"android.intent.action.SEND","android.intent.action.SEND_MULTIPLE"} <= actions
    receiver = next(r for r in app.findall("receiver") if r.get(A+"name") == "ru.npcore.app.TodayWidget")
    assert receiver.get(A+"name") == "ru.npcore.app.TodayWidget" and receiver.get(A+"exported") == "false"
    job = next(s for s in app.findall("service") if "TodayWidget" in s.get(A+"name"))
    assert job.get(A+"exported") == "false"
    assert job.get(A+"permission") == "android.permission.BIND_JOB_SERVICE"
    shortcuts = ET.parse(APP / "res/xml/npcore_shortcuts.xml").getroot()
    assert {s.find("intent").get(A+"data") for s in shortcuts} == {
        "npcore://quick/todo","npcore://quick/note","npcore://quick/reminder","npcore://quick/expense","npcore://quick/chats"}
    assert all(s.find("intent").get(A+"targetPackage") == "ru.npcore.app" for s in shortcuts)
    release = (APP / "build-direct-release.sh").read_text()
    assert 'for name in ("LIVE_PERMISSIONS", "LIVE_SERVICE")' in release
    assert 'assert count == 1' in release


def test_share_intake_never_bypasses_owner_lock_and_limits():
    activity = (JAVA / "MainActivity.java").read_text()
    source = (JAVA / "NativeIntake.java").read_text()
    assert "if (!userEdition()) {" in activity
    assert "nativeIntake = new NativeIntake(this,this::quickReady)" in activity
    assert "quickResumed && view!=null && view==web && !privacyBlocked() && workspaceReady && trustedWorkspace" in activity
    assert "if(nativeIntake!=null)nativeIntake.pause();" in activity
    assert '!"content".equals(uri.getScheme())' in source
    assert "uris.size()>3" in source and "text.length()>16000" in source
    assert "MAX_FILE = 8*1024*1024, MAX_TOTAL = 16*1024*1024" in source
    assert "out.size()+n>limit" in source
    assert "JSONObject.quote(data.toString())" in source
    assert "Arrays.fill(p.bytes,(byte)0)" in source
    assert "Api.request" not in source


def test_widget_disclosure_opt_in_and_lock_invalidation():
    widget = (JAVA / "TodayWidget.java").read_text()
    privacy = (JAVA / "NativePrivacy.java").read_text()
    assert 'getBoolean("widget_counts",false)' in widget
    assert 'enabled(c)&&!prefs(c).getBoolean("lock",false)' in widget
    assert "ticket==epoch&&allowed(this)" in widget
    assert "saved.toString().equals(now.toString())" in widget
    assert "PendingIntent.FLAG_IMMUTABLE" in widget
    assert "TodayWidget.clear(activity)" in privacy
    assert 'number(result,"tasks")' in widget and 'number(result,"reminders")' in widget
    assert 'result.getString("text")' not in widget

def test_user_shortcuts_never_target_owner_package():
    shortcuts = ET.parse(APP / "res/xml/npcore_user_shortcuts.xml").getroot()
    assert len(shortcuts) == 5
    assert all(s.find("intent").get(A+"targetPackage") == "ru.npcore.user" for s in shortcuts)
    assert any(s.find("intent").get(A+"data") == "npcore://quick/chats" for s in shortcuts)

def test_notification_actions_require_workspace_and_account_binding():
    job = (JAVA / "TelegramNotifyJob.java").read_text()
    intake = (JAVA / "NativeIntake.java").read_text()
    activity = (JAVA / "MainActivity.java").read_text()
    assert 'PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_CANCEL_CURRENT' in job
    assert 'actionIntent(c,selectedPeer,"reply",1,tag)' in job
    assert 'actionIntent(c,selectedPeer,"read",2,tag)' in job
    assert 'accountTag(saved).equals(intent.getStringExtra(NOTICE_ACCOUNT))' in intake
    assert 'token!=null && !vaultVisible' in activity
    assert 'if(nativeIntake!=null)nativeIntake.discard(); token = null' in activity
    assert 'Api.request' not in intake

def test_widget_providers_are_shared_and_count_only():
    app = ET.parse(APP / "AndroidManifest.xml").getroot().find("application")
    receivers = app.findall("receiver")
    assert len(receivers) == 6
    assert all(r.get(A+"exported") == "false" for r in receivers)
    assert {r.get(A+"name") for r in receivers} == {"ru.npcore.app.ReminderNotifyJob$ActionReceiver", "ru.npcore.app.TodayWidget", *{"ru.npcore.app.TodayWidget$"+x for x in ("Tasks","Reminders","Notes","Chats")}}
    providers = [r for r in receivers if r.get(A+"name").startswith("ru.npcore.app.TodayWidget")]
    assert len(providers) == 5
    assert all(r.find("meta-data").get(A+"name") == "android.appwidget.provider" for r in providers)
    assert all({a.get(A+"name") for a in r.findall("intent-filter/action")} == {"android.appwidget.action.APPWIDGET_UPDATE"} for r in providers)
    widget = (JAVA / "TodayWidget.java").read_text()
    intake = (JAVA / "NativeIntake.java").read_text()
    activity = (JAVA / "MainActivity.java").read_text()
    assert 'user(this)?"user-widget-summary":"widget-summary-v2"' in widget
    assert 'user(this)?"user-widget-unread":"widget-unread"' in widget
    assert 'number(result,"unread_chats")' in widget
    assert 'number(result,"active_reminders")' in widget
    assert 'number(result,"notes")' in widget
    assert 'if(!current(params,ticket,saved))return;' in widget
    assert 'if(!running.containsKey(params)||ticket!=epoch||!allowed(this))return false;' in widget
    assert 'TodayWidget.setEnabled(MainActivity.this,false);' in activity
    assert 'if("widget_settings".equals(request.mode))' in intake
    assert 'if(token==null||privacyBlocked()||!quickResumed||vaultVisible)return;' in activity
    for secret in ('result.getString("text")','result.getString("title")','result.getJSONArray("dialogs")'):
        assert secret not in widget

def test_reminder_notification_components_remain_private():
    app = ET.parse(APP / "AndroidManifest.xml").getroot().find("application")
    receivers = [r for r in app.findall("receiver") if r.get(A+"name") == "ru.npcore.app.ReminderNotifyJob$ActionReceiver"]
    jobs = [s for s in app.findall("service") if s.get(A+"name") == "ru.npcore.app.ReminderNotifyJob"]
    assert len(receivers) == len(jobs) == 1
    assert receivers[0].get(A+"exported") == "false"
    assert not receivers[0].findall("intent-filter")
    assert jobs[0].get(A+"exported") == "false"
    assert jobs[0].get(A+"permission") == "android.permission.BIND_JOB_SERVICE"
    source = (JAVA / "ReminderNotifyJob.java").read_text()
    assert "PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_CANCEL_CURRENT" in source
    assert "tag.equals(account(c))" in source
    assert "locked(c)||deviceLocked(c)" in source
    assert '"reminder-notice-done"' in source
    intake = (JAVA / "NativeIntake.java").read_text()
    assert "accountTag(saved).equals(request.noticeAccount)" in intake
    assert "gate.ready(view)" in intake

def test_forum_notifications_have_exact_bound_topic_destination():
    job = (JAVA / "TelegramNotifyJob.java").read_text()
    intake = (JAVA / "NativeIntake.java").read_text()
    assert 'npcore://quick/chat_topic/' in job
    assert 'latest.optInt("topic_id",0)' in job
    assert 'topicIntent(c,selectedPeer,topic,(int)message,"read",2,tag)' in job
    assert 'else if(specific&&!forum)' in job
    assert '!item.optBoolean("topic_muted",false)' in job
    assert 'uri.getPathSegments().size()==5&&"chat_topic".equals' in intake
    assert 'accountTag(saved).equals(request.noticeAccount)' in intake
    assert 'window.NPCoreTelegramOpenTopic' in intake

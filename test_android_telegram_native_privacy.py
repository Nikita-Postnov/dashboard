from pathlib import Path

ROOT = Path(__file__).parent
JAVA = ROOT / "android-app/src/ru/npcore/app"


def test_owner_only_native_privacy_and_cold_start_gate():
    activity = (JAVA / "MainActivity.java").read_text()
    assert "nativePrivacy = new NativePrivacy(this, this::refreshPrivacyCapture)" in activity
    assert "nativePrivacy.startWhenUnlocked(launch)" in activity
    assert "privateContent(new FrameLayout(this))" in activity
    assert 'if(privacyBlocked()){result.cancel();return true;}' in activity
    assert 'nativePrivacy==null||token==null||!trustedWorkspace(view,url)' in activity
    assert "if (privacyBlocked()) { finish(); return; }" in activity


def test_native_lock_lifecycle_and_capture_guard():
    activity = (JAVA / "MainActivity.java").read_text()
    privacy = (JAVA / "NativePrivacy.java").read_text()
    assert "locked = lockEnabled()" in privacy
    assert "if (lockEnabled()) locked = true;" in privacy
    assert "content.setVisibility(hide ? View.INVISIBLE : View.VISIBLE)" in privacy
    assert "if (closed || locked || !resumed || deferredStartup == null) return;" in privacy
    assert "if (closed || pending != signal || signal.isCanceled()) return;" in privacy
    assert "onAuthenticationSucceeded" in privacy
    assert "BiometricManager.Authenticators.BIOMETRIC_STRONG" in privacy
    assert "BiometricManager.Authenticators.DEVICE_CREDENTIAL" in privacy
    assert "if(nativePrivacy!=null)nativePrivacy.pause();" in activity
    assert "if(nativePrivacy!=null)nativePrivacy.stop();" in activity
    assert "if(nativePrivacy!=null)nativePrivacy.resume();" in activity
    assert "if(epoch==captureEpoch&&privacyCaptureAllowed()&&captureReady&&!vaultCaptureLocked&&!vaultVisible" in activity
    assert "activity.setRecentsScreenshotEnabled(!recentsProtected() && !lockEnabled())" in privacy
    assert "recentsProtected() && Build.VERSION.SDK_INT < 33" in privacy


def test_notification_modes_default_private_and_cancel_stale_results():
    source = (JAVA / "TelegramNotifyJob.java").read_text()
    api = (JAVA / "Api.java").read_text()
    assert 'getString("notification_preview", "hidden")' in source
    assert 'preview.equals(previewMode(c))' in source
    assert '"none".equals(preview)' in source
    assert "nm.cancel(NOTICE)" in source
    assert "Notification.VISIBILITY_SECRET" in source
    assert ".setLocalOnly(true)" in source
    assert 'c.setRequestProperty("X-NPCore-Notification-Preview",preview)' in api
    assert 'return request(server,action,token,body,"hidden")' in api


def test_release_versions_and_separate_user_variant():
    release = (ROOT / "android-app/build-direct-release.sh").read_text()
    test = (ROOT / "android-app/build-direct-test.sh").read_text()
    server = (ROOT / "android_app_api.py").read_text()
    assert "version_code=30" in release and "version_name=1.0.11" in release
    user_variant = release.split("  user)", 1)[1].split("    ;;", 1)[0]
    assert "version_code=14" in user_variant and "version_name=1.0.11" in user_variant
    assert "package=ru.npcore.user" in user_variant
    assert "--version-code 30" in test and "--version-name 1.0.11" in test
    assert "/1.0.9/NPCore_1.0.9.apk" in server
    assert "/user/1.0.10/NPCore_User_1.0.10.apk" in server

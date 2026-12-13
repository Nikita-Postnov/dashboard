import asyncio
import base64
import subprocess
from pathlib import Path

import pytest

import android_telegram_access as A
import npcore_telegram_bridge as B
from test_android_telegram_bridge import Client


def synthetic(kind, ext):
    cmd = ["/usr/bin/ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
           "-i", "sine=frequency=440:sample_rate=48000"]
    if kind == "video":
        cmd += ["-f", "lavfi", "-i", "testsrc2=size=480x320:rate=20"]
    options = {
        ("audio", "ogg"): ["-c:a", "libopus", "-f", "ogg"],
        ("audio", "webm"): ["-c:a", "libopus", "-f", "webm"],
        ("audio", "m4a"): ["-c:a", "aac", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4"],
        ("video", "webm"): ["-c:v", "libvpx", "-threads", "1", "-c:a", "libopus", "-f", "webm"],
        ("video", "mp4"): ["-c:v", "libx264", "-threads", "1", "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4"],
    }
    return subprocess.check_output(cmd+["-t","1"]+options[(kind,ext)]+["pipe:1"], timeout=15)


@pytest.mark.parametrize("kind,ext",[("audio","ogg"),("audio","webm"),("audio","m4a"),("video","webm"),("video","mp4")])
def test_actual_conversion(kind,ext):
    data,duration=B.normalize_capture(synthetic(kind,ext),"record."+ext,kind)
    assert duration==1 and 0<len(data)<B.MAX_FILE
    if kind=="audio":
        assert data.startswith(b"OggS") and b"OpusHead" in data[:256]
    else:
        assert data[4:8]==b"ftyp"


def test_invalid_capture_never_sends(tmp_path):
    directory=tmp_path/"private"
    store=A.Selection(42,42,directory)
    store.add("11",{"11"})
    client=Client()
    async def scenario():
        bridge=B.Bridge(client,directory)
        request={"owner":42,"op":"upload","peer":"11","name":"video.webm",
                 "base64":base64.b64encode(b"garbage").decode(),"capture":"video"}
        for change in ({},{"capture":"unknown"},{"voice":True},{"force_document":True},{"text":"caption"}):
            with pytest.raises(ValueError):
                await bridge.dispatch({**request,**change})
        with pytest.raises(B.Denied):
            await bridge.dispatch({**request,"peer":"12"})
        with pytest.raises(B.Denied):
            await bridge.dispatch({**request,"owner":43})
        assert not any(c[0]=="file" for c in client.calls)
    asyncio.run(scenario())


def test_permission_lifecycle_source():
    source=(Path(__file__).parent/"android-app/src/ru/npcore/app/MainActivity.java").read_text()
    assert "resources.length<1 || resources.length>2" in source
    assert "permission==null||!seen.add(resource)" in source
    assert "media.grant(resources)" in source
    assert "hardwareResultReady&&quickResumed&&!privacyBlocked()" in source
    assert 'if("NPCore:media-permissions:v1".equals(message))' in source
    assert "token==null||vaultVisible||!quickResumed||!trustedWorkspace(view,url)" in source
    assert "NPCoreTelegramSuspendRecording" in source


def test_recording_uses_telegram_native_attributes(tmp_path,monkeypatch):
    import sys
    from types import ModuleType,SimpleNamespace
    types=ModuleType("telethon.tl.types")
    types.DocumentAttributeAudio=lambda **kw:SimpleNamespace(**kw)
    types.DocumentAttributeVideo=lambda **kw:SimpleNamespace(**kw)
    for name in ("telethon","telethon.tl"):
        module=ModuleType(name)
        module.__path__=[]
        monkeypatch.setitem(sys.modules,name,module)
    monkeypatch.setitem(sys.modules,"telethon.tl.types",types)
    directory=tmp_path/"private"
    store=A.Selection(42,42,directory)
    store.add("11",{"11"})
    client=Client()
    monkeypatch.setattr(B,"normalize_capture",lambda raw,name,kind:(b"converted-"+kind.encode(),3))
    async def scenario():
        bridge=B.Bridge(client,directory)
        payload={"owner":42,"op":"upload","peer":"11","base64":base64.b64encode(b"raw").decode()}
        await bridge.dispatch({**payload,"name":"voice.webm","capture":"audio"})
        call=client.calls[-1]
        assert call[:4]==("file",11,"voice.ogg",b"converted-audio")
        assert call[4]["voice_note"] is True and call[4]["attributes"][0].voice is True
        assert call[4]["mime_type"]=="audio/ogg"
        await bridge.dispatch({**payload,"name":"video.webm","capture":"video"})
        call=client.calls[-1]
        assert call[:4]==("file",11,"video.mp4",b"converted-video")
        assert call[4]["video_note"] is True and call[4]["attributes"][0].round_message is True
        assert call[4]["attributes"][0].w==call[4]["attributes"][0].h==384
        assert not any(c[0]=="read" for c in client.calls)
    asyncio.run(scenario())


def test_native_chat_recorder_is_authenticated_and_releases_local_media():
    from pathlib import Path
    root = Path(__file__).resolve().parent
    java = root / "android-app/src/ru/npcore/app"
    activity = (java / "MainActivity.java").read_text(encoding="utf-8")
    recorder = (java / "NativeChatRecorder.java").read_text(encoding="utf-8")
    ui = (root / "android_telegram_ui.js").read_text(encoding="utf-8")
    gate = activity.split('if("NPCore:chat-record:v1".equals(message))',1)[1].split('if("NPCore:media-permissions:v1".equals(message))',1)[0]
    assert "token==null||vaultVisible||!quickReady(view)||!trustedWorkspace(view,url)" in gate
    assert "android.Manifest.permission.RECORD_AUDIO" in gate
    assert "android.Manifest.permission.CAMERA" in gate
    for handler in ("onPause()", "onDestroy()", "leaveWorkspace()"):
        assert "clearChatRecorder();" in activity.split(handler + " {",1)[1][:120]
    assert "MediaRecorder.AudioSource.MIC" in recorder
    assert "MediaRecorder.VideoSource.CAMERA" in recorder
    assert "MediaRecorder.OutputFormat.MPEG_4" in recorder
    assert "r.release()" in recorder and "c.release()" in recorder
    assert "file.delete()" in recorder and "getCacheDir()" in recorder
    assert "FLAG_SECURE" in recorder and "preview.setSecure(true)" in recorder
    assert "Api.request" not in recorder
    assert "if(nativeRecording){await recordNative(g,kind);return;}" in ui
    native = ui.split("async function recordNative",1)[1].split("async function recordMedia",1)[0]
    assert "getUserMedia" not in native and "stageRecording(" in native
    assert "cancel:" in native and "size>MAX_FILE" in native


@pytest.mark.parametrize("kind,ext",[("audio","ogg"),("audio","webm"),("audio","m4a"),("video","webm"),("video","mp4")])
def test_actual_trim_conversion(tmp_path,kind,ext):
    source=tmp_path/("source."+ext)
    cmd=["/usr/bin/ffmpeg","-hide_banner","-loglevel","error","-f","lavfi","-i","sine=frequency=440:sample_rate=48000"]
    if kind=="video":
        cmd+=["-f","lavfi","-i","testsrc2=size=480x320:rate=20"]
    options={"ogg":["-c:a","libopus"],"m4a":["-c:a","aac"],
             "mp4":["-c:v","libx264","-threads","1","-c:a","aac"],
             "webm":["-c:a","libopus"] if kind=="audio" else ["-c:v","libvpx","-threads","1","-c:a","libopus"]}
    # Ordinary MP4/M4A have a seek-dependent moov atom; do not generate fragmented input.
    subprocess.run(cmd+["-t","4"]+options[ext]+[str(source)],check=True,timeout=20)
    raw=source.read_bytes()
    converted,duration=B.normalize_capture(raw,source.name,kind,{"start_ms":1100,"end_ms":3100})
    assert duration==2
    dest=tmp_path/("result.ogg" if kind=="audio" else "result.mp4")
    dest.write_bytes(converted)
    actual=float(subprocess.check_output(["/usr/bin/ffprobe","-v","error","-show_entries","format=duration","-of","default=nw=1:nk=1",str(dest)],timeout=5))
    assert 1.9<=actual<=2.2
    with pytest.raises(ValueError):
        B.normalize_capture(raw,source.name,kind,{"start_ms":5000,"end_ms":6500})


@pytest.mark.parametrize("interval",[None,{},{"start_ms":True,"end_ms":2000},{"start_ms":-1,"end_ms":1000},
    {"start_ms":1000,"end_ms":1200},{"start_ms":5000,"end_ms":1000},{"start_ms":0,"end_ms":122000},
    {"start_ms":0.0,"end_ms":1000},{"start_ms":0,"end_ms":1000,"extra":True}])
def test_invalid_trim_intervals(interval):
    with pytest.raises(ValueError):
        B.capture_trim(interval,"audio")


def test_trim_only_applies_to_recorded_media():
    with pytest.raises(ValueError):
        B.capture_trim({"start_ms":0,"end_ms":1000},None)
    with pytest.raises(ValueError):
        B.capture_trim({"start_ms":0,"end_ms":47000},"video")
    assert B.capture_trim({"start_ms":500,"end_ms":1500},"video") == (500,1500)


def test_invalid_trim_cannot_send(tmp_path):
    directory=tmp_path/"private"
    store=A.Selection(42,42,directory)
    store.add("11",{"11"})
    client=Client()
    async def scenario():
        bridge=B.Bridge(client,directory)
        request={"owner":42,"op":"upload","peer":"11","name":"video.mp4",
                 "base64":base64.b64encode(b"garbage").decode(),"capture":"video"}
        for change in ({"trim":{"start_ms":0,"end_ms":10}},
                       {"trim":None},{"capture":None,"trim":{"start_ms":0,"end_ms":1000}},
                       {"trim":{"start_ms":0,"end_ms":1000}}):
            with pytest.raises(ValueError):
                await bridge.dispatch({**request,**change})
        with pytest.raises(B.Denied):
            await bridge.dispatch({**request,"peer":"12","trim":{"start_ms":0,"end_ms":1000}})
        assert not any(c[0]=="file" for c in client.calls)
    asyncio.run(scenario())

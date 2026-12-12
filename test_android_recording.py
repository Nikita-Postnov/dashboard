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
    assert "userEdition()||token==null||vaultVisible||!quickResumed||!trustedWorkspace(view,url)" in source
    assert "NPCoreTelegramSuspendRecording" in source

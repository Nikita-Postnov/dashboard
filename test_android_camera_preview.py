from pathlib import Path
import os
import subprocess

ROOT=Path(__file__).resolve().parent
JAVA=ROOT/"android-app/src/ru/npcore/app"

def test_preview_geometry_actual_java(tmp_path):
    harness=tmp_path/"PreviewGeometryTest.java"
    harness.write_text("""package ru.npcore.app;
public class PreviewGeometryTest {
    static void expect(int w,int h,int fw,int fh,int r,int ew,int eh) {
        int[] size=CameraPreviewGeometry.fit(w,h,fw,fh,r);
        if(size[0]!=ew||size[1]!=eh)throw new AssertionError(size[0]+"x"+size[1]+" expected "+ew+"x"+eh);
    }
    public static void main(String[] args) {
        expect(1080,960,640,480,90,720,960);
        expect(1080,960,1280,720,270,540,960);
        expect(1080,960,640,480,0,1080,810);
        expect(1080,960,1280,720,180,1080,608);
        expect(600,300,480,480,90,300,300);
        expect(300,600,640,480,90,300,400);
        expect(0,600,640,480,90,0,600);
        expect(300,600,0,0,0,300,600);
        expect(1,1,1280,720,90,1,1);
        if(!CameraPreviewGeometry.sameRatio(640,480,1440,1080))throw new AssertionError("4:3");
        if(CameraPreviewGeometry.sameRatio(640,480,1280,720))throw new AssertionError("ratio mismatch");
        if(CameraPreviewGeometry.sameRatio(0,480,1280,720))throw new AssertionError("invalid");
        int[] frontPreview={90,0,270,180},frontRecord={270,0,90,180},back={90,0,270,180};
        for(int i=0;i<4;i++){
            int display=i*90;
            if(CameraPreviewGeometry.previewRotation(270,display,true)!=frontPreview[i])throw new AssertionError("front preview");
            if(CameraPreviewGeometry.recordingRotation(270,display,true)!=frontRecord[i])throw new AssertionError("front record");
            if(CameraPreviewGeometry.previewRotation(90,display,false)!=back[i])throw new AssertionError("back preview");
            if(CameraPreviewGeometry.recordingRotation(90,display,false)!=back[i])throw new AssertionError("back record");
        }
    }
}
""",encoding="utf-8")
    java_home=Path(os.environ.get("JAVA_HOME","/usr/lib/jvm/java-17-openjdk-amd64"))
    subprocess.run([str(java_home/"bin/javac"),"-d",str(tmp_path),str(JAVA/"CameraPreviewGeometry.java"),str(harness)],check=True,timeout=60)
    subprocess.run([str(java_home/"bin/java"),"-cp",str(tmp_path),"ru.npcore.app.PreviewGeometryTest"],check=True,timeout=20)

def test_preview_layout_preserves_secure_surface_and_encoder():
    source=(JAVA/"NativeChatRecorder.java").read_text(encoding="utf-8")
    assert "preview=new AspectPreview(activity)" in source
    assert "preview.setSecure(true)" in source
    assert "Gravity.CENTER" in source
    assert "CameraPreviewGeometry.fit(" in source
    assert "camera.setDisplayOrientation(previewRotation)" in source
    assert "preview.frame(previewSize==null?width:previewSize.width" in source
    assert "recorder.setVideoSize(videoWidth,videoHeight)" in source
    assert "recorder.setVideoFrameRate(videoFps)" in source
    assert "recorder.setVideoEncodingBitRate(650000)" in source
    assert "recorder.setOrientationHint(videoOrientation)" in source


def test_camera_preview_starts_before_recorder_and_switch_releases_old_camera():
    source=(JAVA/"NativeChatRecorder.java").read_text(encoding="utf-8")
    show=source.split("private void show()",1)[1].split("private void startCapture()",1)[0]
    prepare=source.split("private void openPreview(int selected)",1)[1].split("private static Camera.Size configurePreview",1)[0]
    record=source.split("private void startCapture()",1)[1].split("private void openPreview",1)[0]
    assert 'if("pending".equals(state))openPreview(selectedCamera)' in show
    assert "openPreview(selectedCamera==frontCamera?backCamera:frontCamera)" in show
    assert "frontCamera>=0?frontCamera:backCamera" in show
    assert "releaseCamera()" in prepare and prepare.index("releaseCamera()")<prepare.index("Camera.open(selected)")
    assert "camera.setOneShotPreviewCallback" in prepare and "camera.startPreview()" in prepare
    assert "source!=camera" in prepare and "previewLive=true;start.setEnabled(true)" in prepare
    assert "new MediaRecorder()" not in prepare and "createTempFile" not in prepare
    assert "!previewLive||camera==null" in record
    assert "switchCamera.setEnabled(false)" in record
    assert "Camera.open(" not in record and "camera.unlock()" in record
    assert "recorder.setCamera(camera)" in record
    assert "CameraPreviewGeometry.recordingRotation" in prepare
    assert "CameraPreviewGeometry.previewRotation" in prepare
    assert 'if("pending".equals(state)||"recording".equals(state))fail("error:surface")' in show
    release=source.split("private void releaseCamera()",1)[1].split("private void closeDialog()",1)[0]
    assert "camera=null" in release and "c.stopPreview()" in release and "c.release()" in release
    assert "setPreviewCallback(null)" in release

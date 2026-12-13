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
    assert "recorder.setVideoSize(width,height)" in source
    assert "recorder.setVideoFrameRate(fps)" in source
    assert "recorder.setVideoEncodingBitRate(650000)" in source
    assert "recorder.setOrientationHint((info.orientation+degrees)%360)" in source

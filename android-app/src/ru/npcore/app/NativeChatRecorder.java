package ru.npcore.app;

import android.app.Activity;
import android.app.Dialog;
import android.hardware.Camera;
import android.media.CamcorderProfile;
import android.media.MediaRecorder;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.util.Base64;
import java.io.File;
import java.io.RandomAccessFile;
import java.util.UUID;

@SuppressWarnings("deprecation")
final class NativeChatRecorder {
    private static final long LIMIT=8L*1024*1024;
    private static final int CHUNK=48*1024;
    private final Activity activity;
    private final Handler handler=new Handler(Looper.getMainLooper());
    private String id, state, kind;
    private File file;
    private Dialog dialog;
    private MediaRecorder recorder;
    private Camera camera;
    private AspectPreview preview;
    private Button start, stop, switchCamera;
    private TextView label;
    private long began;
    private boolean surfaceReady, previewLive;
    private int selectedCamera=-1, frontCamera=-1, backCamera=-1;
    private int videoWidth,videoHeight,videoFps,videoOrientation;
    private static final class AspectPreview extends SurfaceView {
        private int frameWidth,frameHeight,rotation;
        AspectPreview(Activity activity){super(activity);}
        void frame(int width,int height,int orientation){
            frameWidth=width;frameHeight=height;rotation=orientation;requestLayout();
        }
        @Override protected void onMeasure(int widthSpec,int heightSpec){
            int[] size=CameraPreviewGeometry.fit(MeasureSpec.getSize(widthSpec),MeasureSpec.getSize(heightSpec),frameWidth,frameHeight,rotation);
            super.onMeasure(MeasureSpec.makeMeasureSpec(size[0],MeasureSpec.EXACTLY),MeasureSpec.makeMeasureSpec(size[1],MeasureSpec.EXACTLY));
        }
    }
    private final Runnable clock=new Runnable(){
        public void run(){
            if(!"recording".equals(state))return;
            long seconds=(android.os.SystemClock.elapsedRealtime()-began)/1000;
            label.setText(String.format(java.util.Locale.ROOT,"Запись %d:%02d",seconds/60,seconds%60));
            if(seconds>=(isVideo()?45:120)){finish();return;}
            handler.postDelayed(this,250);
        }
    };
    NativeChatRecorder(Activity activity){
        this.activity=activity;
        File[] stale=activity.getCacheDir().listFiles((dir,name)->name.startsWith("npcore-chat-recording-"));
        if(stale!=null)for(File f:stale)f.delete();
    }
    private boolean isVideo(){return "video".equals(kind);}
    String command(String value){
        if(value==null||value.length()>128)return "invalid";
        String[] parts=value.split(":",-1);
        if(parts.length==2&&"begin".equals(parts[0])&&("audio".equals(parts[1])||"video".equals(parts[1]))){
            if("pending".equals(state)||"recording".equals(state))return "busy";
            clear();
            kind=parts[1];id=UUID.randomUUID().toString();state="pending";
            final String session=id;
            handler.post(()->{if(session.equals(id)&&"pending".equals(state))show();});
            return "ok:"+id;
        }
        if(parts.length<2||id==null||!id.equals(parts[1]))return "cancelled";
        if(parts.length==2&&"cancel".equals(parts[0])){clear();return "ok";}
        if(parts.length==2&&"state".equals(parts[0])){
            if("ready".equals(state))return "ready:"+file.length();
            return state;
        }
        if(parts.length==3&&"read".equals(parts[0])&&"ready".equals(state)){
            try{
                long offset=Long.parseLong(parts[2]),size=file.length();
                if(offset<0||offset>=size||offset%CHUNK!=0||size>LIMIT)return "invalid";
                byte[] bytes=new byte[(int)Math.min(CHUNK,size-offset)];
                try(RandomAccessFile in=new RandomAccessFile(file,"r")){in.seek(offset);in.readFully(bytes);}
                return Base64.encodeToString(bytes,Base64.NO_WRAP);
            }catch(Exception e){return "invalid";}
        }
        return "invalid";
    }
    private void show(){
        try{
            dialog=new Dialog(activity);
            dialog.setTitle(isVideo()?"Видеосообщение":"Голосовое сообщение");
            LinearLayout panel=new LinearLayout(activity);
            panel.setOrientation(LinearLayout.VERTICAL);
            int pad=(int)(16*activity.getResources().getDisplayMetrics().density);
            panel.setPadding(pad,pad,pad,pad);
            label=new TextView(activity);
            label.setText("Нажми «Начать запись»");
            panel.addView(label);
            surfaceReady=false;previewLive=false;selectedCamera=-1;frontCamera=-1;backCamera=-1;
            start=new Button(activity);start.setText("Начать запись");
            stop=new Button(activity);stop.setText("Остановить запись");stop.setEnabled(false);
            if(isVideo()){
                for(int i=0;i<Camera.getNumberOfCameras();i++){
                    Camera.CameraInfo info=new Camera.CameraInfo();Camera.getCameraInfo(i,info);
                    if(info.facing==Camera.CameraInfo.CAMERA_FACING_FRONT&&frontCamera<0)frontCamera=i;
                    if(info.facing==Camera.CameraInfo.CAMERA_FACING_BACK&&backCamera<0)backCamera=i;
                }
                selectedCamera=frontCamera>=0?frontCamera:backCamera;
                if(selectedCamera<0)throw new IllegalStateException("camera unavailable");
                label.setText("Подготовка камеры…");
                preview=new AspectPreview(activity);
                preview.setSecure(true);
                FrameLayout previewFrame=new FrameLayout(activity);
                previewFrame.setBackgroundColor(android.graphics.Color.BLACK);
                int height=Math.min((int)(320*activity.getResources().getDisplayMetrics().density),activity.getResources().getDisplayMetrics().heightPixels/2);
                panel.addView(previewFrame,new LinearLayout.LayoutParams(-1,height));
                previewFrame.addView(preview,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
                start.setEnabled(false);
                preview.getHolder().addCallback(new SurfaceHolder.Callback(){
                    public void surfaceCreated(SurfaceHolder holder){
                        if(preview==null||holder!=preview.getHolder())return;
                        surfaceReady=true;
                        if("pending".equals(state))openPreview(selectedCamera);
                    }
                    public void surfaceChanged(SurfaceHolder holder,int format,int width,int height){}
                    public void surfaceDestroyed(SurfaceHolder holder){
                        if(preview==null||holder!=preview.getHolder())return;
                        surfaceReady=false;previewLive=false;
                        if("pending".equals(state)||"recording".equals(state))fail("error:surface");
                    }
                });
                switchCamera=new Button(activity);switchCamera.setText("Переключить камеру");switchCamera.setEnabled(false);
                switchCamera.setVisibility(frontCamera>=0&&backCamera>=0?android.view.View.VISIBLE:android.view.View.GONE);
                switchCamera.setOnClickListener(v->{
                    if(!"pending".equals(state)||!surfaceReady||!previewLive||frontCamera<0||backCamera<0)return;
                    openPreview(selectedCamera==frontCamera?backCamera:frontCamera);
                });
                panel.addView(switchCamera);
            }
            Button cancel=new Button(activity);cancel.setText("Отмена");
            start.setOnClickListener(v->startCapture());
            stop.setOnClickListener(v->finish());
            cancel.setOnClickListener(v->cancel());
            panel.addView(start);panel.addView(stop);panel.addView(cancel);
            dialog.setContentView(panel);
            dialog.setCanceledOnTouchOutside(false);
            dialog.setOnCancelListener(d->cancel());
            dialog.setOnDismissListener(d->{if("pending".equals(state)||"recording".equals(state))cancel();});
            if(dialog.getWindow()!=null)dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            dialog.show();
            if(dialog.getWindow()!=null)dialog.getWindow().setLayout(-1,-2);
        }catch(Exception e){fail("error:dialog");}
    }
    private void startCapture(){
        if(!"pending".equals(state)||isVideo()&&(!surfaceReady||!previewLive||camera==null))return;
        start.setEnabled(false);if(switchCamera!=null)switchCamera.setEnabled(false);
        String phase="output";
        try{
            file=File.createTempFile("npcore-chat-recording-",isVideo()?".mp4":".m4a",activity.getCacheDir());
            recorder=new MediaRecorder();
            if(isVideo()){
                phase="camera";
                camera.unlock();
                recorder.setCamera(camera);
                phase="microphone";
                recorder.setAudioSource(MediaRecorder.AudioSource.MIC);
                phase="video-config";
                recorder.setVideoSource(MediaRecorder.VideoSource.CAMERA);
                recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
                recorder.setVideoSize(videoWidth,videoHeight);
                recorder.setVideoFrameRate(videoFps);
                recorder.setVideoEncoder(MediaRecorder.VideoEncoder.H264);
                recorder.setVideoEncodingBitRate(650000);
                recorder.setOrientationHint(videoOrientation);
                recorder.setPreviewDisplay(preview.getHolder().getSurface());
            }else{
                phase="microphone";
                recorder.setAudioSource(MediaRecorder.AudioSource.MIC);
                recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            }
            phase="audio-config";
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            recorder.setAudioChannels(1);
            recorder.setAudioEncodingBitRate(64000);
            recorder.setAudioSamplingRate(44100);
            recorder.setOutputFile(file.getAbsolutePath());
            recorder.setMaxDuration(isVideo()?46000:121000);
            recorder.setMaxFileSize(LIMIT-256*1024);
            recorder.setOnInfoListener((r,what,extra)->{if(r==recorder&&(what==MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED||what==MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_REACHED))handler.post(()->{if(r==recorder)finish();});});
            recorder.setOnErrorListener((r,what,extra)->handler.post(()->{if(r==recorder)fail("error:recorder");}));
            phase="prepare";recorder.prepare();
            phase="start";recorder.start();
            state="recording";began=android.os.SystemClock.elapsedRealtime();
            start.setEnabled(false);stop.setEnabled(true);handler.post(clock);
        }catch(SecurityException e){fail("error:permission");}
        catch(Exception e){fail("error:"+phase);}
    }
    private void openPreview(int selected){
        if(!"pending".equals(state)||!surfaceReady||preview==null)return;
        previewLive=false;start.setEnabled(false);if(switchCamera!=null)switchCamera.setEnabled(false);
        label.setText("Подготовка камеры…");releaseCamera();
        selectedCamera=selected;
        try{
                Camera.CameraInfo info=new Camera.CameraInfo();
                Camera.getCameraInfo(selected,info);
                camera=Camera.open(selected);
                int rotation=activity.getWindowManager().getDefaultDisplay().getRotation();
                int degrees=rotation==Surface.ROTATION_90?90:rotation==Surface.ROTATION_180?180:rotation==Surface.ROTATION_270?270:0;
                boolean front=info.facing==Camera.CameraInfo.CAMERA_FACING_FRONT;
                int previewRotation=CameraPreviewGeometry.previewRotation(info.orientation,degrees,front);
                camera.setDisplayOrientation(previewRotation);
                CamcorderProfile profile=null;
                for(int quality:new int[]{CamcorderProfile.QUALITY_480P,CamcorderProfile.QUALITY_720P,CamcorderProfile.QUALITY_LOW}){
                    if(CamcorderProfile.hasProfile(selected,quality)){profile=CamcorderProfile.get(selected,quality);if(profile!=null)break;}
                }
                int width=640,height=480,fps=30;
                if(profile!=null){width=profile.videoFrameWidth;height=profile.videoFrameHeight;fps=profile.videoFrameRate;}
                else{
                    Camera.Parameters params=camera.getParameters();
                    java.util.List<Camera.Size> sizes=params.getSupportedVideoSizes();
                    if(sizes==null||sizes.isEmpty())sizes=params.getSupportedPreviewSizes();
                    Camera.Size best=null;
                    if(sizes!=null)for(Camera.Size size:sizes){
                        if(best==null||Math.abs((long)size.width*size.height-307200)<Math.abs((long)best.width*best.height-307200))best=size;
                    }
                    if(best==null)throw new IllegalStateException("camera resolution unavailable");
                    width=best.width;height=best.height;
                }
                Camera.Size previewSize=configurePreview(camera,width,height);
                preview.frame(previewSize==null?width:previewSize.width,previewSize==null?height:previewSize.height,previewRotation);
                camera.setPreviewDisplay(preview.getHolder());
                videoWidth=width;videoHeight=height;videoFps=fps;
                videoOrientation=CameraPreviewGeometry.recordingRotation(info.orientation,degrees,front);
                final Camera opened=camera;
                camera.setErrorCallback((error,source)->{if(source==camera&&"pending".equals(state))fail("error:camera");});
                camera.setOneShotPreviewCallback((data,source)->{
                    if(source!=camera||!"pending".equals(state)||!surfaceReady)return;
                    previewLive=true;start.setEnabled(true);
                    if(switchCamera!=null)switchCamera.setEnabled(frontCamera>=0&&backCamera>=0);
                    label.setText((front?"Фронтальная камера":"Основная камера")+" · Нажми «Начать запись»");
                });
                camera.startPreview();
                handler.postDelayed(()->{if(opened==camera&&"pending".equals(state)&&!previewLive)fail("error:camera");},5000);
        }catch(SecurityException e){fail("error:permission");}
        catch(Exception e){fail("error:camera");}
    }
    private static Camera.Size configurePreview(Camera camera,int width,int height){
        Camera.Parameters params=camera.getParameters();
        Camera.Size current=params.getPreviewSize();
        if(current!=null&&CameraPreviewGeometry.sameRatio(current.width,current.height,width,height))return current;
        Camera.Size preferred=params.getPreferredPreviewSizeForVideo(),best=null;
        long targetArea=preferred!=null?(long)preferred.width*preferred.height:(current!=null?(long)current.width*current.height:(long)width*height);
        java.util.List<Camera.Size> sizes=params.getSupportedPreviewSizes();
        if(sizes!=null)for(Camera.Size size:sizes){
            long area=(long)size.width*size.height;
            if(!CameraPreviewGeometry.sameRatio(size.width,size.height,width,height)||area>targetArea&&preferred!=null)continue;
            if(best==null||Math.abs(area-targetArea)<Math.abs((long)best.width*best.height-targetArea))best=size;
        }
        if(best!=null){
            try{params.setPreviewSize(best.width,best.height);camera.setParameters(params);}
            catch(RuntimeException ignored){}
        }
        return camera.getParameters().getPreviewSize();
    }
    private void finish(){
        if(!"recording".equals(state))return;
        state="finishing";
        boolean ok=false;
        try{recorder.stop();ok=true;}catch(RuntimeException ignored){}
        release();
        if(ok&&file!=null&&file.length()>0&&file.length()<=LIMIT){
            state="ready";closeDialog();
        }else fail("error:stop");
    }
    private void release(){
        handler.removeCallbacks(clock);
        MediaRecorder r=recorder;recorder=null;
        if(r!=null){try{r.reset();}catch(RuntimeException ignored){}try{r.release();}catch(RuntimeException ignored){}}
        releaseCamera();
    }
    private void releaseCamera(){
        previewLive=false;Camera c=camera;camera=null;
        if(c!=null){try{c.lock();}catch(RuntimeException ignored){}try{c.setPreviewCallback(null);c.setErrorCallback(null);}catch(RuntimeException ignored){}try{c.stopPreview();}catch(RuntimeException ignored){}try{c.release();}catch(RuntimeException ignored){}}
    }
    private void closeDialog(){
        Dialog d=dialog;dialog=null;
        if(d!=null){d.setOnDismissListener(null);try{d.dismiss();}catch(RuntimeException ignored){}}
        preview=null;start=null;stop=null;switchCamera=null;label=null;surfaceReady=false;previewLive=false;
    }
    private void deleteFile(){if(file!=null){file.delete();file=null;}}
    private void fail(String error){state=error;release();deleteFile();closeDialog();}
    private void cancel(){state="cancelled";release();deleteFile();closeDialog();}
    void clear(){id=null;cancel();state=null;kind=null;}
}

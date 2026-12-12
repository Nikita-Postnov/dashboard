package ru.npcore.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import org.json.JSONObject;

/** Explicitly started, time-limited fast notification session. Periodic jobs remain the fallback. */
public final class TelegramLiveService extends Service {
    private static final String CHANNEL="npcore-telegram-live";
    private static final String STOP="ru.npcore.app.TELEGRAM_LIVE_STOP";
    private static final int NOTICE=7224;
    private static final long SESSION_MS=60*60*1000L;
    private static volatile boolean running;
    private volatile boolean active;
    private volatile long deadline;
    private Thread worker;
    private final Handler handler=new Handler(Looper.getMainLooper());
    private final Runnable expire=()->finishSession();
    static boolean running(){return running;}
    static boolean start(Context c){
        if(!"ru.npcore.app".equals(c.getPackageName())||!TelegramNotifyJob.allowed(c)||
            !TelegramNotifyJob.enabled(c)||"none".equals(TelegramNotifyJob.previewMode(c)))return false;
        try{
            c.startForegroundService(new Intent(c,TelegramLiveService.class));
            return true;
        }catch(RuntimeException e){return false;}
    }
    static void stop(Context c){
        if(!"ru.npcore.app".equals(c.getPackageName()))return;
        try{c.stopService(new Intent(c,TelegramLiveService.class));}catch(RuntimeException ignored){}
    }
    @Override public IBinder onBind(Intent intent){return null;}
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        if(intent!=null&&STOP.equals(intent.getAction())){finishSession();return START_NOT_STICKY;}
        if(active)return START_NOT_STICKY;
        try{
            NotificationManager nm=getSystemService(NotificationManager.class);
            if(nm==null){stopSelf();return START_NOT_STICKY;}
            nm.createNotificationChannel(new NotificationChannel(CHANNEL,"NPCore — быстрая доставка",NotificationManager.IMPORTANCE_LOW));
            PendingIntent stop=PendingIntent.getService(this,7225,new Intent(this,TelegramLiveService.class).setAction(STOP),
                PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
            PendingIntent open=PendingIntent.getActivity(this,7226,new Intent(this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
            Notification notice=new Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle("NPCore · быстрая доставка").setContentText("Сеанс до 1 часа. Можно остановить в любой момент.")
                .setOngoing(true).setOnlyAlertOnce(true).setLocalOnly(true).setVisibility(Notification.VISIBILITY_SECRET)
                .setContentIntent(open).addAction(new Notification.Action.Builder(null,"Остановить",stop).build()).build();
            if(Build.VERSION.SDK_INT>=29)startForeground(NOTICE,notice,ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(NOTICE,notice);
        }catch(RuntimeException e){stopSelf();return START_NOT_STICKY;}
        if(!TelegramNotifyJob.allowed(this)||!TelegramNotifyJob.enabled(this)||"none".equals(TelegramNotifyJob.previewMode(this))){
            finishSession();return START_NOT_STICKY;
        }
        active=true;running=true;deadline=SystemClock.elapsedRealtime()+SESSION_MS;
        handler.postDelayed(expire,SESSION_MS);
        worker=new Thread(this::loop,"npcore-telegram-live");worker.start();
        return START_NOT_STICKY;
    }
    private boolean valid(){
        return active&&SystemClock.elapsedRealtime()<deadline&&TelegramNotifyJob.allowed(this)&&
            TelegramNotifyJob.enabled(this)&&!"none".equals(TelegramNotifyJob.previewMode(this));
    }
    private boolean same(JSONObject saved)throws Exception{
        return valid()&&saved!=null&&saved.toString().equals(String.valueOf(new Credentials(this).load()));
    }
    private void loop(){
        String revision=null;
        long lastRefresh=0,backoff=1000;
        try{
            JSONObject saved=new Credentials(this).load();
            if(saved==null)return;
            String origin=saved.getString("origin"),token=saved.getString("token");
            boolean dirty=true;
            while(same(saved)){
                try{
                    JSONObject result=(JSONObject)Api.request(origin,"telegram/notification-watch",token,
                        new JSONObject().put("since",revision==null?JSONObject.NULL:revision));
                    if(!same(saved)||!result.getBoolean("enabled"))break;
                    String next=result.getString("revision");
                    if(!next.matches("[a-f0-9]{32}"))throw new IllegalArgumentException();
                    dirty|=!next.equals(revision);
                    revision=next;
                    long now=SystemClock.elapsedRealtime();
                    if((dirty&&now-lastRefresh>=5000)||now-lastRefresh>=60000){
                        if(TelegramNotifyJob.refresh(this,()->{
                            try{return same(saved);}catch(Exception e){return false;}
                        })){lastRefresh=SystemClock.elapsedRealtime();dirty=false;}
                    }
                    backoff=1000;
                    Thread.sleep(dirty?2000:500);
                }catch(Api.HttpError e){
                    if(e.status==401||e.status==403){if(same(saved))TelegramNotifyJob.disable(this);break;}
                    Thread.sleep(backoff);backoff=Math.min(30000,backoff*2);
                }catch(InterruptedException e){break;}
                catch(Exception e){Thread.sleep(backoff);backoff=Math.min(30000,backoff*2);}
            }
        }catch(Exception ignored){}
        finally{handler.post(()->{if(active)finishSession();});}
    }
    private void finishSession(){
        active=false;running=false;handler.removeCallbacks(expire);
        if(worker!=null){worker.interrupt();worker=null;}
        stopForeground(STOP_FOREGROUND_REMOVE);stopSelf();
    }
    @Override public void onTimeout(int startId,int fgsType){finishSession();}
    @Override public void onDestroy(){
        active=false;running=false;handler.removeCallbacksAndMessages(null);
        if(worker!=null){worker.interrupt();worker=null;}
        stopForeground(STOP_FOREGROUND_REMOVE);super.onDestroy();
    }
}

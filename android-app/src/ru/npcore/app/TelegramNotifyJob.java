package ru.npcore.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.concurrent.TimeUnit;

/** Periodic opt-in notifications; never persist message text or chat titles in app storage. */
public final class TelegramNotifyJob extends JobService {
    private static final int PERIODIC = 7221, IMMEDIATE = 7222, NOTICE = 7223;
    private static final String CHANNEL = "npcore-telegram";
    private static final java.util.concurrent.atomic.AtomicBoolean FETCHING=new java.util.concurrent.atomic.AtomicBoolean();
    private static long settingsEpoch;
    private final java.util.concurrent.ConcurrentHashMap<JobParameters,Boolean> running = new java.util.concurrent.ConcurrentHashMap<>();
    static boolean allowed(Context c) {
        try {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            return ("ru.npcore.app".equals(c.getPackageName()) || "ru.npcore.user".equals(c.getPackageName())) &&
                c.checkSelfPermission("android.permission.ACCESS_NETWORK_STATE") == PackageManager.PERMISSION_GRANTED &&
                (Build.VERSION.SDK_INT < 33 || c.checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED)
                && nm != null && nm.areNotificationsEnabled();
        } catch (RuntimeException e) {
            return false;
        }
    }
    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("telegram-notify", Context.MODE_PRIVATE);
    }
    static String previewMode(Context c) {
        if("ru.npcore.user".equals(c.getPackageName()))return "hidden";
        try {
            String mode = c.getSharedPreferences("npcore_native_privacy_v1", Context.MODE_PRIVATE).getString("notification_preview", "hidden");
            return "full".equals(mode) || "sender".equals(mode) || "none".equals(mode) ? mode : "hidden";
        } catch (RuntimeException e) { return "hidden"; }
    }
    static synchronized boolean setPreviewMode(Context c, String mode) {
        if (!"ru.npcore.app".equals(c.getPackageName()) ||
            !("hidden".equals(mode) || "sender".equals(mode) || "full".equals(mode) || "none".equals(mode))) return false;
        try {
            if (!c.getSharedPreferences("npcore_native_privacy_v1", Context.MODE_PRIVATE).edit().putString("notification_preview",mode).commit()) return false;
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            settingsEpoch++;
            if (nm != null) nm.cancel(NOTICE);
            if ("none".equals(mode)) TelegramLiveService.stop(c); else immediate(c);
            return true;
        } catch (RuntimeException e) { warn(e); return false; }
    }
    private static void warn(RuntimeException e) {
        android.util.Log.w("NPCoreTelegramNotify", "Scheduler unavailable: " + e.getClass().getSimpleName());
    }
    static boolean enabled(Context c) {
        try { return prefs(c).getBoolean("enabled", false); }
        catch (RuntimeException e) { warn(e); return false; }
    }
    static void restore(Context c) {
        if (enabled(c)) enable(c);
    }
    static synchronized boolean enable(Context c) {
        if (!allowed(c)) return false;
        try {
            JobScheduler js = c.getSystemService(JobScheduler.class);
            if (js == null) return false;
            JobInfo job = new JobInfo.Builder(PERIODIC, new ComponentName(c, TelegramNotifyJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(TimeUnit.MINUTES.toMillis(15)).build();
            if (js.getPendingJob(PERIODIC) == null && js.schedule(job) != JobScheduler.RESULT_SUCCESS) {
                disable(c); return false;
            }
            if (!enabled(c) && !prefs(c).edit().clear().putBoolean("enabled", true).commit()) {
                disable(c); return false;
            }
            immediate(c);
            return true;
        } catch (RuntimeException e) {
            warn(e);
            disable(c);
            return false;
        }
    }
    static void immediate(Context c) {
        if (!allowed(c) || !enabled(c) || "none".equals(previewMode(c))) return;
        try {
            JobScheduler js = c.getSystemService(JobScheduler.class);
            if (js == null || js.getPendingJob(IMMEDIATE) != null) return;
            js.schedule(new JobInfo.Builder(IMMEDIATE, new ComponentName(c, TelegramNotifyJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build());
        } catch (RuntimeException e) { warn(e); }
    }
    static synchronized void disable(Context c) {
        settingsEpoch++;
        if("ru.npcore.app".equals(c.getPackageName()))TelegramLiveService.stop(c);
        try { prefs(c).edit().clear().commit(); }
        catch (RuntimeException e) { warn(e); }
        try {
            JobScheduler js = c.getSystemService(JobScheduler.class);
            if (js != null) { js.cancel(PERIODIC); js.cancel(IMMEDIATE); }
        } catch (RuntimeException e) { warn(e); }
        try {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm != null) nm.cancel(NOTICE);
        } catch (RuntimeException e) { warn(e); }
    }
    @Override public boolean onStartJob(JobParameters params) {
        final String preview = previewMode(this);
        if (!enabled(this) || !allowed(this) || "none".equals(preview)) return false;
        running.put(params, Boolean.TRUE);
        new Thread(() -> {
            boolean retry = false;
            try {
                retry = !refresh(this, () -> running.containsKey(params));
            } catch(Api.HttpError e) {
                if(e.status==401||e.status==403){if(running.containsKey(params))disable(this);}else retry=true;
            } catch(Exception e){retry=true;}
            if (running.remove(params) != null) {
                try { jobFinished(params, retry && enabled(this)); }
                catch (RuntimeException e) { warn(e); }
            }
        }, "npcore-telegram-notify").start();
        return true;
    }
    @Override public boolean onStopJob(JobParameters params) { running.remove(params); return enabled(this); }
    static boolean refresh(Context c, java.util.function.BooleanSupplier valid) throws Exception {
        if(!valid.getAsBoolean()||!enabled(c)||!allowed(c)||"none".equals(previewMode(c)))return true;
        if(!FETCHING.compareAndSet(false,true))return false;
        try{
            final String preview;
            final long ticket;
            synchronized(TelegramNotifyJob.class){preview=previewMode(c);ticket=settingsEpoch;}
            JSONObject saved=new Credentials(c).load();
            if(saved==null){if(valid.getAsBoolean())disable(c);return true;}
            JSONObject result;
            try{
                result=(JSONObject)Api.request(saved.getString("origin"),"ru.npcore.user".equals(c.getPackageName())?"user-telegram/notification-status":"telegram/notification-status",saved.getString("token"),null,preview);
            }catch(Api.HttpError e){
                synchronized(TelegramNotifyJob.class){
                    if(!valid.getAsBoolean()||ticket!=settingsEpoch||!saved.toString().equals(String.valueOf(new Credentials(c).load())))return true;
                }
                throw e;
            }
            synchronized(TelegramNotifyJob.class){
                if(valid.getAsBoolean()&&ticket==settingsEpoch&&enabled(c)&&allowed(c)&&preview.equals(previewMode(c))&&saved.toString().equals(String.valueOf(new Credentials(c).load())))process(c,result,preview,saved);
            }
            return true;
        }finally{FETCHING.set(false);}
    }
    private static PendingIntent actionIntent(Context c,String peer,String operation,int code,String tag){
        Intent intent=new Intent(c,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if(peer!=null)intent.setAction(NativeIntake.QUICK)
            .setData(android.net.Uri.parse("npcore://quick/chat/"+peer+"/"+operation))
            .putExtra(NativeIntake.NOTICE_ACCOUNT,tag);
        else intent.setAction(NativeIntake.QUICK).setData(android.net.Uri.parse("npcore://quick/chats"));
        return PendingIntent.getActivity(c,code,intent,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_CANCEL_CURRENT);
    }
    private static PendingIntent topicIntent(Context c,String peer,int topic,int message,String operation,int code,String tag){
        Intent intent=new Intent(c,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP);
        intent.setAction(NativeIntake.QUICK)
            .setData(android.net.Uri.parse("npcore://quick/chat_topic/"+peer+"/"+topic+"/"+message+"/"+operation))
            .putExtra(NativeIntake.NOTICE_ACCOUNT,tag);
        return PendingIntent.getActivity(c,code,intent,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_CANCEL_CURRENT);
    }
    private static void process(Context c,JSONObject result, String preview, JSONObject saved) throws Exception {
        JSONArray chats = result.getJSONArray("chats");
        SharedPreferences p = prefs(c);
        JSONObject previous = new JSONObject(p.getString("seen", "{}"));
        JSONObject next = new JSONObject();
        int unread = 0;
        int changed = 0;
        JSONObject latest = null;
        for (int i=0; i<chats.length(); i++) {
            JSONObject item = chats.getJSONObject(i);
            String peer = item.getString("peer_id");
            long last = item.getLong("last_id");
            int count = item.getInt("unread");
            if (!peer.matches("-?[1-9][0-9]{0,18}") || last < 0 || count < 0) continue;
            next.put(peer, last);
            if (count > 0) {
                unread += Math.min(count, 100000);
                if (previous.has(peer) && last > previous.optLong(peer) && !item.optBoolean("topic_muted",false)) { changed++; latest = item; }
            }
        }
        if (!p.edit().putString("seen", next.toString()).commit()) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (unread == 0) { nm.cancel(NOTICE); return; }
        if (changed == 0) return;
        String title = "NPCore", text = "Новые сообщения Telegram";
        if (changed == 1 && latest != null && ("sender".equals(preview) || "full".equals(preview))) {
            String name = latest.optString("title", "");
            if (!name.isEmpty() && name.length() <= 256) title = name;
            if ("full".equals(preview)) {
                String body = latest.optString("text", "");
                if (!body.isEmpty() && body.length() <= 512) text = body;
            }
        }
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Telegram — выбранные чаты",
            NotificationManager.IMPORTANCE_DEFAULT));
        String selectedPeer=changed==1&&latest!=null?latest.optString("peer_id",""):"";
        boolean specific=selectedPeer.matches("-?[1-9][0-9]{0,18}");
        String tag=NativeIntake.accountTag(saved);
        boolean forum=specific&&latest.optBoolean("forum",false);
        int topic=forum?latest.optInt("topic_id",0):0;
        long message=forum?latest.optLong("last_id",0):0;
        boolean exact=forum&&topic>0&&message>0&&message<=Integer.MAX_VALUE;
        PendingIntent open = exact?topicIntent(c,selectedPeer,topic,(int)message,"open",0,tag):
            actionIntent(c,specific?selectedPeer:null,"open",0,tag);
        Notification.Builder builder = new Notification.Builder(c, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle(title).setContentText(text)
            .setLocalOnly(true)
            .setVisibility(Notification.VISIBILITY_SECRET).setContentIntent(open)
            .setNumber(Math.min(unread,9999))
            .setAutoCancel(true).setOnlyAlertOnce(false);
        if(exact){
            builder.addAction(new Notification.Action.Builder((android.graphics.drawable.Icon)null,"Ответить",topicIntent(c,selectedPeer,topic,(int)message,"reply",1,tag)).build());
            builder.addAction(new Notification.Action.Builder((android.graphics.drawable.Icon)null,"Прочитано",topicIntent(c,selectedPeer,topic,(int)message,"read",2,tag)).build());
            builder.addAction(new Notification.Action.Builder((android.graphics.drawable.Icon)null,"Без звука",topicIntent(c,selectedPeer,topic,(int)message,"mute",3,tag)).build());
        }else if(specific&&!forum){
            builder.addAction(new Notification.Action.Builder((android.graphics.drawable.Icon)null,"Ответить",actionIntent(c,selectedPeer,"reply",1,tag)).build());
            builder.addAction(new Notification.Action.Builder((android.graphics.drawable.Icon)null,"Прочитано",actionIntent(c,selectedPeer,"read",2,tag)).build());
            builder.addAction(new Notification.Action.Builder((android.graphics.drawable.Icon)null,"Без звука",actionIntent(c,selectedPeer,"mute",3,tag)).build());
        }
        Notification note=builder.build();
        nm.notify(NOTICE, note);
    }
}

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

/** Periodic, opt-in, generic notifications; never persist message text or chat titles. */
public final class TelegramNotifyJob extends JobService {
    private static final int PERIODIC = 7221, IMMEDIATE = 7222, NOTICE = 7223;
    private static final String CHANNEL = "npcore-telegram";
    private final java.util.concurrent.ConcurrentHashMap<JobParameters,Boolean> running = new java.util.concurrent.ConcurrentHashMap<>();
    static boolean allowed(Context c) {
        return "ru.npcore.app".equals(c.getPackageName()) &&
            (Build.VERSION.SDK_INT < 33 || c.checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED)
            && c.getSystemService(NotificationManager.class).areNotificationsEnabled();
    }
    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("telegram-notify", Context.MODE_PRIVATE);
    }
    static boolean enabled(Context c) { return prefs(c).getBoolean("enabled", false); }
    static synchronized boolean enable(Context c) {
        if (!allowed(c)) return false;
        JobScheduler js = c.getSystemService(JobScheduler.class);
        if (!enabled(c)) prefs(c).edit().clear().putBoolean("enabled", true).commit();
        JobInfo job = new JobInfo.Builder(PERIODIC, new ComponentName(c, TelegramNotifyJob.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPeriodic(TimeUnit.MINUTES.toMillis(15)).build();
        if (js.schedule(job) != JobScheduler.RESULT_SUCCESS) { disable(c); return false; }
        immediate(c);
        return true;
    }
    static void immediate(Context c) {
        if (!allowed(c) || !enabled(c)) return;
        JobScheduler js = c.getSystemService(JobScheduler.class);
        if (js.getPendingJob(IMMEDIATE) != null) return;
        js.schedule(new JobInfo.Builder(IMMEDIATE, new ComponentName(c, TelegramNotifyJob.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build());
    }
    static synchronized void disable(Context c) {
        prefs(c).edit().clear().commit();
        JobScheduler js = c.getSystemService(JobScheduler.class);
        js.cancel(PERIODIC); js.cancel(IMMEDIATE);
        c.getSystemService(NotificationManager.class).cancel(NOTICE);
    }
    @Override public boolean onStartJob(JobParameters params) {
        if (!enabled(this) || !allowed(this)) return false;
        running.put(params, Boolean.TRUE);
        new Thread(() -> {
            boolean retry = false;
            try {
                JSONObject saved = new Credentials(this).load();
                if (saved == null) { disable(this); }
                else {
                    JSONObject result = (JSONObject) Api.request(saved.getString("origin"),
                        "telegram/notification-status", saved.getString("token"), null);
                    synchronized (TelegramNotifyJob.class) {
                        if (running.containsKey(params) && enabled(this) && allowed(this) && saved.toString().equals(String.valueOf(new Credentials(this).load()))) process(result);
                    }
                }
            } catch (Api.HttpError e) {
                if (e.status == 401 || e.status == 403) disable(this); else retry = true;
            } catch (Exception e) { retry = true; }
            if (running.remove(params) != null) jobFinished(params, retry && enabled(this));
        }, "npcore-telegram-notify").start();
        return true;
    }
    @Override public boolean onStopJob(JobParameters params) { running.remove(params); return enabled(this); }
    private void process(JSONObject result) throws Exception {
        JSONArray chats = result.getJSONArray("chats");
        SharedPreferences p = prefs(this);
        JSONObject previous = new JSONObject(p.getString("seen", "{}"));
        JSONObject next = new JSONObject();
        int unread = 0;
        boolean changed = false;
        for (int i=0; i<chats.length(); i++) {
            JSONObject item = chats.getJSONObject(i);
            String peer = item.getString("peer_id");
            long last = item.getLong("last_id");
            int count = item.getInt("unread");
            if (!peer.matches("-?[1-9][0-9]{0,18}") || last < 0 || count < 0) continue;
            next.put(peer, last);
            if (count > 0) {
                unread += Math.min(count, 100000);
                if (previous.has(peer) && last > previous.optLong(peer)) changed = true;
            }
        }
        if (!p.edit().putString("seen", next.toString()).commit()) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (unread == 0) { nm.cancel(NOTICE); return; }
        if (!changed) return;
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Telegram — выбранные чаты",
            NotificationManager.IMPORTANCE_DEFAULT));
        Intent launch = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent open = PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification note = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("NPCore").setContentText("Новые сообщения Telegram")
            .setVisibility(Notification.VISIBILITY_SECRET).setContentIntent(open)
            .setAutoCancel(true).setOnlyAlertOnce(false).build();
        nm.notify(NOTICE, note);
    }
}

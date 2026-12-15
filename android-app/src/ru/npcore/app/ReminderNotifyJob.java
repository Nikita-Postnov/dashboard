package ru.npcore.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.KeyguardManager;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.PersistableBundle;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.Iterator;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

public final class ReminderNotifyJob extends JobService {
    private static final int PERIODIC=7240, IMMEDIATE=7241, NOTICE=7242, ACTION_MIN=7400, ACTION_MAX=7499;
    private static final String CHANNEL="npcore-reminders", PREFIX="npcore-reminder-", ACTION="ru.npcore.app.REMINDER_DONE";
    private static final String[] KEYS={"id","scheduled","message","revision"};
    private static long epoch;
    private static final java.util.concurrent.atomic.AtomicBoolean FETCHING=new java.util.concurrent.atomic.AtomicBoolean();
    private final ConcurrentHashMap<JobParameters,Boolean> running=new ConcurrentHashMap<>();
    private static SharedPreferences prefs(Context c){return c.getSharedPreferences("reminder-notify",Context.MODE_PRIVATE);}
    static boolean enabled(Context c){return prefs(c).getBoolean("enabled",false);}
    private static boolean locked(Context c){return c.getSharedPreferences("npcore_native_privacy_v1",Context.MODE_PRIVATE).getBoolean("lock",false);}
    private static boolean deviceLocked(Context c){KeyguardManager k=c.getSystemService(KeyguardManager.class);return k==null||k.isDeviceLocked();}
    private static boolean allowed(Context c){return enabled(c)&&TelegramNotifyJob.allowed(c);}
    static void restore(Context c){if(enabled(c))enable(c);}
    static synchronized boolean enable(Context c){
        if(!TelegramNotifyJob.allowed(c))return false;
        try{
            JobScheduler js=c.getSystemService(JobScheduler.class);
            if(js==null)return false;
            if(js.getPendingJob(PERIODIC)==null&&js.schedule(new JobInfo.Builder(PERIODIC,new ComponentName(c,ReminderNotifyJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(TimeUnit.MINUTES.toMillis(15)).build())!=JobScheduler.RESULT_SUCCESS)return false;
            if(!prefs(c).edit().putBoolean("enabled",true).commit()){js.cancel(PERIODIC);return false;}
            immediate(c);
            return true;
        }catch(RuntimeException e){return false;}
    }
    static void immediate(Context c){
        try{
            if(!allowed(c))return;
            JobScheduler js=c.getSystemService(JobScheduler.class);
            if(js!=null&&js.getPendingJob(IMMEDIATE)==null)js.schedule(new JobInfo.Builder(IMMEDIATE,new ComponentName(c,ReminderNotifyJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build());
        }catch(RuntimeException ignored){}
    }
    private static void clearNotices(Context c){
        NotificationManager nm=c.getSystemService(NotificationManager.class);
        try{if(nm!=null)for(android.service.notification.StatusBarNotification n:nm.getActiveNotifications())
            if(n.getId()==NOTICE&&n.getTag()!=null&&n.getTag().startsWith(PREFIX))nm.cancel(n.getTag(),NOTICE);}catch(RuntimeException ignored){}
    }
    static synchronized void disable(Context c){
        epoch++;
        try{prefs(c).edit().clear().commit();}catch(RuntimeException ignored){}
        try{JobScheduler js=c.getSystemService(JobScheduler.class);
        if(js!=null)for(JobInfo j:js.getAllPendingJobs())
            if(j.getId()==PERIODIC||j.getId()==IMMEDIATE||j.getId()>=ACTION_MIN&&j.getId()<=ACTION_MAX)js.cancel(j.getId());}catch(RuntimeException ignored){}
        clearNotices(c);
    }
    static synchronized void privacyChanged(Context c){
        epoch++;
        clearNotices(c);
        prefs(c).edit().remove("seen").commit();
        immediate(c);
    }
    private static JSONObject identity(JSONObject source)throws Exception{
        JSONObject out=new JSONObject();
        for(String k:KEYS){
            Object v=source.get(k);
            if(!(v instanceof Integer)&&!(v instanceof Long))throw new IllegalArgumentException();
            long n=((Number)v).longValue();
            if(n<=0||n>9007199254740991L)throw new IllegalArgumentException();
            out.put(k,n);
        }
        return out;
    }
    private static JSONObject fromUri(Uri uri)throws Exception{
        if(uri==null||!"npcore".equals(uri.getScheme())||!"quick".equals(uri.getAuthority())||uri.getQuery()!=null||uri.getFragment()!=null)throw new IllegalArgumentException();
        List<String> p=uri.getPathSegments();
        if(p.size()!=6||!"reminder_notice".equals(p.get(0)))throw new IllegalArgumentException();
        JSONObject out=new JSONObject();
        for(int i=0;i<KEYS.length;i++){
            String v=p.get(i+1);
            if(!v.matches("[1-9][0-9]{0,15}"))throw new IllegalArgumentException();
            out.put(KEYS[i],Long.parseLong(v));
        }
        return identity(out);
    }
    static JSONObject intake(Uri uri)throws Exception{return fromUri(uri);}
    private static String key(JSONObject item)throws Exception{
        return item.getLong("id")+"-"+item.getLong("scheduled")+"-"+item.getLong("message")+"-"+item.getLong("revision");
    }
    private static Uri uri(JSONObject item,String op)throws Exception{
        return Uri.parse("npcore://quick/reminder_notice/"+item.getLong("id")+"/"+item.getLong("scheduled")+"/"+item.getLong("message")+"/"+item.getLong("revision")+"/"+op);
    }
    private static PendingIntent intent(Context c,JSONObject item,String op,String account,boolean gated)throws Exception{
        Intent i;
        if("done".equals(op)&&!gated){
            i=new Intent(c,ActionReceiver.class).setAction(ACTION).setData(uri(item,op)).putExtra(NativeIntake.NOTICE_ACCOUNT,account);
            return PendingIntent.getBroadcast(c,0,i,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_CANCEL_CURRENT);
        }
        i=new Intent(c,MainActivity.class).setAction(NativeIntake.QUICK).setData(uri(item,op))
            .putExtra(NativeIntake.NOTICE_ACCOUNT,account).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c,0,i,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_CANCEL_CURRENT);
    }
    private static String account(Context c)throws Exception{
        JSONObject saved=new Credentials(c).load();
        return saved==null?"":NativeIntake.accountTag(saved);
    }
    private static void toast(Context c,String text){
        new android.os.Handler(android.os.Looper.getMainLooper()).post(()->Toast.makeText(c,text,Toast.LENGTH_SHORT).show());
    }
    public static final class ActionReceiver extends BroadcastReceiver{
        @Override public void onReceive(Context c,Intent i){
            if(i==null||!ACTION.equals(i.getAction())||!allowed(c))return;
            try{
                JSONObject item=fromUri(i.getData());
                String tag=i.getStringExtra(NativeIntake.NOTICE_ACCOUNT);
                if(!"done".equals(i.getData().getLastPathSegment())||tag==null||!tag.equals(account(c)))return;
                if(locked(c)||deviceLocked(c)){toast(c,"Открой напоминание и разблокируй NPCore.");return;}
                if(!queue(c,item,tag))toast(c,"Не удалось начать выполнение. Повтори действие.");
            }catch(Exception e){toast(c,"Не удалось выполнить напоминание.");}
        }
    }
    private static synchronized boolean queue(Context c,JSONObject item,String tag)throws Exception{
        JobScheduler js=c.getSystemService(JobScheduler.class);
        if(js==null)return false;
        String value=item.toString();
        for(JobInfo j:js.getAllPendingJobs())if(j.getId()>=ACTION_MIN&&j.getId()<=ACTION_MAX
            &&value.equals(j.getExtras().getString("occurrence"))&&tag.equals(j.getExtras().getString("account")))return true;
        for(int id=ACTION_MIN;id<=ACTION_MAX;id++)if(js.getPendingJob(id)==null){
            PersistableBundle extras=new PersistableBundle();
            extras.putString("occurrence",value);extras.putString("account",tag);
            return js.schedule(new JobInfo.Builder(id,new ComponentName(c,ReminderNotifyJob.class)).setExtras(extras)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setOverrideDeadline(1000).build())==JobScheduler.RESULT_SUCCESS;
        }
        return false;
    }
    @Override public boolean onStartJob(JobParameters p){
        if(!allowed(this))return false;
        final boolean action=p.getJobId()>=ACTION_MIN&&p.getJobId()<=ACTION_MAX;
        if(!action&&!FETCHING.compareAndSet(false,true))return false;
        final long ticket;
        synchronized(ReminderNotifyJob.class){ticket=epoch;}
        running.put(p,Boolean.TRUE);
        new Thread(()->{
            boolean retry=false;
            JSONObject saved=null;
            try{
                saved=new Credentials(this).load();
                if(saved==null){synchronized(ReminderNotifyJob.class){if(ticket==epoch)disable(this);}return;}
                String tag=NativeIntake.accountTag(saved);
                if(action){
                    if(!tag.equals(p.getExtras().getString("account"))||locked(this)||deviceLocked(this)||!valid(p,ticket,tag))return;
                    JSONObject item=identity(new JSONObject(p.getExtras().getString("occurrence")));
                    try{
                        JSONObject result=(JSONObject)Api.request(saved.getString("origin"),"reminder-notice-done",saved.getString("token"),item);
                        if(!result.optBoolean("ok"))throw new IllegalStateException();
                        if(valid(p,ticket,tag)){
                            getSystemService(NotificationManager.class).cancel(PREFIX+key(item),NOTICE);
                            toast(this,"Напоминание выполнено");
                            TodayWidget.refresh(this);immediate(this);
                        }
                    }catch(Api.HttpError e){
                        if(e.status==409&&valid(p,ticket,tag)){
                            getSystemService(NotificationManager.class).cancel(PREFIX+key(item),NOTICE);
                            toast(this,"Напоминание изменилось или уже выполнено");immediate(this);
                        }else throw e;
                    }
                }else{
                    JSONObject result=(JSONObject)Api.request(saved.getString("origin"),"reminder-notices",saved.getString("token"),null);
                    synchronized(ReminderNotifyJob.class){if(valid(p,ticket,tag))publish(this,result,tag);}
                }
            }catch(Api.HttpError e){
                try{synchronized(ReminderNotifyJob.class){
                    if(saved!=null&&valid(p,ticket,NativeIntake.accountTag(saved))){
                        if(e.status==401||e.status==403)disable(this);
                        else if(action)toast(this,"Не удалось подтвердить. Повтори действие.");else retry=true;
                    }
                }}catch(Exception ignored){}
            }catch(Exception e){
                if(action)toast(this,"Нет подтверждения сервера. Проверь связь и повтори действие.");else retry=true;
            }finally{
                if(!action)FETCHING.set(false);
                if(running.remove(p)!=null)try{jobFinished(p,retry&&!action&&enabled(this));}catch(RuntimeException ignored){}
            }
        },"npcore-reminder-notify").start();
        return true;
    }
    private boolean valid(JobParameters p,long ticket,String tag)throws Exception{
        synchronized(ReminderNotifyJob.class){return running.containsKey(p)&&ticket==epoch&&allowed(this)&&tag.equals(account(this));}
    }
    @Override public boolean onStopJob(JobParameters p){running.remove(p);return p.getJobId()<ACTION_MIN&&enabled(this);}
    private static void publish(Context c,JSONObject result,String tag)throws Exception{
        JSONArray items=result.getJSONArray("items");
        JSONObject previous=new JSONObject(prefs(c).getString("seen","{}")),next=new JSONObject();
        NotificationManager nm=c.getSystemService(NotificationManager.class);
        if(nm==null)return;
        boolean hide=locked(c)||"ru.npcore.user".equals(c.getPackageName());
        nm.createNotificationChannel(new NotificationChannel(CHANNEL,"Напоминания NPCore",NotificationManager.IMPORTANCE_DEFAULT));
        for(int i=0;i<items.length();i++){
            JSONObject row=items.getJSONObject(i),item=identity(row);
            String rid=Long.toString(item.getLong("id")),k=key(item);
            next.put(rid,k);
            if(k.equals(previous.optString(rid)))continue;
            String old=previous.optString(rid);
            if(!old.isEmpty())nm.cancel(PREFIX+old,NOTICE);
            String body=hide?"Открой NPCore, чтобы увидеть напоминание":row.optString("text","").trim();
            if(body.isEmpty())body="Напоминание с вложением";
            PendingIntent open=intent(c,item,"open",tag,true);
            Notification.Action.Builder done=new Notification.Action.Builder((android.graphics.drawable.Icon)null,"Выполнено",intent(c,item,"done",tag,locked(c)));
            if(Build.VERSION.SDK_INT>=31)done.setAuthenticationRequired(true);
            Notification.Builder b=new Notification.Builder(c,CHANNEL).setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle("Напоминание NPCore").setContentText(body).setStyle(new Notification.BigTextStyle().bigText(body))
                .setVisibility(Notification.VISIBILITY_SECRET).setLocalOnly(true).setAutoCancel(false).setContentIntent(open)
                .addAction(done.build()).addAction(new Notification.Action.Builder((android.graphics.drawable.Icon)null,"Открыть",open).build());
            nm.notify(PREFIX+k,NOTICE,b.build());
        }
        for(Iterator<String> it=previous.keys();it.hasNext();){
            String rid=it.next(),old=previous.optString(rid);
            if(!next.has(rid)&&!old.isEmpty())nm.cancel(PREFIX+old,NOTICE);
        }
        prefs(c).edit().putString("seen",next.toString()).commit();
    }
}

package ru.npcore.app;

import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.widget.RemoteViews;
import org.json.JSONObject;

public final class TodayWidget extends AppWidgetProvider {
    private static final String OWNER="ru.npcore.app";
    private static final String REFRESH="ru.npcore.app.WIDGET_REFRESH";
    private static final int JOB=7230;
    private static long epoch;
    private static SharedPreferences prefs(Context c){return c.getSharedPreferences("npcore_native_privacy_v1",Context.MODE_PRIVATE);}
    static boolean enabled(Context c){try{return OWNER.equals(c.getPackageName())&&prefs(c).getBoolean("widget_counts",false);}catch(RuntimeException e){return false;}}
    static boolean allowed(Context c){try{return enabled(c)&&!prefs(c).getBoolean("lock",false);}catch(RuntimeException e){return false;}}
    private static int[] ids(Context c){try{AppWidgetManager m=AppWidgetManager.getInstance(c);return m==null?new int[0]:m.getAppWidgetIds(new ComponentName(c,TodayWidget.class));}catch(RuntimeException e){return new int[0];}}
    static synchronized boolean setEnabled(Context c,boolean value){
        try{if(!OWNER.equals(c.getPackageName())||!prefs(c).edit().putBoolean("widget_counts",value).commit())return false;clear(c);refresh(c);return true;}catch(RuntimeException e){return false;}
    }
    private static PendingIntent launch(Context c,String mode,int code){
        Intent i=new Intent(c,MainActivity.class).setAction(NativeIntake.QUICK)
            .setData(Uri.parse("npcore://quick/"+mode)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c,code,i,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
    }
    private static void render(Context c,String tasks,String reminders,String status){
        int[] widgets=ids(c);if(widgets.length==0)return;
        RemoteViews v=new RemoteViews(c.getPackageName(),R.layout.npcore_today_widget);
        v.setTextViewText(R.id.widget_tasks,tasks);
        v.setTextViewText(R.id.widget_reminders,reminders);
        v.setTextViewText(R.id.widget_status,status);
        v.setOnClickPendingIntent(R.id.widget_title,launch(c,"today",7231));
        v.setOnClickPendingIntent(R.id.widget_tasks,launch(c,"today",7232));
        v.setOnClickPendingIntent(R.id.widget_reminders,launch(c,"today",7233));
        v.setOnClickPendingIntent(R.id.widget_add,launch(c,"todo",7234));
        Intent update=new Intent(c,TodayWidget.class).setAction(REFRESH);
        v.setOnClickPendingIntent(R.id.widget_refresh,PendingIntent.getBroadcast(c,7235,update,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT));
        try{AppWidgetManager.getInstance(c).updateAppWidget(widgets,v);}catch(RuntimeException ignored){}
    }
    static synchronized void clear(Context c){
        if(!OWNER.equals(c.getPackageName()))return;
        epoch++;
        try{JobScheduler js=c.getSystemService(JobScheduler.class);if(js!=null)js.cancel(JOB);}catch(RuntimeException ignored){}
        try{render(c,"—","—",prefs(c).getBoolean("lock",false)?"Скрыто: блокировка NPCore":enabled(c)?"Нет актуальных данных":"Включи счётчики в настройках NPCore");}catch(RuntimeException ignored){}
    }
    static synchronized void refresh(Context c){
        if(!OWNER.equals(c.getPackageName())||ids(c).length==0)return;
        if(!allowed(c)){clear(c);return;}
        try{
            JobScheduler js=c.getSystemService(JobScheduler.class);
            if(js==null){render(c,"—","—","Обновление недоступно");return;}
            if(js.getPendingJob(JOB)!=null)return;
            JobInfo job=new JobInfo.Builder(JOB,new ComponentName(c,RefreshJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setOverrideDeadline(60000).build();
            if(js.schedule(job)!=JobScheduler.RESULT_SUCCESS)render(c,"—","—","Обновление недоступно");
        }catch(RuntimeException e){render(c,"—","—","Обновление недоступно");}
    }
    @Override public void onUpdate(Context c,AppWidgetManager manager,int[] widgetIds){
        if(!OWNER.equals(c.getPackageName()))return;
        synchronized(TodayWidget.class){render(c,"—","—",allowed(c)?"Обновление…":"Данные скрыты");refresh(c);}
    }
    @Override public void onReceive(Context c,Intent intent){
        if(REFRESH.equals(intent.getAction())){synchronized(TodayWidget.class){render(c,"—","—","Обновление…");refresh(c);}return;}
        super.onReceive(c,intent);
    }
    @Override public void onDisabled(Context c){clear(c);}
    public static final class RefreshJob extends JobService {
        private final java.util.concurrent.ConcurrentHashMap<JobParameters,Boolean> running=new java.util.concurrent.ConcurrentHashMap<>();
        @Override public boolean onStartJob(JobParameters params){
            if(!allowed(this))return false;
            final long ticket;
            synchronized(TodayWidget.class){ticket=epoch;}
            running.put(params,Boolean.TRUE);
            new Thread(()->{
                JSONObject saved=null,result=null;
                boolean denied=false;
                try{
                    saved=new Credentials(this).load();
                    if(saved!=null)result=(JSONObject)Api.request(saved.getString("origin"),"widget-summary",saved.getString("token"),null);
                }catch(Api.HttpError e){denied=e.status==401||e.status==403;}
                catch(Exception ignored){}
                synchronized(TodayWidget.class){
                    if(running.containsKey(params)&&ticket==epoch&&allowed(this)){
                        try{
                            JSONObject current=new Credentials(this).load();
                            if(saved==null||current==null||denied)render(this,"—","—","Подключи NPCore");
                            else if(saved.toString().equals(current.toString())){
                                if(result==null)render(this,"—","—","Нет связи");
                                else {
                                    int tasks=result.getInt("tasks"),reminders=result.getInt("reminders");
                                    if(tasks<0||reminders<0)throw new IllegalArgumentException();
                                    String updated=new java.text.SimpleDateFormat("HH:mm",java.util.Locale.getDefault()).format(new java.util.Date(result.getLong("updated")*1000L));
                                    render(this,String.valueOf(tasks),String.valueOf(reminders),"Обновлено "+updated);
                                }
                            }
                        }catch(Exception e){render(this,"—","—","Данные недоступны");}
                    }
                }
                if(running.remove(params)!=null)jobFinished(params,false);
            },"npcore-today-widget").start();
            return true;
        }
        @Override public boolean onStopJob(JobParameters params){running.remove(params);return false;}
    }
}

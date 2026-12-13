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

public class TodayWidget extends AppWidgetProvider {
    private static final String OWNER="ru.npcore.app", USER="ru.npcore.user";
    private static final String REFRESH="ru.npcore.app.WIDGET_REFRESH";
    private static final int JOB=7230;
    private static long epoch;
    public static final class Tasks extends TodayWidget {}
    public static final class Reminders extends TodayWidget {}
    public static final class Notes extends TodayWidget {}
    public static final class Chats extends TodayWidget {}
    private static final Class<?>[] PROVIDERS={TodayWidget.class,Tasks.class,Reminders.class,Notes.class,Chats.class};
    private static final String[] TITLES={"Сегодня","Задачи","Напоминания","Заметки","Чаты"};
    private static final String[] CAPTIONS={"","Невыполненные задачи","Активные напоминания","Личные заметки","Выбранные непрочитанные чаты"};
    private static final String[] OPEN={"today","tasks_list","reminders_list","notes_list","chats"};
    private static final String[] ADD={"todo","todo","reminder","note","chats"};
    private static final String[] ADD_LABEL={"＋ Задача","＋ Задача","＋ Напоминание","＋ Заметка","Открыть"};
    private static boolean supported(Context c){return OWNER.equals(c.getPackageName())||USER.equals(c.getPackageName());}
    private static boolean user(Context c){return USER.equals(c.getPackageName());}
    private static SharedPreferences prefs(Context c){return c.getSharedPreferences("npcore_native_privacy_v1",Context.MODE_PRIVATE);}
    static boolean enabled(Context c){try{return supported(c)&&prefs(c).getBoolean("widget_counts",false);}catch(RuntimeException e){return false;}}
    static boolean allowed(Context c){try{return enabled(c)&&!prefs(c).getBoolean("lock",false);}catch(RuntimeException e){return false;}}
    private static int[] ids(Context c,Class<?> provider){try{AppWidgetManager m=AppWidgetManager.getInstance(c);return m==null?new int[0]:m.getAppWidgetIds(new ComponentName(c,provider));}catch(RuntimeException e){return new int[0];}}
    private static boolean installed(Context c,int index){return ids(c,PROVIDERS[index]).length>0;}
    private static boolean anyInstalled(Context c){for(int i=0;i<PROVIDERS.length;i++)if(installed(c,i))return true;return false;}
    static synchronized boolean setEnabled(Context c,boolean value){
        try{
            if(!supported(c))return false;
            if(value&&new Credentials(c).load()==null)return false;
            if(!prefs(c).edit().putBoolean("widget_counts",value).commit())return false;
            clear(c);if(value)refresh(c);return true;
        }catch(Exception e){return false;}
    }
    private static PendingIntent launch(Context c,String mode,int code){
        Intent i=new Intent(c,MainActivity.class).setAction(NativeIntake.QUICK)
            .setData(Uri.parse("npcore://quick/"+mode)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c,code,i,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
    }
    private static PendingIntent reload(Context c){
        Intent update=new Intent(c,TodayWidget.class).setAction(REFRESH);
        return PendingIntent.getBroadcast(c,7235,update,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
    }
    private static void publish(Context c,int index,RemoteViews view){
        int[] widgets=ids(c,PROVIDERS[index]);
        if(widgets.length>0)try{AppWidgetManager.getInstance(c).updateAppWidget(widgets,view);}catch(RuntimeException ignored){}
    }
    private static void renderToday(Context c,String tasks,String reminders,String status){
        if(!installed(c,0))return;
        RemoteViews v=new RemoteViews(c.getPackageName(),R.layout.npcore_today_widget);
        v.setTextViewText(R.id.widget_tasks,tasks);
        v.setTextViewText(R.id.widget_reminders,reminders);
        v.setTextViewText(R.id.widget_status,status);
        v.setOnClickPendingIntent(R.id.widget_title,launch(c,"today",7231));
        v.setOnClickPendingIntent(R.id.widget_tasks,launch(c,"tasks_list",7232));
        v.setOnClickPendingIntent(R.id.widget_reminders,launch(c,"reminders_list",7233));
        v.setOnClickPendingIntent(R.id.widget_add,launch(c,"todo",7234));
        v.setOnClickPendingIntent(R.id.widget_status,launch(c,"widget_settings",7236));
        v.setOnClickPendingIntent(R.id.widget_refresh,reload(c));
        publish(c,0,v);
    }
    private static void renderCompact(Context c,int index,String count,String status){
        if(!installed(c,index))return;
        RemoteViews v=new RemoteViews(c.getPackageName(),R.layout.npcore_count_widget);
        v.setTextViewText(R.id.count_title,"NPCore · "+TITLES[index]);
        v.setTextViewText(R.id.count_value,count);
        v.setTextViewText(R.id.count_caption,CAPTIONS[index]);
        v.setTextViewText(R.id.count_status,status);
        v.setTextViewText(R.id.count_add,ADD_LABEL[index]);
        int code=7250+index*4;
        v.setOnClickPendingIntent(R.id.count_title,launch(c,OPEN[index],code));
        v.setOnClickPendingIntent(R.id.count_value,launch(c,OPEN[index],code));
        v.setOnClickPendingIntent(R.id.count_add,launch(c,ADD[index],code+1));
        v.setOnClickPendingIntent(R.id.count_status,launch(c,"widget_settings",code+2));
        v.setOnClickPendingIntent(R.id.count_refresh,reload(c));
        publish(c,index,v);
    }
    private static void hidden(Context c,String status){
        renderToday(c,"—","—",status);
        for(int i=1;i<PROVIDERS.length;i++)renderCompact(c,i,"—",status);
    }
    private static String hiddenStatus(Context c){
        return prefs(c).getBoolean("lock",false)?"Скрыто: блокировка NPCore":enabled(c)?"Нет актуальных данных":"Скрыто · нажми для настройки";
    }
    static synchronized void clear(Context c){
        if(!supported(c))return;
        epoch++;
        try{JobScheduler js=c.getSystemService(JobScheduler.class);if(js!=null)js.cancel(JOB);}catch(RuntimeException ignored){}
        hidden(c,hiddenStatus(c));
    }
    static synchronized void refresh(Context c){
        if(!supported(c)||!anyInstalled(c))return;
        if(!allowed(c)){clear(c);return;}
        try{
            JobScheduler js=c.getSystemService(JobScheduler.class);
            if(js==null){hidden(c,"Обновление недоступно");return;}
            if(js.getPendingJob(JOB)!=null)return;
            JobInfo job=new JobInfo.Builder(JOB,new ComponentName(c,RefreshJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setOverrideDeadline(60000).build();
            if(js.schedule(job)!=JobScheduler.RESULT_SUCCESS)hidden(c,"Обновление недоступно");
        }catch(RuntimeException e){hidden(c,"Обновление недоступно");}
    }
    @Override public void onUpdate(Context c,AppWidgetManager manager,int[] widgetIds){
        if(!supported(c))return;
        synchronized(TodayWidget.class){hidden(c,allowed(c)?"Обновление…":hiddenStatus(c));refresh(c);}
    }
    @Override public void onReceive(Context c,Intent intent){
        if(REFRESH.equals(intent.getAction())){synchronized(TodayWidget.class){if(allowed(c))hidden(c,"Обновление…");refresh(c);}return;}
        super.onReceive(c,intent);
    }
    @Override public void onDisabled(Context c){if(anyInstalled(c))refresh(c);else clear(c);}
    private static String number(JSONObject data,String key)throws Exception{
        Object value=data.get(key);
        if(!(value instanceof Integer||value instanceof Long))throw new IllegalArgumentException();
        long count=((Number)value).longValue();
        if(count<0)throw new IllegalArgumentException();
        return count>99999?"99999+":String.valueOf(count);
    }
    private static String updated(JSONObject data)throws Exception{
        long stamp=data.getLong("updated");
        if(stamp<946684800L||stamp>4102444800L)throw new IllegalArgumentException();
        return "Обновлено "+new java.text.SimpleDateFormat("HH:mm",java.util.Locale.getDefault()).format(new java.util.Date(stamp*1000L));
    }
    public static final class RefreshJob extends JobService {
        private final java.util.concurrent.ConcurrentHashMap<JobParameters,Boolean> running=new java.util.concurrent.ConcurrentHashMap<>();
        private boolean current(JobParameters params,long ticket,JSONObject saved)throws Exception{
            if(!running.containsKey(params)||ticket!=epoch||!allowed(this))return false;
            JSONObject now=new Credentials(this).load();
            return saved!=null&&now!=null&&saved.toString().equals(now.toString());
        }
        @Override public boolean onStartJob(JobParameters params){
            if(!allowed(this))return false;
            final long ticket;
            synchronized(TodayWidget.class){ticket=epoch;}
            running.put(params,Boolean.TRUE);
            new Thread(()->{
                try{
                    JSONObject saved=new Credentials(this).load();
                    if(saved==null){
                        synchronized(TodayWidget.class){if(running.containsKey(params)&&ticket==epoch&&allowed(this))hidden(this,"Подключи NPCore");}
                        return;
                    }
                    String origin=saved.getString("origin"),token=saved.getString("token");
                    if(installed(this,0)||installed(this,1)||installed(this,2)||installed(this,3)){
                        JSONObject result=null;boolean denied=false;String unavailable="Нет связи";
                        try{result=(JSONObject)Api.request(origin,user(this)?"user-widget-summary":"widget-summary-v2",token,null);}
                        catch(Api.HttpError e){denied=e.status==401||e.status==403;unavailable="Данные недоступны";}
                        catch(Exception ignored){}
                        synchronized(TodayWidget.class){
                            if(!current(params,ticket,saved))return;
                            if(denied){hidden(this,"Подключи NPCore");return;}
                            if(result==null){renderToday(this,"—","—",unavailable);for(int i=1;i<=3;i++)renderCompact(this,i,"—",unavailable);}
                            else {
                                try{
                                    String tasks=number(result,"tasks"),reminders=number(result,"reminders"),active=number(result,"active_reminders"),notes=number(result,"notes"),stamp=updated(result);
                                    renderToday(this,tasks,reminders,stamp);
                                    renderCompact(this,1,tasks,stamp);renderCompact(this,2,active,stamp);renderCompact(this,3,notes,stamp);
                                }catch(Exception e){renderToday(this,"—","—","Данные недоступны");for(int i=1;i<=3;i++)renderCompact(this,i,"—","Данные недоступны");}
                            }
                        }
                    }
                    if(installed(this,4)){
                        synchronized(TodayWidget.class){if(!current(params,ticket,saved))return;}
                        JSONObject result=null;String error="Чаты недоступны";boolean denied=false;
                        try{result=(JSONObject)Api.request(origin,user(this)?"user-widget-unread":"widget-unread",token,null);}
                        catch(Api.HttpError e){denied=e.status==401||e.status==403;if(e.status==428)error="Подключи Telegram";}
                        catch(Exception ignored){}
                        synchronized(TodayWidget.class){
                            if(current(params,ticket,saved)){
                                if(denied)hidden(this,"Подключи NPCore");
                                else if(result==null)renderCompact(this,4,"—",error);
                                else try{renderCompact(this,4,number(result,"unread_chats"),updated(result));}
                                catch(Exception e){renderCompact(this,4,"—","Данные недоступны");}
                            }
                        }
                    }
                }catch(Exception e){synchronized(TodayWidget.class){if(running.containsKey(params)&&ticket==epoch&&allowed(this))hidden(this,"Данные недоступны");}}
                finally{if(running.remove(params)!=null)jobFinished(params,false);}
            },"npcore-widget-refresh").start();
            return true;
        }
        @Override public boolean onStopJob(JobParameters params){
            synchronized(TodayWidget.class){if(running.remove(params)!=null&&allowed(this))hidden(this,"Обновление прервано");}
            return false;
        }
    }
}

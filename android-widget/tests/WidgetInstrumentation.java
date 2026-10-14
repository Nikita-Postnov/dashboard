package ru.npcore.widget;

import android.app.Activity;
import android.app.Instrumentation;
import android.appwidget.AppWidgetHost;
import android.appwidget.AppWidgetHostView;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.TextView;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;
import org.json.JSONArray;
import org.json.JSONObject;

/** Separate test APK: only this runner trusts the local fixture CA. Release APK never does. */
public final class WidgetInstrumentation extends Instrumentation {
    private final String origin = "https://127.0.0.1:8444";
    private Context context;
    private String stage="";
    private boolean preserve=false;
    private int id;
    private AppWidgetHost host;
    private AppWidgetHostView hostView;
    private Activity screen;
    private void check(boolean value, String message) { if (!value) throw new AssertionError(message); }
    private interface Condition { boolean ready() throws Exception; }
    private boolean hasMarked(JSONArray items) {
        for (int i=0;i<items.length();i++) if (items.optJSONObject(i).optInt("done")!=0) return true;
        return false;
    }
    private void await(Condition condition, String message) throws Exception { await(condition,message,30); }
    private void await(Condition condition, String message, int seconds) throws Exception {
        for (int i=0;i<seconds*4;i++) { if (condition.ready()) return; Thread.sleep(250); }
        throw new AssertionError(message);
    }
    private boolean finished(Activity activity) {
        java.util.concurrent.atomic.AtomicBoolean value=new java.util.concurrent.atomic.AtomicBoolean();
        runOnMainSync(() -> value.set(activity.isFinishing()||activity.isDestroyed())); return value.get();
    }
    private void progress(String message) {
        Bundle value=new Bundle();value.putString("stream","PASS: "+message+"\n");sendStatus(0,value);
    }
    private View find(View root, String text) {
        if (root instanceof TextView && ((TextView)root).getText().toString().equals(text)) return root;
        if (root instanceof ViewGroup) for (int i=0;i<((ViewGroup)root).getChildCount();i++) {
            View result = find(((ViewGroup)root).getChildAt(i), text); if (result != null) return result;
        }
        return null;
    }
    private EditText input(View root) {
        if (root instanceof EditText) return (EditText)root;
        if (root instanceof ViewGroup) for (int i=0;i<((ViewGroup)root).getChildCount();i++) {
            EditText result = input(((ViewGroup)root).getChildAt(i)); if (result != null) return result;
        }
        return null;
    }
    private Activity open(View view) throws Exception {
        check(view != null, "widget action missing");
        ActivityMonitor monitor = addMonitor(EditItem.class.getName(), null, false);
        runOnMainSync(() -> view.performClick());
        Activity next = monitor.waitForActivityWithTimeout(30000); removeMonitor(monitor);
        check(next != null, "widget action did not open editor"); return next;
    }
    private Activity remove(String text) throws Exception {
        View label = find(hostView, text); check(label != null, "item not displayed: " + text);
        return open(find((View)label.getParent(), "×"));
    }
    @Override public void onCreate(Bundle arguments) { super.onCreate(arguments); stage=arguments.getString("stage",""); start(); }
    @Override public void onStart() {
        Bundle summary = new Bundle();
        try {
            context = getTargetContext();
            KeyStore trust = KeyStore.getInstance(KeyStore.getDefaultType()); trust.load(null);
            try (java.io.InputStream in = getContext().getAssets().open("ca.pem")) {
                trust.setCertificateEntry("fixture", CertificateFactory.getInstance("X.509").generateCertificate(in));
            }
            TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()); factory.init(trust);
            SSLContext ssl = SSLContext.getInstance("TLS"); ssl.init(null, factory.getTrustManagers(), null);
            HttpsURLConnection.setDefaultSSLSocketFactory(ssl.getSocketFactory());
            if ("upgrade-check".equals(stage)) {
                int seeded=context.getSharedPreferences("widget-test",Context.MODE_PRIVATE).getInt("upgrade-id",-1);
                boolean retained=false;for(int value:Widget.ids(context))if(value==seeded)retained=true;
                check(seeded>0&&retained,"upgrade lost widget binding");
                JSONObject kept=Store.get(context,seeded); check(kept!=null,"upgrade lost encrypted configuration");
                check(kept.getJSONObject("snapshot").getJSONArray("items").length()==2,"upgrade lost cached list");
                check(Api.call(origin,kept.getString("token"),"/api/widget/list","GET",null).getLong("id")==kept.getLong("list_id"),"upgrade lost working access key");
                host=new AppWidgetHost(context,19841); id=seeded;
                summary.putString("stream","PASS: APK upgrade preserved binding, encrypted list and working access key\n");
                finish(Activity.RESULT_OK,summary); return;
            }
            JSONObject fixture = Api.call(origin, null, "/fixture", "GET", null);
            long lid = fixture.getLong("list_id");
            host = new AppWidgetHost(context, 19841); host.startListening();
            id = host.allocateAppWidgetId();
            check(AppWidgetManager.getInstance(context).bindAppWidgetIdIfAllowed(id, new ComponentName(context, Widget.class)), "host bind denied");
            screen = startActivitySync(new Intent(context, Configure.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id));
            // Obtain code through the real Telegram-authenticated route, with a synthetic fixture identity.
            java.net.HttpURLConnection pair = (java.net.HttpURLConnection)new java.net.URL(origin + "/api/widget/pair/" + lid).openConnection();
            pair.setRequestMethod("POST"); pair.setRequestProperty("X-Telegram-Init-Data", "fixture:111");
            check(pair.getResponseCode()==200, "pair failed");
            String code; try(java.io.InputStream in=pair.getInputStream()) { code=new JSONObject(new String(read(in),"UTF-8")).getString("code"); }
            pair.disconnect(); final String pasted="NPCORE1|"+origin+"|"+code;
            runOnMainSync(() -> { input(screen.getWindow().getDecorView()).setText(pasted); find(screen.getWindow().getDecorView(), "Подключить").performClick(); });
            await(() -> { JSONObject value=Store.get(context,id);return value!=null&&value.optJSONObject("snapshot")!=null; }, "initial sync failed");
            JSONObject config=Store.get(context,id); check(config.getJSONObject("snapshot").getJSONArray("items").length()==2,"initial items");
            String raw=context.getSharedPreferences("widgets",Context.MODE_PRIVATE).getString("w"+id,"");
            check(!raw.contains(config.getString("token"))&&!raw.contains("Молоко"),"unencrypted credentials/cache");
            if ("upgrade-seed".equals(stage)) {
                check(context.getSharedPreferences("widget-test",Context.MODE_PRIVATE).edit().putInt("upgrade-id",id).commit(),"could not persist upgrade fixture id");
                preserve=true;
                summary.putString("stream","PASS: seeded old APK with encrypted widget configuration\n");
                finish(Activity.RESULT_OK,summary); return;
            }
            // A late Firebase registration must not restore an older list; late sync keeps the new push channel.
            JSONObject beforePush=Store.get(context,id);
            JSONObject latePush=new JSONObject(beforePush.toString()).put("push_token","synthetic-new-channel").put("push_available",true);
            JSONObject newest=Store.get(context,id);newest.put("seen",123456789);Store.put(context,id,newest);
            Store.savePush(context,id,newest.getString("generation"),latePush);
            check(Store.get(context,id).optLong("seen")==123456789,"late push restored old snapshot timestamp");
            Store.saveCurrent(context,id,newest.getString("generation"),beforePush);
            check(Store.get(context,id).optString("push_token").equals("synthetic-new-channel"),"late sync lost newest push token");
            screen=startActivitySync(new Intent(context,Configure.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            runOnMainSync(() -> {
                screen.getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
                hostView=host.createView(context,id,AppWidgetManager.getInstance(context).getAppWidgetInfo(id));
                FrameLayout parent=(FrameLayout)screen.findViewById(android.R.id.content); parent.removeAllViews();
                int width=(int)(320*context.getResources().getDisplayMetrics().density),height=(int)(300*context.getResources().getDisplayMetrics().density);
                parent.addView(hostView,new FrameLayout.LayoutParams(width,height));
                Widget.render(context,id);
            });
            await(() -> find(hostView,"Молоко")!=null,"RemoteViews list not displayed");
            await(() -> find(hostView,"\uD83D\uDC64 Только я")!=null,"single-member line not displayed");
            runOnMainSync(() -> {
                android.widget.ListView list=hostView.findViewById(R.id.list);
                int position=list.getPositionForView(find(hostView,"Молоко"));
                list.performItemClick(list.getChildAt(position-list.getFirstVisiblePosition()),position,list.getAdapter().getItemId(position));
            });
            await(() -> Api.call(origin,null,"/fixture","GET",null).getJSONArray("items").toString().contains("\"done\":true"),"real row click did not mark item");
            await(() -> hasMarked(Store.get(context,id).getJSONObject("snapshot").getJSONArray("items")),"marked snapshot did not settle");
            // Real refresh button: no direct Sync.refresh(), no push event and no background job.
            ((android.app.job.JobScheduler)context.getSystemService(Context.JOB_SCHEDULER_SERVICE)).cancelAll();
            long seenBefore=Store.get(context,id).optLong("seen");
            Api.call(origin,null,"/fixture/manual-change","POST",null);
            ActivityMonitor refreshed=addMonitor(Refresh.class.getName(),null,false);
            runOnMainSync(() -> find(hostView,"↻").performClick());
            Activity refreshScreen=refreshed.waitForActivityWithTimeout(30000);removeMonitor(refreshed);
            check(refreshScreen!=null,"manual refresh button did not launch foreground refresh");
            check(refreshScreen.getWindow().getAttributes().alpha==0f,"manual refresh displayed an intermediate window");
            check((refreshScreen.getWindow().getAttributes().flags & android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE)!=0,"manual refresh blocked launcher touches");
            await(() -> Store.get(context,id).optLong("seen")>seenBefore&&find(hostView,"Список после обновления")!=null&&find(hostView,"\uD83D\uDC65 Анна")!=null,"real refresh button did not fetch changed list and members");
            await(() -> finished(refreshScreen),"successful manual refresh screen did not close");
            progress("real refresh button fetched changed list without background jobs");
            // Failure stays on the widget; tapping the same launcher button retries without a dialog.
            Api.call(origin,null,"/fixture/refresh-unavailable","POST",null);
            ActivityMonitor offlineMonitor=addMonitor(Refresh.class.getName(),null,false);
            runOnMainSync(() -> find(hostView,"↻").performClick());
            Activity offlineScreen=offlineMonitor.waitForActivityWithTimeout(30000);removeMonitor(offlineMonitor);
            check(offlineScreen!=null,"offline refresh did not launch silent refresh");
            check(offlineScreen.getWindow().getAttributes().alpha==0f,"offline refresh displayed an intermediate window");
            await(() -> finished(offlineScreen),"failed silent refresh did not finish");
            check(Sync.status(Store.get(context,id)).contains("Нет связи"),"offline refresh did not show the error on the widget");
            check(Store.get(context,id).getJSONObject("snapshot").getJSONArray("items").length()==2,"offline refresh erased cached list");
            Api.call(origin,null,"/fixture/refresh-available","POST",null);
            ActivityMonitor retryMonitor=addMonitor(Refresh.class.getName(),null,false);
            runOnMainSync(() -> find(hostView,"↻").performClick());
            Activity retryScreen=retryMonitor.waitForActivityWithTimeout(30000);removeMonitor(retryMonitor);
            check(retryScreen!=null,"launcher retry did not launch silent refresh");
            await(() -> finished(retryScreen)&&!Sync.status(Store.get(context,id)).contains("Нет связи"),"launcher retry did not finish online",60);
            summary.putString("stream","PASS: real refresh button, job-independent HTTP update and offline retry\n");
            Api.call(origin,null,"/fixture/add","POST",null);
            java.util.Map<String,String> event=new java.util.HashMap<>();
            event.put("event","list_changed"); event.put("device",Store.get(context,id).getString("device_id"));
            java.util.Map<String,String> wrong=new java.util.HashMap<>(event); wrong.put("device","unknown-device");
            Push.changed(context,wrong); Thread.sleep(1000);
            check(Store.get(context,id).getJSONObject("snapshot").getJSONArray("items").length()==2,"unknown push woke the widget");
            Push.changed(context,event);

            await(() -> Store.get(context,id).getJSONObject("snapshot").getJSONArray("items").length()==3,"push event did not sync without tapping refresh");
            await(() -> find(hostView,"Кофе")!=null,"collection did not refresh");

            // Real launcher button opens the editor; cancelling makes no server write.
            Activity cancelled = open(find(hostView,"+"));
            runOnMainSync(() -> { input(cancelled.getWindow().getDecorView()).setText("Не сохранять"); find(cancelled.getWindow().getDecorView(),"Закрыть").performClick(); });
            check(Api.call(origin,null,"/fixture","GET",null).getJSONArray("items").length()==3,"cancelled editor added item");
            Activity adding = open(find(hostView,"+"));
            check(input(adding.getWindow().getDecorView()).hasFocus(),"add field not focused");
            runOnMainSync(() -> {
                input(adding.getWindow().getDecorView()).setText("Яйца");
                find(adding.getWindow().getDecorView(),"Добавить").performClick();
                find(adding.getWindow().getDecorView(),"Добавить").performClick();
            });
            await(() -> Api.call(origin,null,"/fixture","GET",null).getJSONArray("items").length()==4,"widget did not add item");
            await(() -> find(hostView,"Яйца")!=null && Store.get(context,id).optJSONObject("pending_add")==null,"add did not settle in widget");
            // Delete requires confirmation; its child tap must not toggle the row.
            Activity deleteCancelled = remove("Яйца");
            check(find(deleteCancelled.getWindow().getDecorView(),"Удалить пункт?")!=null,"delete confirmation missing");
            check(Api.call(origin,null,"/fixture","GET",null).getJSONArray("items").length()==4,"delete happened before confirmation");
            runOnMainSync(() -> find(deleteCancelled.getWindow().getDecorView(),"Закрыть").performClick());
            Activity deleting = remove("Яйца");
            runOnMainSync(() -> find(deleting.getWindow().getDecorView(),"Удалить").performClick());
            await(() -> Api.call(origin,null,"/fixture","GET",null).getJSONArray("items").length()==3,"delete did not reach server");
            await(() -> find(hostView,"Яйца")==null,"deleted row not removed from widget");

            // An offline attempt survives closing and re-opening without duplicating on retry.
            JSONObject noNetwork=Store.get(context,id); noNetwork.put("origin","https://10.0.2.2:1"); Store.put(context,id,noNetwork);
            Activity offlineAdd = open(find(hostView,"+"));
            runOnMainSync(() -> { input(offlineAdd.getWindow().getDecorView()).setText("Чай"); find(offlineAdd.getWindow().getDecorView(),"Добавить").performClick(); });
            await(() -> find(offlineAdd.getWindow().getDecorView(),"Нет подтверждения от сервера. Повторить отправку")!=null,"offline add reported success");
            check(Store.get(context,id).getJSONObject("pending_add").getString("text").equals("Чай"),"offline attempt lost text");
            JSONObject staleSync=Store.get(context,id);staleSync.remove("pending_add");
            Store.saveCurrent(context,id,staleSync.getString("generation"),staleSync);
            check(Store.get(context,id).has("pending_add"),"background sync erased pending attempt");
            runOnMainSync(() -> find(offlineAdd.getWindow().getDecorView(),"Закрыть").performClick());
            JSONObject backOnline=Store.get(context,id);backOnline.put("origin",origin);Store.put(context,id,backOnline);
            Activity retryAdd = open(find(hostView,"+"));
            check(input(retryAdd.getWindow().getDecorView()).getText().toString().equals("Чай"),"retry did not restore text");
            check(!input(retryAdd.getWindow().getDecorView()).isEnabled(),"uncertain payload could change on retry");
            runOnMainSync(() -> find(retryAdd.getWindow().getDecorView(),"Добавить").performClick());
            await(() -> find(hostView,"Чай")!=null&&Store.get(context,id).optJSONObject("pending_add")==null,"offline retry did not settle");
            check(Api.call(origin,null,"/fixture","GET",null).getJSONArray("items").length()==4,"retry duplicated item");
            JSONObject completedSync=Store.get(context,id);completedSync.put("pending_add",backOnline.getJSONObject("pending_add"));
            Store.saveCurrent(context,id,backOnline.getString("generation"),completedSync);
            check(!Store.get(context,id).has("pending_add"),"background sync restored a completed attempt");
            Activity cleanupAdd = remove("Чай");
            runOnMainSync(() -> find(cleanupAdd.getWindow().getDecorView(),"Удалить").performClick());
            await(() -> find(hostView,"Чай")==null&&Store.get(context,id).getJSONObject("snapshot").getJSONArray("items").length()==3,"retry cleanup failed");

            // Server committed, but acknowledgement was lost: reopening retries the same request.
            Api.call(origin,null,"/fixture/lose-add-reply","POST",null);
            Activity uncertain = open(find(hostView,"+"));
            runOnMainSync(() -> { input(uncertain.getWindow().getDecorView()).setText("Сыр"); find(uncertain.getWindow().getDecorView(),"Добавить").performClick(); });
            await(() -> find(uncertain.getWindow().getDecorView(),"Нет подтверждения от сервера. Повторить отправку")!=null,"lost acknowledgement was not reported");
            check(Api.call(origin,null,"/fixture","GET",null).getJSONArray("items").length()==4,"lost reply fixture did not commit");
            runOnMainSync(() -> find(uncertain.getWindow().getDecorView(),"Закрыть").performClick());
            Activity resend = open(find(hostView,"+"));
            runOnMainSync(() -> find(resend.getWindow().getDecorView(),"Добавить").performClick());
            await(() -> find(hostView,"Сыр")!=null&&Store.get(context,id).optJSONObject("pending_add")==null,"lost reply retry did not settle");
            check(Api.call(origin,null,"/fixture","GET",null).getJSONArray("items").length()==4,"lost reply retry duplicated item");
            Activity cleanupReply = remove("Сыр");
            runOnMainSync(() -> find(cleanupReply.getWindow().getDecorView(),"Удалить").performClick());
            await(() -> find(hostView,"Сыр")==null&&Store.get(context,id).getJSONObject("snapshot").getJSONArray("items").length()==3,"lost reply cleanup failed");
            android.graphics.Bitmap image=getUiAutomation().takeScreenshot();
            if(image!=null)try(java.io.FileOutputStream out=new java.io.FileOutputStream(
                    new java.io.File(context.getExternalFilesDir(null),"widget-test.png"))) {
                image.compress(android.graphics.Bitmap.CompressFormat.PNG,100,out); image.recycle();
            }
            JSONObject offline=Store.get(context,id);String generation=offline.getString("generation");
            offline.put("origin","https://10.0.2.2:1"); Store.put(context,id,offline); Sync.refresh(context,id,null);
            JSONObject cached=Store.get(context,id);check(cached.getJSONObject("snapshot").getJSONArray("items").length()==3,"offline lost snapshot");
            check(cached.getString("status").equals("Нет связи"),"offline status missing");
            cached.put("origin",origin).put("generation","replacement"); Store.put(context,id,cached);
            JSONObject first=Api.call(origin,null,"/fixture","GET",null).getJSONArray("items").getJSONObject(0);
            Intent stale=new Intent(Widget.MARK).putExtra("generation",generation).putExtra("item",first.getLong("id"))
                    .putExtra("version",first.getInt("version")).putExtra("done",!first.getBoolean("done"));
            Sync.refresh(context,id,stale);
            check(first.getBoolean("done")==Api.call(origin,null,"/fixture","GET",null).getJSONArray("items").getJSONObject(0).getBoolean("done"),"stale configuration modified list");
            Api.call(origin,null,"/fixture/revoke","POST",null); Sync.refresh(context,id,null);
            check(Store.get(context,id)==null,"revocation did not erase cache");
            await(() -> find(hostView,"Подключить список")!=null,"revoked widget not redrawn");
            summary.putString("stream","PASS: pairing UI, encrypted cache, real RemoteViews collection/row click, real refresh button with job-independent HTTP and offline retry, add and confirmed delete from launcher, cancelled edits, offline add restore and retry, lost acknowledgement retry without duplicate, pending attempt sync races, push event/job/server sync without tapping refresh, offline cache, stale generation, revocation\n");
            finish(Activity.RESULT_OK,summary);
        } catch(Throwable failure) {
            JSONObject latest=context==null?null:Store.get(context,id);
            summary.putString("stream","FAIL: "+android.util.Log.getStackTraceString(failure)+"\nLast sync status: "+(latest==null?"no config":latest.optString("status"))+"\n"); finish(Activity.RESULT_CANCELED,summary);
        } finally {
            if(host!=null&&!preserve){host.deleteAppWidgetId(id);host.stopListening();}
        }
    }
    private static byte[] read(java.io.InputStream in)throws Exception{
        java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream();byte[] b=new byte[4096];int n;
        while((n=in.read(b))!=-1)out.write(b,0,n);return out.toByteArray();
    }
}

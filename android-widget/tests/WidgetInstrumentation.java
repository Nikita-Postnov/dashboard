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
    private void await(Condition condition, String message) throws Exception {
        for (int i=0;i<120;i++) { if (condition.ready()) return; Thread.sleep(250); }
        throw new AssertionError(message);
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
                int[] ids=Widget.ids(context); check(ids.length==1,"upgrade lost widget binding");
                JSONObject kept=Store.get(context,ids[0]); check(kept!=null,"upgrade lost encrypted configuration");
                check(kept.getJSONObject("snapshot").getJSONArray("items").length()==2,"upgrade lost cached list");
                check(Api.call(origin,kept.getString("token"),"/api/widget/list","GET",null).getLong("id")==kept.getLong("list_id"),"upgrade lost working access key");
                host=new AppWidgetHost(context,19841); id=ids[0];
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
                preserve=true;
                summary.putString("stream","PASS: seeded old APK with encrypted widget configuration\n");
                finish(Activity.RESULT_OK,summary); return;
            }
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
            runOnMainSync(() -> {
                android.widget.ListView list=hostView.findViewById(R.id.list);
                int position=list.getPositionForView(find(hostView,"Молоко"));
                list.performItemClick(list.getChildAt(position-list.getFirstVisiblePosition()),position,list.getAdapter().getItemId(position));
            });
            await(() -> Api.call(origin,null,"/fixture","GET",null).getJSONArray("items").toString().contains("\"done\":true"),"real row click did not mark item");
            await(() -> Store.get(context,id).getJSONObject("snapshot").getJSONArray("items").toString().contains("\"done\":true"),"marked snapshot did not settle");
            Api.call(origin,null,"/fixture/add","POST",null);
            java.util.Map<String,String> event=new java.util.HashMap<>();
            event.put("event","list_changed"); event.put("device",Store.get(context,id).getString("device_id"));
            java.util.Map<String,String> wrong=new java.util.HashMap<>(event); wrong.put("device","unknown-device");
            Push.changed(context,wrong); Thread.sleep(1000);
            check(Store.get(context,id).getJSONObject("snapshot").getJSONArray("items").length()==2,"unknown push woke the widget");
            Push.changed(context,event);

            await(() -> Store.get(context,id).getJSONObject("snapshot").getJSONArray("items").length()==3,"push event did not sync without tapping refresh");
            await(() -> find(hostView,"Кофе")!=null,"collection did not refresh");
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
            summary.putString("stream","PASS: pairing UI, encrypted cache, real RemoteViews collection/row click, push event/job/server sync without tapping refresh, offline cache, stale generation, revocation\n");
            finish(Activity.RESULT_OK,summary);
        } catch(Throwable failure) {
            summary.putString("stream","FAIL: "+android.util.Log.getStackTraceString(failure)); finish(Activity.RESULT_CANCELED,summary);
        } finally {
            if(host!=null&&!preserve){host.deleteAppWidgetId(id);host.stopListening();}
        }
    }
    private static byte[] read(java.io.InputStream in)throws Exception{
        java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream();byte[] b=new byte[4096];int n;
        while((n=in.read(b))!=-1)out.write(b,0,n);return out.toByteArray();
    }
}

package ru.npcore.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.WebView;
import android.view.WindowManager;
import android.widget.Toast;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

final class NativeIntake {
    static final String QUICK = "ru.npcore.app.QUICK";
    static final String NOTICE_ACCOUNT = "npcore.notice.account";
    private static final int MAX_FILE = 8*1024*1024, MAX_TOTAL = 16*1024*1024, CHUNK = 192*1024;
    interface Gate { boolean ready(WebView view); }
    private final Activity activity;
    private final Gate gate;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private Request pending;
    private AlertDialog choice;
    private boolean running, closed;
    private long generation;
    private WebView target;
    private ArrayList<Part> parts;
    private java.util.concurrent.Future<?> readTask;
    private android.os.CancellationSignal readSignal;
    private final android.os.Handler timeout=new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable deadline=()->{if(running){cancel();notice("Импорт прерван по таймауту. Повтори отправку.");}};
    private static final class Request {
        final String mode, text;
        String noticeAccount;
        final ArrayList<Uri> uris;
        Request(String mode,String text,ArrayList<Uri> uris) { this.mode=mode;this.text=text;this.uris=uris; }
    }
    private static final class Part {
        final String name,mime;
        final byte[] bytes;
        Part(String name,String mime,byte[] bytes){this.name=name;this.mime=mime;this.bytes=bytes;}
    }
    NativeIntake(Activity activity,Gate gate){this.activity=activity;this.gate=gate;}
    private void notice(String value){if(!closed)Toast.makeText(activity,value,Toast.LENGTH_LONG).show();}
    static boolean mode(String value){return "today".equals(value)||"todo".equals(value)||"note".equals(value)||"reminder".equals(value)||"expense".equals(value)||"chats".equals(value)||"tasks_list".equals(value)||"reminders_list".equals(value)||"notes_list".equals(value)||"widget_settings".equals(value);}
    static String accountTag(JSONObject saved) throws Exception {
        byte[] raw=(saved.getString("origin")+"\n"+saved.getString("token")).getBytes(java.nio.charset.StandardCharsets.UTF_8);
        try{return Base64.encodeToString(java.security.MessageDigest.getInstance("SHA-256").digest(raw),Base64.NO_WRAP|Base64.URL_SAFE);}
        finally{Arrays.fill(raw,(byte)0);}
    }
    void receive(Intent intent){
        if(closed||intent==null)return;
        String action=intent.getAction();
        if(!QUICK.equals(action)&&!Intent.ACTION_SEND.equals(action)&&!Intent.ACTION_SEND_MULTIPLE.equals(action))return;
        if(pending!=null||running||choice!=null){notice("Заверши текущий импорт NPCore и повтори действие.");return;}
        try{
            if(QUICK.equals(action)){
                Uri uri=intent.getData();
                if(uri==null||!"npcore".equals(uri.getScheme())||!"quick".equals(uri.getAuthority())||uri.getQuery()!=null||uri.getFragment()!=null)return;
                if(uri.getPathSegments().size()==6&&"reminder_notice".equals(uri.getPathSegments().get(0))){
                    String operation=uri.getLastPathSegment(),tag=intent.getStringExtra(NOTICE_ACCOUNT);
                    if(!"open".equals(operation)&&!"done".equals(operation))return;
                    try{
                        JSONObject saved=new Credentials(activity).load();
                        if(saved==null||tag==null||!accountTag(saved).equals(tag))return;
                        JSONObject item=ReminderNotifyJob.intake(uri);
                        pending=new Request("reminder_notice_"+operation,item.toString(),new ArrayList<>());
                        pending.noticeAccount=tag;
                    }catch(Exception ignored){}
                    return;
                }
                if(uri.getPathSegments().size()==5&&"chat_topic".equals(uri.getPathSegments().get(0))){
                    String peer=uri.getPathSegments().get(1),topic=uri.getPathSegments().get(2),message=uri.getPathSegments().get(3),operation=uri.getLastPathSegment();
                    String tag=intent.getStringExtra(NOTICE_ACCOUNT);
                    if(!peer.matches("-[1-9][0-9]{0,18}")||!topic.matches("[1-9][0-9]{0,9}")||!message.matches("[1-9][0-9]{0,9}")||!Arrays.asList("open","reply","read","mute").contains(operation))return;
                    try{
                        Long.parseLong(peer);int topicId=Integer.parseInt(topic),messageId=Integer.parseInt(message);
                        JSONObject saved=new Credentials(activity).load();
                        if(saved==null||tag==null||!accountTag(saved).equals(tag)||topicId<=0||messageId<=0)return;
                        JSONObject data=new JSONObject().put("peer",peer).put("topic",topicId).put("message",messageId);
                        pending=new Request("chat_topic_"+operation,data.toString(),new ArrayList<>());
                        pending.noticeAccount=tag;
                    }catch(Exception ignored){}
                    return;
                }
                if((uri.getPathSegments().size()==2||uri.getPathSegments().size()==3)&&"chat".equals(uri.getPathSegments().get(0))){
                    String operation=uri.getPathSegments().size()==3?uri.getLastPathSegment():"open";
                    if(!Arrays.asList("open","reply","read","mute").contains(operation))return;
                    if(uri.getPathSegments().size()==3){
                        JSONObject saved;
                        try{saved=new Credentials(activity).load();
                            if(saved==null||!accountTag(saved).equals(intent.getStringExtra(NOTICE_ACCOUNT)))return;
                        }catch(Exception e){return;}
                    }
                    String peer=uri.getPathSegments().get(1);
                    if(peer!=null&&peer.matches("-?[1-9][0-9]{0,18}")){
                        Long.parseLong(peer);
                        pending=new Request("chat_"+operation,peer,new ArrayList<>());
                    }
                    return;
                }
                if(uri.getPathSegments().size()!=1)return;
                String value=uri.getLastPathSegment();
                if(mode(value))pending=new Request(value,"",new ArrayList<>());
                return;
            }
            CharSequence shared=intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            String text=shared==null?"":shared.toString();
            if(text.length()>16000)throw new IllegalArgumentException();
            ArrayList<Uri> uris=new ArrayList<>();
            if(Intent.ACTION_SEND_MULTIPLE.equals(action)){
                ArrayList<?> list=intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if(list!=null)for(Object value:list){if(!(value instanceof Uri))throw new IllegalArgumentException();uris.add((Uri)value);}
            }else{
                Object value=intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if(value!=null){if(!(value instanceof Uri))throw new IllegalArgumentException();uris.add((Uri)value);}
            }
            if(uris.isEmpty()&&intent.getClipData()!=null){
                android.content.ClipData clip=intent.getClipData();
                if(clip.getItemCount()>3)throw new IllegalArgumentException();
                for(int i=0;i<clip.getItemCount();i++){Uri uri=clip.getItemAt(i).getUri();if(uri!=null)uris.add(uri);}
            }
            if(uris.size()>3)throw new IllegalArgumentException();
            for(Uri uri:uris)if(!"content".equals(uri.getScheme())||uri.getAuthority()==null)throw new IllegalArgumentException();
            if(text.trim().isEmpty()&&uris.isEmpty())throw new IllegalArgumentException();
            pending=new Request(null,text,uris);
        }catch(RuntimeException e){notice("Не удалось принять данные. До 16 000 символов и трёх файлов.");}
    }
    void pump(WebView view){
        if(closed||pending==null||running||choice!=null||view==null||!gate.ready(view))return;
        final Request request=pending;pending=null;
        if("widget_settings".equals(request.mode)){if(activity instanceof MainActivity)((MainActivity)activity).showWidgetSettings();return;}
        if(request.mode!=null&&request.mode.startsWith("reminder_notice_")){
            try{
                JSONObject saved=new Credentials(activity).load();
                if(saved==null||!accountTag(saved).equals(request.noticeAccount))return;
                String operation=request.mode.substring("reminder_notice_".length());
                view.evaluateJavascript("Boolean(window.NPCoreNativeQuick&&window.NPCoreNativeQuick.reminderNotice(JSON.parse("+JSONObject.quote(request.text)+"),"+JSONObject.quote(operation)+"))",result->{if(!"true".equals(result)&&gate.ready(view))notice("Закрой открытое окно NPCore и повтори действие.");});
            }catch(Exception ignored){}
            return;
        }
        if(request.mode!=null&&request.mode.startsWith("chat_topic_")){
            try{
                JSONObject saved=new Credentials(activity).load();
                if(saved==null||!accountTag(saved).equals(request.noticeAccount))return;
                String operation=request.mode.substring("chat_topic_".length());
                view.evaluateJavascript("Boolean(window.NPCoreTelegramOpenTopic&&window.NPCoreTelegramOpenTopic(JSON.parse("+JSONObject.quote(request.text)+"),"+JSONObject.quote(operation)+"))",result->{if(!"true".equals(result)&&gate.ready(view))notice("Открой нужный топик вручную.");});
            }catch(Exception ignored){}
            return;
        }
        if(request.mode!=null&&request.mode.startsWith("chat_")){
            String operation=request.mode.substring(5);
            view.evaluateJavascript("Boolean(window.NPCoreTelegramOpenPeer&&window.NPCoreTelegramOpenPeer("+JSONObject.quote(request.text)+","+JSONObject.quote(operation)+"))",result->{if(!"true".equals(result)&&gate.ready(view))notice("Открой нужный чат вручную.");});
            return;
        }
        if(request.mode!=null){start(view,request,request.mode);return;}
        String detail=request.uris.size()+" вложений";
        if(!request.text.isEmpty())detail+=" · текст "+request.text.length()+" симв.";
        final String[] labels={"Заметка","Задача","Напоминание"};
        final String[] modes={"note","todo","reminder"};
        choice=new AlertDialog.Builder(activity).setTitle("Добавить в NPCore · "+detail+"\nСохранение только после подтверждения")
            .setItems(labels,(d,which)->{
                choice=null;
                if(gate.ready(view))start(view,request,modes[which]);
            }).setNegativeButton("Отмена",null).setOnDismissListener(d->choice=null).create();
        choice.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        choice.show();
    }
    private static String safeName(String value){
        if(value==null)value="attachment";
        StringBuilder out=new StringBuilder();
        for(int i=0;i<value.length()&&out.length()<180;i++){
            char ch=value.charAt(i);
            if(ch<32||ch==127||ch=='/'||ch=='\\'||Character.getType(ch)==Character.FORMAT)out.append('_');else out.append(ch);
        }
        String name=out.toString().trim();return name.isEmpty()||".".equals(name)||"..".equals(name)?"attachment":name;
    }
    private Part read(Uri uri,int remaining,android.os.CancellationSignal signal) throws Exception{
        String name="attachment";
        try(Cursor row=activity.getContentResolver().query(uri,new String[]{OpenableColumns.DISPLAY_NAME},null,null,null,signal)){
            if(row!=null&&row.moveToFirst())name=safeName(row.getString(0));
        }catch(RuntimeException ignored){}
        String mime=activity.getContentResolver().getType(uri);
        if(mime==null||!mime.matches("[A-Za-z0-9.+_-]{1,48}/[A-Za-z0-9.+_-]{1,48}")||
            (mime.startsWith("image/")&&!Arrays.asList("image/jpeg","image/png","image/webp","image/gif").contains(mime)))mime="application/octet-stream";
        try(android.content.res.AssetFileDescriptor asset=activity.getContentResolver().openAssetFileDescriptor(uri,"r",signal);
            InputStream in=asset==null?null:asset.createInputStream();ByteArrayOutputStream out=new ByteArrayOutputStream()){
            if(in==null)throw new IllegalArgumentException();
            byte[] buf=new byte[32768];int n,limit=Math.min(MAX_FILE,remaining);
            try{
                while((n=in.read(buf))!=-1){if(signal.isCanceled()||Thread.currentThread().isInterrupted()||out.size()+n>limit)throw new IllegalArgumentException();out.write(buf,0,n);}
                if(out.size()==0)throw new IllegalArgumentException();
                return new Part(name,mime,out.toByteArray());
            }finally{Arrays.fill(buf,(byte)0);}
        }
    }
    private static void wipe(ArrayList<Part> data){if(data!=null)for(Part p:data)Arrays.fill(p.bytes,(byte)0);}
    private void start(WebView view,Request request,String mode){
        running=true;target=view;final long ticket=++generation;
        timeout.postDelayed(deadline,30000);
        if(request.uris.isEmpty()){parts=new ArrayList<>();begin(ticket,view,mode,request.text);return;}
        final android.os.CancellationSignal signal=new android.os.CancellationSignal();readSignal=signal;
        readTask=worker.submit(()->{
            ArrayList<Part> result=new ArrayList<>();
            boolean ok=false;
            try{
                int remaining=MAX_TOTAL;
                for(Uri uri:request.uris){Part p=read(uri,remaining,signal);remaining-=p.bytes.length;result.add(p);}
                ok=true;
            }catch(Exception ignored){}
            final boolean complete=ok;
            activity.runOnUiThread(()->{
                if(!current(ticket,view)||!complete){wipe(result);if(ticket==generation){cancel();notice("Файлы недоступны или превышен лимит: 8 МиБ на файл, 16 МиБ всего.");}return;}
                parts=result;begin(ticket,view,mode,request.text);
            });
        });
    }
    private boolean current(long ticket,WebView view){return !closed&&running&&ticket==generation&&target==view&&gate.ready(view);}
    private void begin(long ticket,WebView view,String mode,String text){
        try{
            JSONArray list=new JSONArray();
            for(Part p:parts)list.put(new JSONObject().put("name",p.name).put("mime",p.mime).put("size",p.bytes.length));
            JSONObject data=new JSONObject().put("mode",mode).put("text",text).put("files",list);
            call(ticket,view,"begin("+JSONObject.quote(data.toString())+")",()->send(ticket,view,0,0),true);
        }catch(Exception e){cancel();notice("Не удалось подготовить импорт.");}
    }
    private void send(long ticket,WebView view,int index,int offset){
        if(!current(ticket,view)){cancel();return;}
        if(index==parts.size()){call(ticket,view,"finish()",()->{cancel();TodayWidget.refresh(activity);},false);return;}
        Part p=parts.get(index);
        if(offset==p.bytes.length){send(ticket,view,index+1,0);return;}
        int length=Math.min(CHUNK,p.bytes.length-offset);
        String encoded=Base64.encodeToString(p.bytes,offset,length,Base64.NO_WRAP);
        call(ticket,view,"chunk("+index+","+offset+","+JSONObject.quote(encoded)+")",()->send(ticket,view,index,offset+length),false);
    }
    private void call(long ticket,WebView view,String expression,Runnable next,boolean parse){
        if(!current(ticket,view)){cancel();return;}
        String expr=parse?expression.replace("begin(","begin(JSON.parse(")+")":expression;
        view.evaluateJavascript("Boolean(window.NPCoreNativeQuick&&window.NPCoreNativeQuick."+expr+")",result->{
            if(!current(ticket,view)){if(ticket==generation)cancel();return;}
            if(!"true".equals(result)){cancel();notice("Не удалось открыть форму. Закрой другие окна NPCore и повтори действие.");return;}
            next.run();
        });
    }
    void pause(){
        if(choice!=null){choice.dismiss();choice=null;}
        if(running)cancel();
    }
    void cancel(){
        generation++;running=false;timeout.removeCallbacks(deadline);
        if(readSignal!=null){readSignal.cancel();readSignal=null;}
        if(readTask!=null){readTask.cancel(true);readTask=null;}
        wipe(parts);parts=null;
        WebView view=target;target=null;
        if(view!=null&&gate.ready(view))view.evaluateJavascript("if(window.NPCoreNativeQuick)window.NPCoreNativeQuick.reset()",null);
    }
    void discard(){pending=null;if(choice!=null){choice.dismiss();choice=null;}cancel();}
    boolean hasPending(){return pending!=null;}
    void destroy(){closed=true;pending=null;pause();worker.shutdownNow();}
}

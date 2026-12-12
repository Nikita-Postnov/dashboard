package ru.npcore.app;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONObject;

/** Explicitly queued note/task creation. The same receipt is used after a lost response. */
final class OfflineQueue {
    private static final Object GUARD=new Object();
    private static final String ALIAS="npcore-offline-queue-v1";
    private static final int LIMIT=2*1024*1024, COUNT=50;
    private final Context context;
    private final AtomicFile file;
    OfflineQueue(Context c){
        context=c.getApplicationContext();
        file=new AtomicFile(new File(c.getNoBackupFilesDir(),"offline-queue-v1.bin"));
    }
    boolean exists(){
        synchronized(GUARD){return file.getBaseFile().exists()||new File(file.getBaseFile().getPath()+".bak").exists();}
    }
    private boolean permitted(){return new OfflineStore(context).lockEnabled();}
    private static KeyStore keys()throws Exception{
        KeyStore store=KeyStore.getInstance("AndroidKeyStore");store.load(null);return store;
    }
    private static SecretKey key(boolean create)throws Exception{
        SecretKey old=(SecretKey)keys().getKey(ALIAS,null);
        if(old!=null||!create)return old;
        KeyGenerator g=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).setRandomizedEncryptionRequired(true).build());
        return g.generateKey();
    }
    private static byte[] aad(String origin,String token)throws Exception{
        if(token==null||!token.matches("[A-Za-z0-9_-]{43}"))throw new IllegalArgumentException();
        return ("npcore-offline-queue-v1\n"+Api.origin(origin)+"\n"+token).getBytes(StandardCharsets.UTF_8);
    }
    private static boolean kind(String k){return "note".equals(k)||"todo".equals(k);}
    private static void validate(JSONArray rows)throws Exception{
        if(rows.length()>COUNT)throw new IllegalArgumentException("Too many drafts");
        java.util.HashSet<String> ids=new java.util.HashSet<>();
        for(int i=0;i<rows.length();i++){
            JSONObject row=rows.getJSONObject(i);
            String id=row.getString("request_id"),text=row.getString("text"),state=row.getString("state");
            if(!id.matches("[a-f0-9]{32}")||!ids.add(id)||!kind(row.getString("kind"))||
                text.trim().isEmpty()||text.length()>4000||
                !("waiting".equals(state)||"review".equals(state)||"error".equals(state)))
                throw new IllegalArgumentException("Invalid queue");
            if(row.has("record_id")!=row.has("revision") || (row.has("record_id") && (row.getLong("record_id")<=0 || !row.getString("revision").matches("[a-f0-9]{64}"))))
                throw new IllegalArgumentException("Invalid edit");
        }
    }
    private JSONArray read(String origin,String token)throws Exception{
        if(!permitted())throw new IllegalStateException("App lock required");
        if(!exists())return new JSONArray();
        if(file.getBaseFile().length()>LIMIT+28)throw new IllegalArgumentException("Queue too large");
        byte[] packed=file.readFully();
        if(packed.length<28||packed.length>LIMIT+28)throw new IllegalArgumentException();
        SecretKey secret=key(false);
        if(secret==null)throw new IllegalStateException("Queue key unavailable");
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,secret,new GCMParameterSpec(128,packed,0,12));
        cipher.updateAAD(aad(origin,token));
        byte[] raw=cipher.doFinal(packed,12,packed.length-12);
        try{
            JSONArray rows=new JSONArray(new String(raw,StandardCharsets.UTF_8));
            validate(rows);return rows;
        }finally{java.util.Arrays.fill(raw,(byte)0);}
    }
    private void write(String origin,String token,JSONArray rows)throws Exception{
        if(!permitted())throw new IllegalStateException("App lock required");
        validate(rows);
        if(rows.length()==0){discardAll();return;}
        byte[] raw=rows.toString().getBytes(StandardCharsets.UTF_8);
        if(raw.length>LIMIT)throw new IllegalArgumentException("Queue too large");
        try{
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE,key(true));
            cipher.updateAAD(aad(origin,token));
            byte[] sealed=cipher.doFinal(raw),iv=cipher.getIV();
            if(iv.length!=12)throw new IllegalStateException();
            FileOutputStream out=null;
            try{
                out=file.startWrite();out.write(iv);out.write(sealed);file.finishWrite(out);
            }catch(Exception e){if(out!=null)file.failWrite(out);throw e;}
        }finally{java.util.Arrays.fill(raw,(byte)0);}
    }
    JSONArray list(String origin,String token)throws Exception{synchronized(GUARD){return read(origin,token);}}
    String add(String origin,String token,String type,String text)throws Exception{
        synchronized(GUARD){
            if(!kind(type)||text==null||text.trim().isEmpty()||text.length()>4000)throw new IllegalArgumentException();
            JSONArray rows=read(origin,token);
            if(rows.length()>=COUNT)throw new IllegalStateException("Queue full");
            String id=UUID.randomUUID().toString().replace("-","");
            rows.put(new JSONObject().put("request_id",id).put("kind",type).put("text",text.trim()).put("state","waiting"));
            write(origin,token,rows);return id;
        }
    }
    String addEdit(String origin,String token,String type,String text,long rid,String revision)throws Exception{
        synchronized(GUARD){
            if(!kind(type)||text==null||text.trim().isEmpty()||text.length()>4000||rid<=0||revision==null||!revision.matches("[a-f0-9]{64}"))throw new IllegalArgumentException();
            JSONArray rows=read(origin,token);
            if(rows.length()>=COUNT)throw new IllegalStateException("Queue full");
            for(int i=0;i<rows.length();i++){
                JSONObject row=rows.getJSONObject(i);
                if(type.equals(row.getString("kind"))&&row.optLong("record_id",0)==rid)throw new IllegalStateException("Edit already queued");
            }
            String id=UUID.randomUUID().toString().replace("-","");
            rows.put(new JSONObject().put("request_id",id).put("kind",type).put("text",text.trim()).put("state","waiting")
                .put("record_id",rid).put("revision",revision));
            write(origin,token,rows);return id;
        }
    }
    void remove(String origin,String token,String id)throws Exception{
        synchronized(GUARD){
            JSONArray rows=read(origin,token);
            for(int i=0;i<rows.length();i++)if(id.equals(rows.getJSONObject(i).getString("request_id"))){
                rows.remove(i);write(origin,token,rows);return;
            }
        }
    }
    void discardAll(){
        synchronized(GUARD){
            file.delete();
            try{keys().deleteEntry(ALIAS);}catch(Exception ignored){}
        }
    }
    int sync(String origin,String token)throws Exception{
        // Call only from the application's serialized worker. A local deletion or
        // credential change must not be followed by recreation of the queue.
        int sent=0;
        for(int i=0;i<10;i++){
            JSONObject next=null;
            synchronized(GUARD){
                JSONArray rows=read(origin,token);
                for(int j=0;j<rows.length();j++)if("waiting".equals(rows.getJSONObject(j).getString("state"))){
                    next=rows.getJSONObject(j);break;
                }
            }
            if(next==null)break;
            JSONObject saved=new Credentials(context).load();
            if(saved==null||!origin.equals(saved.getString("origin"))||!token.equals(saved.getString("token")))break;
            String id=next.getString("request_id");
            JSONObject body=new JSONObject().put("kind",next.getString("kind")).put("text",next.getString("text")).put("request_id",id);
            if(next.has("record_id"))body.put("record_id",next.getLong("record_id")).put("revision",next.getString("revision"));
            String state=null;
            boolean ok=false;
            try{
                JSONObject result=(JSONObject)Api.request(origin,"offline-create",token,body);
                ok=result.optBoolean("ok",false)&&result.optLong("id",0)>0;
                if(!ok)break;
            }catch(Api.HttpError e){
                if(e.status==409)state="review";
                else if(e.status==404)state="review";
                else if(e.status==400||e.status==413||e.status==422)state="error";
                else throw e;
            }
            synchronized(GUARD){
                JSONArray rows=read(origin,token);
                boolean found=false;
                for(int j=0;j<rows.length();j++){
                    JSONObject current=rows.getJSONObject(j);
                    if(!id.equals(current.getString("request_id")))continue;
                    found=true;
                    if(ok)rows.remove(j);else current.put("state",state);
                    write(origin,token,rows);break;
                }
                if(found&&ok)sent++;
            }
        }
        return sent;
    }
}

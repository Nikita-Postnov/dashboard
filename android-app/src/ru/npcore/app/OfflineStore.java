package ru.npcore.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class OfflineStore {
    private static final Object GUARD = new Object();
    private static final String ALIAS = "npcore-offline-v1";
    private static final int LIMIT = 8*1024*1024;
    private static final long TTL = 24*60*60*1000L;
    private final Context context;
    private final SharedPreferences prefs;
    private final AtomicFile file;

    OfflineStore(Context context) {
        this.context = context.getApplicationContext();
        prefs = context.getSharedPreferences("npcore_native_privacy_v1", Context.MODE_PRIVATE);
        file = new AtomicFile(new File(context.getNoBackupFilesDir(), "offline-records-v1.bin"));
    }
    boolean owner() { return "ru.npcore.app".equals(context.getPackageName()); }
    boolean lockEnabled() { return owner() && prefs.getBoolean("lock", false); }
    boolean enabled() { return lockEnabled() && prefs.getBoolean("offline_records", false); }
    private static KeyStore keys() throws Exception {
        KeyStore store=KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return store;
    }
    private static SecretKey key(boolean create) throws Exception {
        SecretKey old=(SecretKey)keys().getKey(ALIAS,null);
        if(old!=null||!create)return old;
        KeyGenerator g=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).setRandomizedEncryptionRequired(true).build());
        return g.generateKey();
    }
    private static byte[] binding(String origin,String token) throws Exception {
        if(token==null||!token.matches("[A-Za-z0-9_-]{43}"))throw new IllegalArgumentException();
        return ("npcore-offline-v1\n"+Api.origin(origin)+"\n"+token).getBytes(StandardCharsets.UTF_8);
    }
    private int boot() {
        return android.provider.Settings.Global.getInt(context.getContentResolver(),android.provider.Settings.Global.BOOT_COUNT,-1);
    }
    private static void validate(JSONObject snapshot) throws Exception {
        if(snapshot.getInt("version")!=1||snapshot.getLong("updated")<=0)throw new IllegalArgumentException();
        for(String name:new String[]{"notes","tasks"}){
            JSONArray rows=snapshot.getJSONArray(name);
            if(rows.length()>("notes".equals(name)?50:200))throw new IllegalArgumentException();
            for(int i=0;i<rows.length();i++){
                JSONObject row=rows.getJSONObject(i);
                Object text=row.get("text");
                if(!(text instanceof String)||((String)text).length()>8000)throw new IllegalArgumentException();
            }
        }
    }
    void save(String origin,String token,JSONObject snapshot) throws Exception { synchronized(GUARD) {
        if(!enabled())throw new IllegalStateException("Offline disabled");
        validate(snapshot);
        long now=System.currentTimeMillis();
        int bootCount=boot();
        if(bootCount<0)throw new IllegalStateException("Boot identity unavailable");
        JSONObject wrapper=new JSONObject().put("wall",now).put("elapsed",SystemClock.elapsedRealtime())
            .put("boot",bootCount).put("snapshot",snapshot);
        byte[] raw=wrapper.toString().getBytes(StandardCharsets.UTF_8);
        if(raw.length>LIMIT)throw new IllegalArgumentException("Snapshot too large");
        try{
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE,key(true));
            cipher.updateAAD(binding(origin,token));
            byte[] sealed=cipher.doFinal(raw);
            byte[] iv=cipher.getIV();
            if(iv.length!=12)throw new IllegalStateException();
            FileOutputStream out=null;
            try{
                out=file.startWrite();
                out.write(iv);
                out.write(sealed);
                file.finishWrite(out);
            }catch(Exception e){if(out!=null)file.failWrite(out);throw e;}
        }finally{java.util.Arrays.fill(raw,(byte)0);}
    }}
    JSONObject load(String origin,String token) throws Exception { synchronized(GUARD) {
        if(!enabled())return null;
        if(!file.getBaseFile().exists()&&!new File(file.getBaseFile().getPath()+".bak").exists())return null;
        try{
            if(file.getBaseFile().length()>LIMIT+28)throw new IllegalArgumentException();
            byte[] packed=file.readFully();
            if(packed.length<28||packed.length>LIMIT+28)throw new IllegalArgumentException();
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            SecretKey secret=key(false);
            if(secret==null)throw new IllegalStateException();
            cipher.init(Cipher.DECRYPT_MODE,secret,new GCMParameterSpec(128,packed,0,12));
            cipher.updateAAD(binding(origin,token));
            byte[] raw=cipher.doFinal(packed,12,packed.length-12);
            try{
                JSONObject wrapper=new JSONObject(new String(raw,StandardCharsets.UTF_8));
                long age=System.currentTimeMillis()-wrapper.getLong("wall");
                long elapsed=SystemClock.elapsedRealtime()-wrapper.getLong("elapsed");
                int bootCount=boot();
                if(bootCount<0||wrapper.getInt("boot")!=bootCount||age<0||age>TTL||elapsed<0||elapsed>TTL){
                    clearData();return null;
                }
                JSONObject result=wrapper.getJSONObject("snapshot");
                validate(result);return result;
            }finally{java.util.Arrays.fill(raw,(byte)0);}
        }catch(Exception e){clearData();throw e;}
    }}
    boolean enable(){ synchronized(GUARD){
        return lockEnabled()&&prefs.edit().putBoolean("offline_records",true).commit();
    }}
    void disable(){ synchronized(GUARD){
        prefs.edit().remove("offline_records").commit();
        clearData();
    }}
    void clearData(){ synchronized(GUARD){
        file.delete();
        try{keys().deleteEntry(ALIAS);}catch(Exception ignored){}
    }}
}

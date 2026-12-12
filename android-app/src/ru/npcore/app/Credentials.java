package ru.npcore.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

final class Credentials {
    private static final String ALIAS = "npcore-app-session-v1";
    private final SharedPreferences prefs;
    Credentials(Context context) {
        prefs = context.getSharedPreferences("session", Context.MODE_PRIVATE);
    }
    private SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey existing = (SecretKey) store.getKey(ALIAS, null);
        if (existing != null || !create) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }
    void save(String origin, String token) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        JSONObject value = new JSONObject().put("origin", origin).put("token", token);
        byte[] ciphertext = cipher.doFinal(value.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
        if (!prefs.edit().putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
            .putString("data", Base64.encodeToString(ciphertext, Base64.NO_WRAP)).commit())
            throw new java.io.IOException("Storage failed");
    }
    void savePending(String proof,long until) throws Exception {
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,key(true));
        byte[] raw=new JSONObject().put("proof",proof).put("until",until).toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
        try{
            byte[] encrypted=cipher.doFinal(raw);
            if(!prefs.edit().putString("link_iv",Base64.encodeToString(cipher.getIV(),Base64.NO_WRAP))
                .putString("link_data",Base64.encodeToString(encrypted,Base64.NO_WRAP)).commit())throw new java.io.IOException("Storage failed");
        }finally{java.util.Arrays.fill(raw,(byte)0);}
    }
    JSONObject loadPending() throws Exception {
        String data=prefs.getString("link_data",null);
        if(data==null)return null;
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,key(false),new GCMParameterSpec(128,Base64.decode(prefs.getString("link_iv",""),Base64.NO_WRAP)));
        byte[] raw=cipher.doFinal(Base64.decode(data,Base64.NO_WRAP));
        try{
            JSONObject value=new JSONObject(new String(raw,java.nio.charset.StandardCharsets.UTF_8));
            long remaining=value.getLong("until")-System.currentTimeMillis();
            if(remaining<=0||remaining>300000||!value.getString("proof").matches("[A-Za-z0-9_-]{43}")){clearPending();return null;}
            return value;
        }finally{java.util.Arrays.fill(raw,(byte)0);}
    }
    void clearPending(){prefs.edit().remove("link_iv").remove("link_data").commit();}
    JSONObject load() throws Exception {
        String data = prefs.getString("data", null);
        if (data == null) return null;
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128,
            Base64.decode(prefs.getString("iv", ""), Base64.NO_WRAP)));
        return new JSONObject(new String(cipher.doFinal(Base64.decode(data, Base64.NO_WRAP)),
            java.nio.charset.StandardCharsets.UTF_8));
    }
    void clear() throws Exception {
        if (!prefs.edit().clear().commit()) throw new java.io.IOException("Storage failed");
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        store.deleteEntry(ALIAS);
    }
}

package ru.npcore.widget;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** Tokens and the small offline snapshot are encrypted with a non-exportable key. */
final class Store {
    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore"); ks.load(null);
        if (ks.containsAlias("npcore-widget")) return (SecretKey)ks.getKey("npcore-widget", null);
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder("npcore-widget", KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return gen.generateKey();
    }
    static synchronized JSONObject get(Context context, int id) {
        try {
            String value = context.getSharedPreferences("widgets", Context.MODE_PRIVATE).getString("w" + id, "");
            if (value.isEmpty()) return null;
            String[] parts = value.split(":");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
            return new JSONObject(new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8));
        } catch (Exception error) { return null; }
    }
    static synchronized void put(Context context, int id, JSONObject value) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.ENCRYPT_MODE, key());
        String encoded = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":"
                + Base64.encodeToString(cipher.doFinal(value.toString().getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
        if (!context.getSharedPreferences("widgets", Context.MODE_PRIVATE).edit().putString("w" + id, encoded).commit())
            throw new IllegalStateException("Не удалось сохранить подключение");
    }
    static synchronized boolean saveCurrent(Context context, int id, String generation, JSONObject value) throws Exception {
        JSONObject now = get(context, id);
        if (now == null || !Protocol.current(now.optString("generation"), generation)) return false;
        // Background sync may have read the config before an add attempt started or completed.
        if (now.has("pending_add")) value.put("pending_add", now.getJSONObject("pending_add"));
        else value.remove("pending_add");
        for (String field : new String[]{"push_token","push_available","device_id"}) {
            if (now.has(field)) value.put(field,now.get(field)); else value.remove(field);
        }
        put(context, id, value); return true;
    }
    static synchronized boolean savePush(Context context, int id, String generation, JSONObject value) throws Exception {
        JSONObject now = get(context,id);
        if (now == null || !Protocol.current(now.optString("generation"),generation)) return false;
        for (String field : new String[]{"push_token","push_available","device_id"}) {
            if (value.has(field)) now.put(field,value.get(field));
        }
        put(context,id,now); return true;
    }
    static synchronized void remove(Context context, int id) {
        context.getSharedPreferences("widgets", Context.MODE_PRIVATE).edit().remove("w" + id).commit();
    }
    static synchronized void removeCurrent(Context context, int id, String generation) {
        JSONObject now = get(context, id);
        if (now != null && Protocol.current(now.optString("generation"), generation)) remove(context, id);
    }
    static synchronized JSONObject prepareAdd(Context context, int id, String generation, String text) throws Exception {
        JSONObject now = get(context, id);
        if (now == null || !Protocol.current(now.optString("generation"), generation))
            throw new IllegalStateException("Подключение изменилось");
        JSONObject pending = now.optJSONObject("pending_add");
        if (pending == null) {
            pending = new JSONObject().put("text", text).put("request_id", java.util.UUID.randomUUID().toString().replace("-", ""));
            now.put("pending_add", pending); put(context, id, now);
        }
        return pending;
    }
    static synchronized void clearAdd(Context context, int id, String generation, String requestId) throws Exception {
        JSONObject now = get(context, id);
        if (now == null || !Protocol.current(now.optString("generation"), generation)) return;
        JSONObject pending = now.optJSONObject("pending_add");
        if (pending != null && requestId.equals(pending.optString("request_id"))) {
            now.remove("pending_add"); put(context, id, now);
        }
    }
}

package ru.npcore.app;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.JsPromptResult;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.function.BooleanSupplier;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** Vault-only, auth-per-use storage. No passcode fallback or plaintext persistence. */
final class VaultBiometrics {
    private static final String PREFS = "npcore_vault_bio_v1";
    private static final String PREFIX = "npcore.vault.bio.v1.";
    private final Activity activity;
    private final SharedPreferences prefs;
    private CancellationSignal cancellation;
    private JsPromptResult pending;
    private byte[] pendingBytes;

    VaultBiometrics(Activity activity) {
        this.activity = activity;
        prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
    private static KeyStore keys() throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        return keys;
    }
    private static String alias(String origin, String pairing) throws Exception {
        if (origin == null || pairing == null || !pairing.matches("[A-Za-z0-9_-]{43}"))
            throw new IllegalArgumentException();
        byte[] digest = MessageDigest.getInstance("SHA-256").digest((origin+"\n"+pairing).getBytes(StandardCharsets.UTF_8));
        return PREFIX + Base64.encodeToString(digest, Base64.URL_SAFE|Base64.NO_WRAP|Base64.NO_PADDING);
    }
    static void forget(Context context, String origin, String pairing) throws Exception {
        String name = alias(origin, pairing);
        keys().deleteEntry(name);
        if (!context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(name).commit())
            throw new IllegalStateException("Cannot clear biometric record");
    }
    private boolean available() {
        if (Build.VERSION.SDK_INT < 30) return false;
        try {
            BiometricManager manager = activity.getSystemService(BiometricManager.class);
            return manager != null && manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                == BiometricManager.BIOMETRIC_SUCCESS;
        } catch (Exception e) { return false; }
    }
    private static SecretKey createKey(String name) throws Exception {
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(name, KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setUserAuthenticationRequired(true)
            .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
            .setInvalidatedByBiometricEnrollment(true).build());
        return generator.generateKey();
    }
    private static String enc(byte[] bytes) { return Base64.encodeToString(bytes, Base64.NO_WRAP); }
    private static byte[] dec(String value) { return Base64.decode(value, Base64.NO_WRAP); }
    private static boolean validToken(String value) {
        if (value == null || value.length() > 256) return false;
        byte[] decoded = null;
        try {
            JSONObject o = new JSONObject(value);
            if (o.length()!=2 || o.getInt("v")!=1) return false;
            String k = o.getString("k");
            if (!k.matches("[A-Za-z0-9+/]{43}=")) return false;
            decoded = dec(k);
            return decoded.length==32 && enc(decoded).equals(k);
        } catch (Exception e) { return false; }
        finally { if(decoded!=null) Arrays.fill(decoded,(byte)0); }
    }
    private boolean saved(String name) throws Exception {
        return prefs.contains(name) && keys().containsAlias(name);
    }
    void cancel() {
        CancellationSignal signal = cancellation;
        finish("");
        if(signal!=null) signal.cancel();
    }
    private void finish(String response) {
        JsPromptResult result = pending;
        pending = null;
        cancellation = null;
        if(pendingBytes!=null) Arrays.fill(pendingBytes,(byte)0);
        pendingBytes = null;
        if(result!=null) try { result.confirm(response); } catch(Exception ignored) {}
    }
    void handle(String origin, String pairing, String value, JsPromptResult result, BooleanSupplier trusted) {
        if (pending != null || !trusted.getAsBoolean() || value.length()>1024) { result.cancel(); return; }
        try {
            JSONObject command = new JSONObject(value);
            String action = command.getString("action");
            String name = alias(origin,pairing);
            if ("status".equals(action)) {
                result.confirm(new JSONObject().put("available",available()).put("saved",saved(name)).toString());
                return;
            }
            if ("erase".equals(action)) {
                forget(activity,origin,pairing);
                result.confirm("ok");
                return;
            }
            boolean store = "store".equals(action);
            if ((!store && !"authenticate".equals(action)) || !available()) { result.confirm(""); return; }
            String supplied = store ? command.getString("token") : "";
            if (store && !validToken(supplied)) { result.confirm(""); return; }
            if (!store && !saved(name)) { result.confirm(""); return; }
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            SecretKey key = (SecretKey) keys().getKey(name,null);
            byte[] input;
            if (store) {
                if(key==null) key=createKey(name);
                try { cipher.init(Cipher.ENCRYPT_MODE,key); }
                catch(KeyPermanentlyInvalidatedException e) {
                    forget(activity,origin,pairing);
                    cipher=Cipher.getInstance("AES/GCM/NoPadding");
                    cipher.init(Cipher.ENCRYPT_MODE,createKey(name));
                }
                input=supplied.getBytes(StandardCharsets.UTF_8);
            } else {
                JSONObject record=new JSONObject(prefs.getString(name,""));
                byte[] iv=dec(record.getString("iv"));
                input=dec(record.getString("ciphertext"));
                if(iv.length!=12 || input.length<17 || input.length>272) { result.confirm(""); return; }
                try { cipher.init(Cipher.DECRYPT_MODE,key,new GCMParameterSpec(128,iv)); }
                catch(KeyPermanentlyInvalidatedException e) { forget(activity,origin,pairing); result.confirm(""); return; }
            }
            pendingBytes=input; pending=result;
            final CancellationSignal signal=new CancellationSignal();
            cancellation=signal;
            final Cipher operation=cipher;
            final java.util.concurrent.Executor executor=activity.getMainExecutor();
            BiometricPrompt prompt=new BiometricPrompt.Builder(activity)
                .setTitle(store?"NPCore — включение биометрии":"NPCore — Пароли")
                .setSubtitle(store?"Подтверди сохранение ключа хранилища":"Подтверди доступ к хранилищу")
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                .setConfirmationRequired(true)
                .setNegativeButton("Отмена",executor,(dialog,which)->{if(cancellation==signal)cancel();})
                .build();
            prompt.authenticate(new BiometricPrompt.CryptoObject(operation),signal,executor,
                new BiometricPrompt.AuthenticationCallback() {
                    @Override public void onAuthenticationError(int code,CharSequence message) {
                        if(cancellation==signal) finish("");
                    }
                    @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult auth) {
                        if(cancellation!=signal || pending!=result) return;
                        byte[] output=null;
                        try {
                            if(!trusted.getAsBoolean() || signal.isCanceled() || auth.getCryptoObject()==null ||
                                auth.getCryptoObject().getCipher()==null) { finish(""); return; }
                            Cipher authenticated=auth.getCryptoObject().getCipher();
                            // AAD is submitted only after the per-use operation is authorized.
                            authenticated.updateAAD(name.getBytes(StandardCharsets.UTF_8));
                            output=authenticated.doFinal(pendingBytes);
                            if(store) {
                                String record=new JSONObject().put("iv",enc(authenticated.getIV())).put("ciphertext",enc(output)).toString();
                                finish(prefs.edit().putString(name,record).commit()?"ok":"");
                            } else {
                                String unlocked=new String(output,StandardCharsets.UTF_8);
                                finish(validToken(unlocked)?unlocked:"");
                            }
                        } catch(Exception e) { finish(""); }
                        finally { if(output!=null) Arrays.fill(output,(byte)0); }
                    }
                });
        } catch(Exception e) {
            if(pending==result) cancel(); else result.cancel();
        }
    }
}

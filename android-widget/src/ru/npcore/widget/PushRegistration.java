package ru.npcore.widget;

import android.content.Context;
import com.google.android.gms.tasks.Tasks;
import com.google.android.gms.common.GoogleApiAvailabilityLight;
import com.google.android.gms.common.ConnectionResult;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

final class PushRegistration {
    private static final java.util.concurrent.ExecutorService EXECUTOR = java.util.concurrent.Executors.newSingleThreadExecutor();
    private static final java.util.concurrent.atomic.AtomicBoolean QUEUED = new java.util.concurrent.atomic.AtomicBoolean();
    static void schedule(Context context) {
        if (!QUEUED.compareAndSet(false,true)) return;
        Context app = context.getApplicationContext();
        EXECUTOR.execute(() -> {
            try { for (int id : Widget.ids(app)) register(app,id); }
            finally { QUEUED.set(false); }
        });
    }
    /** FCM registration must never stall manual refresh or item actions. */
    static void register(Context context, int id) {
        JSONObject config = Store.get(context, id); if (config == null) return;
        String generation = config.optString("generation");
        if (GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context) != ConnectionResult.SUCCESS) return;
        try {
            String token = Tasks.await(FirebaseMessaging.getInstance().getToken(), 15, TimeUnit.SECONDS);
            if (token.equals(config.optString("push_token")) && config.optBoolean("push_available")) return;
            JSONObject reply = Api.call(config.getString("origin"), config.getString("token"),
                    "/api/widget/push", "POST", new JSONObject().put("token", token));
            config.put("push_token", token).put("push_available", reply.optBoolean("push_available"))
                    .put("device_id", reply.getString("device_id"));
            Store.savePush(context, id, generation, config);
        } catch (Exception ignored) { /* Manual/periodic refresh remains available; never log tokens. */ }
        Widget.render(context, id);
    }
}

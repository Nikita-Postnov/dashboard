package ru.npcore.widget;

import android.content.Context;
import com.google.android.gms.tasks.Tasks;
import com.google.android.gms.common.GoogleApiAvailabilityLight;
import com.google.android.gms.common.ConnectionResult;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

final class PushRegistration {
    /** Runs only on Sync.EXECUTOR. The periodic job remains a recovery path. */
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
            Store.saveCurrent(context, id, generation, config);
        } catch (Exception ignored) { /* Manual/periodic refresh remains available; never log tokens. */ }
        Widget.render(context, id);
    }
}

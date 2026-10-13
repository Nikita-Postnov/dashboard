package ru.npcore.widget;

import android.content.Context;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

/** Push is an invalidation hint, never credentials or list contents. */
public final class Push extends FirebaseMessagingService {
    @Override public void onMessageReceived(RemoteMessage message) { changed(this, message.getData()); }
    @Override public void onNewToken(String token) { refreshAll(this); }
    @Override public void onDeletedMessages() { refreshAll(this); }
    static void refreshAll(Context context) {
        for (int id : Widget.ids(context)) if (Store.get(context, id) != null) SyncJob.now(context, id, null);
    }
    static void changed(Context context, Map<String, String> data) {
        if (!"list_changed".equals(data.get("event"))) return;
        String origin = null;
        for (int id : Widget.ids(context)) {
            org.json.JSONObject config = Store.get(context, id);
            if (config != null && !config.optString("device_id").isEmpty()
                    && config.optString("device_id").equals(data.get("device"))) origin = config.optString("origin");
        }
        if (origin == null) return;
        // One collapse key is shared by this installation. Refresh every connected
        // list at the same server so collapsing several changes cannot miss a list.
        for (int id : Widget.ids(context)) {
            org.json.JSONObject config = Store.get(context, id);
            if (config != null && origin.equals(config.optString("origin"))) SyncJob.now(context, id, null);
        }
    }
}

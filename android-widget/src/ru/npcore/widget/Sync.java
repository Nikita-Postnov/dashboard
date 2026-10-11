package ru.npcore.widget;

import android.content.Context;
import android.content.Intent;
import java.text.DateFormat;
import java.util.Date;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

final class Sync {
    static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    static final int MAX_MEMBERS = 50;
    static boolean refresh(Context context, int id, Intent action) {
        JSONObject config = Store.get(context, id);
        if (config == null) { Widget.render(context, id); return false; }
        String generation = config.optString("generation");
        if (action != null && !Protocol.current(generation, action.getStringExtra("generation"))) return false;
        String warning = "";
        boolean saved = false;
        try {
            if (action != null && Widget.MARK.equals(action.getAction())) {
                try {
                    Api.call(config.getString("origin"), config.getString("token"), "/api/widget/items/" + action.getLongExtra("item", 0), "POST",
                            new JSONObject().put("done", action.getBooleanExtra("done", false)).put("version", action.getIntExtra("version", 0)));
                } catch (Api.Failure failure) {
                    if (failure.status == 409 || failure.status == 404) warning = "Список изменился — проверить пункт";
                    else throw failure;
                }
            }
            JSONObject data = Api.call(config.getString("origin"), config.getString("token"), "/api/widget/list", "GET", null);
            if (data.getLong("id") != config.getLong("list_id") || data.getJSONArray("items").length() > 300)
                throw new IllegalStateException("Неверный список");
            // Older servers omit members; a malformed value is dropped instead of failing the refresh.
            if (data.has("members") && (data.optJSONArray("members") == null || data.getJSONArray("members").length() > MAX_MEMBERS))
                data.remove("members");
            config.put("snapshot", data).put("title", data.getString("title")).put("status", warning)
                    .put("seen", System.currentTimeMillis());
            saved = Store.saveCurrent(context, id, generation, config);
        } catch (Api.Failure failure) {
            if (failure.status == 401 || failure.status == 403) Store.removeCurrent(context, id, generation);
            else error(context, id, generation, config, action != null && Widget.MARK.equals(action.getAction())
                    ? "Не удалось отметить — обновить и повторить" : "Нет связи");
        } catch (Exception error) {
            error(context, id, generation, config, action != null && Widget.MARK.equals(action.getAction())
                    ? "Не удалось подтвердить отметку — обновить" : "Нет связи");
        }
        Widget.render(context, id);
        PushRegistration.schedule(context);
        return saved;
    }
    private static void error(Context context, int id, String generation, JSONObject config, String message) {
        try { config.put("status", message); Store.saveCurrent(context, id, generation, config); }
        catch (Exception ignored) { /* Never log credentials or cache contents. */ }
    }
    static String status(JSONObject config) {
        if (config == null) return "Нажать на заголовок и подключить список";
        String value = config.optString("status");
        long seen = config.optLong("seen");
        String last = seen == 0 ? "Ещё не обновлён" : "Обновлён " + DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(new Date(seen));
        String push = config.optBoolean("push_available") ? "" : " · Пока по таймеру";
        return (value.isEmpty() ? last : value + " · " + last) + push;
    }
    static void disconnect(JSONObject config) {
        if (config == null) return;
        try { Api.call(config.getString("origin"), config.getString("token"), "/api/widget/disconnect", "POST", null); }
        catch (Exception ignored) { /* User can also revoke from MiniApp if offline. */ }
    }
}

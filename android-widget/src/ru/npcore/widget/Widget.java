package ru.npcore.widget;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.widget.RemoteViews;
import org.json.JSONObject;

public final class Widget extends AppWidgetProvider {
    static final String REFRESH = "ru.npcore.widget.REFRESH", MARK = "ru.npcore.widget.MARK";
    static final String ADD = "ru.npcore.widget.ADD", ITEM = "ru.npcore.widget.ITEM";
    static int[] ids(Context context) { return AppWidgetManager.getInstance(context).getAppWidgetIds(new ComponentName(context, Widget.class)); }
    static Intent target(Context context, Class<?> type, int id, String generation) {
        return new Intent(context, type).setData(Uri.parse("npcore://widget/" + id + "/" + generation))
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id).putExtra("generation", generation);
    }
    static void render(Context context, int id) {
        JSONObject config = Store.get(context, id);
        String generation = config == null ? "new" : config.optString("generation");
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget);
        views.setTextViewText(R.id.title, config == null ? "Подключить список" : config.optString("title", "Общий список"));
        String members = Protocol.members(memberNames(config));
        views.setTextViewText(R.id.members, members == null ? "" : members);
        views.setContentDescription(R.id.members, members == null ? null : "Участники: " + members.substring(members.indexOf(' ') + 1));
        views.setViewVisibility(R.id.members, members == null ? android.view.View.GONE : android.view.View.VISIBLE);
        views.setTextViewText(R.id.status, Sync.status(config));
        views.setTextViewText(R.id.empty, config == null ? "Открыть MiniApp → Общие → список → На рабочий стол Android" : "Пока пусто");
        views.setOnClickPendingIntent(R.id.title, PendingIntent.getActivity(context, id,
                target(context, Configure.class, id, generation), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        // A launcher tap is foreground work; ordinary jobs can be postponed by power restrictions.
        views.setOnClickPendingIntent(R.id.refresh, PendingIntent.getActivity(context, id,
                target(context, Refresh.class, id, generation).setAction(REFRESH), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        views.setOnClickPendingIntent(R.id.add, PendingIntent.getActivity(context, id,
                target(context, EditItem.class, id, generation).setAction(ADD), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        views.setViewVisibility(R.id.add, config == null ? android.view.View.GONE : android.view.View.VISIBLE);
        views.setRemoteAdapter(R.id.list, target(context, Rows.class, id, generation));
        views.setEmptyView(R.id.list, R.id.empty);
        int mutable = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
        views.setPendingIntentTemplate(R.id.list, PendingIntent.getActivity(context, id,
                target(context, EditItem.class, id, generation).setAction(ITEM), PendingIntent.FLAG_UPDATE_CURRENT | mutable));
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        manager.updateAppWidget(id, views); manager.notifyAppWidgetViewDataChanged(id, R.id.list);
    }
    /** Names come from the encrypted snapshot, so the line also works offline. */
    static String[] memberNames(JSONObject config) {
        JSONObject snapshot = config == null ? null : config.optJSONObject("snapshot");
        org.json.JSONArray values = snapshot == null ? null : snapshot.optJSONArray("members");
        if (values == null) return null;
        String[] names = new String[Math.min(values.length(), Sync.MAX_MEMBERS)];
        for (int i = 0; i < names.length; i++) names[i] = values.optString(i, "");
        return names;
    }
    @Override public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (!REFRESH.equals(intent.getAction()) && !MARK.equals(intent.getAction())) return;
        int id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        boolean exists = false; for (int value : ids(context)) if (value == id) exists = true;
        if (!exists) return;
        SyncJob.now(context, id, intent);
    }
    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        SyncJob.schedule(context);
        for (int id : ids) render(context, id);
        for (int id : ids) SyncJob.now(context, id, null);
    }
    @Override public void onDeleted(Context context, int[] ids) {
        for (int id : ids) {
            JSONObject previous = Store.get(context, id); Store.remove(context, id);
            Sync.EXECUTOR.execute(() -> Sync.disconnect(previous));
        }
    }
    @Override public void onDisabled(Context context) { SyncJob.cancel(context); }
}

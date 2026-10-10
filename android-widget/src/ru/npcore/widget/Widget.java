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
        views.setTextViewText(R.id.status, Sync.status(config));
        views.setTextViewText(R.id.empty, config == null ? "Открыть MiniApp → Общие → список → На рабочий стол Android" : "Пока пусто");
        views.setOnClickPendingIntent(R.id.title, PendingIntent.getActivity(context, id,
                target(context, Configure.class, id, generation), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        views.setOnClickPendingIntent(R.id.refresh, PendingIntent.getBroadcast(context, id,
                target(context, Widget.class, id, generation).setAction(REFRESH), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        views.setRemoteAdapter(R.id.list, target(context, Rows.class, id, generation));
        views.setEmptyView(R.id.list, R.id.empty);
        int mutable = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
        views.setPendingIntentTemplate(R.id.list, PendingIntent.getBroadcast(context, id,
                target(context, Widget.class, id, generation).setAction(MARK), PendingIntent.FLAG_UPDATE_CURRENT | mutable));
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        manager.updateAppWidget(id, views); manager.notifyAppWidgetViewDataChanged(id, R.id.list);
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

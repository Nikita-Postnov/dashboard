package ru.npcore.widget;

import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.graphics.Bitmap;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;
import org.json.JSONArray;
import org.json.JSONObject;

public final class Rows extends RemoteViewsService {
    @Override public RemoteViewsFactory onGetViewFactory(Intent intent) {
        final int id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, -1);
        final String generation = intent.getStringExtra("generation");
        return new RemoteViewsFactory() {
            private JSONArray items = new JSONArray();
            public void onCreate() { onDataSetChanged(); }
            public void onDestroy() { items = new JSONArray(); }
            public void onDataSetChanged() {
                JSONObject config = Store.get(Rows.this, id);
                JSONObject snapshot = config == null || !Protocol.current(config.optString("generation"), generation) ? null : config.optJSONObject("snapshot");
                JSONArray values = snapshot == null ? null : snapshot.optJSONArray("items");
                items = values == null ? new JSONArray() : values;
            }
            public int getCount() { return items.length(); }
            public RemoteViews getViewAt(int position) {
                JSONObject item = items.optJSONObject(position); if (item == null) return null;
                boolean done = item.optInt("done") != 0;
                RemoteViews row = new RemoteViews(getPackageName(), R.layout.row);
                row.setTextViewText(R.id.text, item.optString("text"));
                Bitmap preview = Previews.decode(item.optString("image_preview"));
                row.setImageViewBitmap(R.id.image_preview, preview);
                row.setViewVisibility(R.id.image_preview, preview == null ? View.GONE : View.VISIBLE);
                row.setContentDescription(R.id.image_preview, "Открыть изображение: " + item.optString("text"));
                // Постнов Никита
                // Нажатие на фотографию открывает просмотр вместо отметки пункта.
                row.setOnClickFillInIntent(R.id.image_preview,
                        new Intent().putExtra("item", item.optLong("id"))
                                .putExtra("operation", "image"));
                row.setTextViewText(R.id.check, done ? "✓" : "○");
                row.setTextColor(R.id.text, done ? 0xff9eacbe : 0xffffffff);
                row.setContentDescription(R.id.row, (done ? "Вернуть: " : "Отметить: ") + item.optString("text"));
                row.setOnClickFillInIntent(R.id.row, new Intent().putExtra("item", item.optLong("id"))
                        .putExtra("operation", "mark").putExtra("done", !done).putExtra("version", item.optInt("version")));
                row.setContentDescription(R.id.delete, "Удалить: " + item.optString("text"));
                row.setOnClickFillInIntent(R.id.delete, new Intent().putExtra("item", item.optLong("id"))
                        .putExtra("operation", "delete").putExtra("version", item.optInt("version")));
                return row;
            }
            public RemoteViews getLoadingView() { return null; }
            public int getViewTypeCount() { return 1; }
            public long getItemId(int position) { JSONObject item = items.optJSONObject(position); return item == null ? position : item.optLong("id"); }
            public boolean hasStableIds() { return true; }
        };
    }
}

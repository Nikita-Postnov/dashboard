package ru.npcore.widget;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.os.Bundle;
import android.view.WindowManager;
import org.json.JSONObject;

/** Invisible foreground refresh: launcher taps stay independent of job/Doze scheduling. */
public final class Refresh extends Activity {
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        overridePendingTransition(0, 0);
        // Keep the launcher visible and interactive while the request runs.
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE);
        WindowManager.LayoutParams attributes = getWindow().getAttributes();
        attributes.alpha = 0f;
        attributes.dimAmount = 0f;
        getWindow().setAttributes(attributes);
        final int id = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        String generation = getIntent().getStringExtra("generation");
        boolean exists = false; for (int value : Widget.ids(this)) if (value == id) exists = true;
        JSONObject config = Store.get(this, id);
        if (!exists || config == null || !Protocol.current(config.optString("generation"), generation)) {
            finish(); return;
        }
        android.content.Context app = getApplicationContext();
        android.content.Intent action = new android.content.Intent(Widget.REFRESH).putExtra("generation", generation);
        Sync.EXECUTOR.execute(() -> {
            try { Sync.refresh(app, id, action); }
            finally { runOnUiThread(() -> { if (!isDestroyed()) finish(); }); }
        });
    }

    @Override public void finish() {
        super.finish();
        overridePendingTransition(0, 0);
    }
}

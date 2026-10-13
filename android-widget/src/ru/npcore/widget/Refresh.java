package ru.npcore.widget;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.os.Bundle;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONObject;

/** A real launcher tap refreshes in the foreground, independent of job/Doze scheduling. */
public final class Refresh extends Activity {
    private TextView status;
    private Button retry;
    private int id;
    private String generation;
    private boolean busy;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        setFinishOnTouchOutside(false);
        id = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        generation = getIntent().getStringExtra("generation");
        LinearLayout box = new LinearLayout(this); box.setOrientation(LinearLayout.VERTICAL);
        int pad = (int)(20 * getResources().getDisplayMetrics().density); box.setPadding(pad,pad,pad,pad);
        status = new TextView(this); status.setTextSize(16); box.addView(status);
        retry = new Button(this); retry.setText("Повторить"); retry.setOnClickListener(view -> refresh()); box.addView(retry);
        Button close = new Button(this); close.setText("Закрыть"); close.setOnClickListener(view -> finish()); box.addView(close);
        setContentView(box); refresh();
    }

    private void refresh() {
        if (busy) return;
        boolean exists = false; for (int value : Widget.ids(this)) if (value == id) exists = true;
        JSONObject config = Store.get(this,id);
        if (!exists || config == null || !Protocol.current(config.optString("generation"),generation)) {
            status.setText("Подключение изменилось. Подключить список заново"); retry.setEnabled(false); return;
        }
        busy = true; retry.setEnabled(false); status.setText("Обновляю список…");
        android.content.Context app = getApplicationContext();
        android.content.Intent action = new android.content.Intent(Widget.REFRESH).putExtra("generation",generation);
        Sync.EXECUTOR.execute(() -> {
            boolean ok = Sync.refresh(app,id,action);
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                busy = false;
                if (ok) { finish(); return; }
                JSONObject current = Store.get(app,id);
                status.setText(current == null ? "Нет доступа. Подключить список заново" : Sync.status(current));
                retry.setEnabled(current != null && Protocol.current(current.optString("generation"),generation));
            });
        });
    }
}

package ru.npcore.widget;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.UUID;
import org.json.JSONObject;

public final class Configure extends Activity {
    private int id;
    private EditText input;
    private TextView status;
    private Button connect;
    private boolean busy;
    private int dp(int value) { return (int)(getResources().getDisplayMetrics().density * value + .5f); }
    private TextView text(LinearLayout parent, String value, int size) {
        TextView view = new TextView(this); view.setText(value); view.setTextSize(size); view.setTextColor(Color.WHITE);
        view.setPadding(0, dp(10), 0, dp(10)); parent.addView(view); return view;
    }
    private Button button(LinearLayout parent, String value) {
        Button view = new Button(this); view.setText(value); parent.addView(view); return view;
    }
    private boolean exists() { for (int value : Widget.ids(this)) if (value == id) return true; return false; }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state); setResult(RESULT_CANCELED);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        id = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        ScrollView scroll = new ScrollView(this); scroll.setFillViewport(true); scroll.setBackgroundColor(0xff192331);
        LinearLayout layout = new LinearLayout(this); layout.setOrientation(LinearLayout.VERTICAL); layout.setPadding(dp(24), dp(20), dp(24), dp(24));
        scroll.addView(layout); setContentView(scroll);
        scroll.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom()); return insets;
        });
        scroll.requestApplyInsets();
        text(layout, "Общий список", 26);
        if (id == AppWidgetManager.INVALID_APPWIDGET_ID || !exists()) {
            text(layout, "Добавить виджет на рабочий стол. Затем в MiniApp открыть Общие → нужный список → На рабочий стол Android и создать код подключения.", 16);
            button(layout, "Добавить виджет").setOnClickListener(v -> {
                AppWidgetManager manager = AppWidgetManager.getInstance(this);
                if (manager.isRequestPinAppWidgetSupported()) manager.requestPinAppWidget(new ComponentName(this, Widget.class), null, null);
                else new android.app.AlertDialog.Builder(this).setMessage("Удержать пустое место на рабочем столе → Виджеты → NPCore — общий список.").setPositiveButton("Ок", null).show();
            });
            for (int widget : Widget.ids(this)) {
                JSONObject config = Store.get(this, widget);
                button(layout, config == null ? "Подключить список" : config.optString("title", "Общий список")).setOnClickListener(v ->
                        startActivity(new Intent(this, Configure.class).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget)));
            }
            return;
        }
        JSONObject previous = Store.get(this, id);
        if (previous != null) text(layout, "Подключён: " + previous.optString("title"), 16);
        text(layout, "Вставить код из MiniApp → Общие → список → На рабочий стол Android.", 16);
        input = new EditText(this); input.setHint("Код подключения"); input.setTextColor(Color.WHITE); input.setHintTextColor(0xffb1bdce);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO); input.setSaveEnabled(false); input.setMaxLines(4);
        layout.addView(input); status = text(layout, "", 14);
        connect = button(layout, previous == null ? "Подключить" : "Заменить подключение");
        connect.setOnClickListener(v -> link());
        text(layout, "Обновляется при изменении списка через push. Таймер и кнопка ↻ помогают восстановить связь. Android может задерживать фоновые обновления. Без связи виден последний полученный список; отметки требуют соединения.", 14);
        if (previous != null) button(layout, "Отключить этот виджет").setOnClickListener(v -> {
            if (busy) return;
            JSONObject old = Store.get(this, id); Store.remove(this, id); Widget.render(this, id);
            Sync.EXECUTOR.execute(() -> Sync.disconnect(old));
            setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)); finish();
        });
    }
    private void link() {
        if (busy) return;
        final String value = input.getText().toString(); final String[] fields;
        try { fields = Protocol.pairing(value); }
        catch (IllegalArgumentException error) { status.setText(error.getMessage()); return; }
        busy = true; connect.setEnabled(false); input.setEnabled(false); status.setText("Подключаю…");
        Sync.EXECUTOR.execute(() -> {
            JSONObject fresh = null;
            try {
                JSONObject result = Api.call(fields[1], null, "/api/widget/redeem", "POST",
                        new JSONObject().put("code", fields[2]).put("name", android.os.Build.MANUFACTURER + " " + android.os.Build.MODEL));
                fresh = new JSONObject().put("origin", fields[1]).put("token", result.getString("token"))
                        .put("device_id", result.getString("device_id")).put("list_id", result.getLong("list_id")).put("title", result.getString("title"))
                        .put("generation", UUID.randomUUID().toString());
                final JSONObject config = fresh;
                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed() || !exists()) { Sync.EXECUTOR.execute(() -> Sync.disconnect(config)); return; }
                    try {
                        JSONObject old = Store.get(this, id); Store.put(this, id, config);
                        Sync.EXECUTOR.execute(() -> Sync.disconnect(old));
                        try {
                            ClipboardManager clipboard = (ClipboardManager)getSystemService(CLIPBOARD_SERVICE);
                            ClipData clip = clipboard.getPrimaryClip();
                            if (clip != null && clip.getItemCount() > 0 && value.equals(clip.getItemAt(0).coerceToText(this).toString()))
                                clipboard.setPrimaryClip(ClipData.newPlainText("", ""));
                        } catch (Exception ignored) { /* Clipboard restrictions must not invalidate a saved connection. */ }
                        input.setText(""); Widget.render(this, id); SyncJob.schedule(this); SyncJob.now(this, id, null);
                        setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)); finish();
                    } catch (Exception error) {
                        Sync.EXECUTOR.execute(() -> Sync.disconnect(config)); failed("Не удалось сохранить подключение. Создать новый код.");
                    }
                });
            } catch (Api.Failure error) { runOnUiThread(() -> failed(error.status == 401 ? "Код истёк или уже использован. Создать новый код в MiniApp."
                    : error.status == 403 ? "Нет доступа к списку" : "Не удалось подключиться. Проверить сервер и создать новый код.")); }
            catch (Exception error) {
                if (fresh != null) Sync.disconnect(fresh);
                runOnUiThread(() -> failed("Не удалось подтвердить подключение. Проверить связь и создать новый код."));
            }
        });
    }
    private void failed(String message) {
        if (isFinishing() || isDestroyed()) return;
        busy = false; connect.setEnabled(true); input.setEnabled(true); status.setText(message);
    }
}

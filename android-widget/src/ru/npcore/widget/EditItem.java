package ru.npcore.widget;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;

/** Small editor above the launcher. Only a confirmed tap sends a write. */
public final class EditItem extends Activity {
    private int id;
    private String generation, operation, requestId = "";
    private long itemId;
    private int version;
    private boolean working;
    private EditText input;
    private TextView message;
    private Button submit, close;

    private JSONObject current() {
        boolean exists = false; for (int value : Widget.ids(this)) if (value == id) exists = true;
        JSONObject config = exists ? Store.get(this, id) : null;
        return config != null && Protocol.current(config.optString("generation"), generation) ? config : null;
    }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        setFinishOnTouchOutside(false);
        Intent intent = getIntent();
        id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, -1);
        generation = intent.getStringExtra("generation");
        JSONObject config = current();
        if (config == null) { finish(); return; }
        // Постнов Никита
        // Просмотр миниатюры не отправляет запрос изменения пункта.
        if (Widget.ITEM.equals(intent.getAction()) && "image".equals(intent.getStringExtra("operation"))) {
            long requestedItem = intent.getLongExtra("item", 0);
            JSONObject snapshot = config.optJSONObject("snapshot");
            JSONArray items = snapshot == null ? null : snapshot.optJSONArray("items");
            Bitmap preview = null;
            if (items != null) for (int i = 0; i < items.length(); i++) {
                JSONObject entry = items.optJSONObject(i);
                if (entry != null && entry.optLong("id") == requestedItem) {
                    preview = Previews.decode(entry.optString("image_preview"));
                    break;
                }
            }
            if (preview == null) { finish(); return; }

            int padding = (int)(16 * getResources().getDisplayMetrics().density);
            LinearLayout body = new LinearLayout(this);
            body.setOrientation(LinearLayout.VERTICAL);
            body.setPadding(padding, padding, padding, padding);

            ImageView image = new ImageView(this);
            image.setImageBitmap(preview);
            image.setScaleType(ImageView.ScaleType.FIT_CENTER);
            image.setContentDescription("Изображение пункта");
            body.addView(image, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    (int)(280 * getResources().getDisplayMetrics().density)));

            Button closeImage = new Button(this);
            closeImage.setText("Закрыть");
            closeImage.setOnClickListener(v -> finish());
            body.addView(closeImage);
            setContentView(body);
            return;
        }
        if (Widget.ITEM.equals(intent.getAction()) && "mark".equals(intent.getStringExtra("operation"))) {
            SyncJob.now(this, id, Widget.target(this, Widget.class, id, generation).setAction(Widget.MARK)
                    .putExtra("item", intent.getLongExtra("item", 0)).putExtra("version", intent.getIntExtra("version", 0))
                    .putExtra("done", intent.getBooleanExtra("done", false)));
            finish(); return;
        }
        boolean adding = Widget.ADD.equals(intent.getAction());
        if (!adding && !(Widget.ITEM.equals(intent.getAction()) && "delete".equals(intent.getStringExtra("operation")))) {
            finish(); return;
        }
        operation = adding ? "add" : "delete";
        itemId = intent.getLongExtra("item", 0); version = intent.getIntExtra("version", 0);
        int padding = (int)(20 * getResources().getDisplayMetrics().density);
        LinearLayout body = new LinearLayout(this); body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(padding, padding, padding, padding);
        TextView heading = new TextView(this); heading.setTextSize(20);
        heading.setText(adding ? "Добавить в «" + config.optString("title", "Общий список") + "»" : "Удалить пункт?");
        body.addView(heading);
        message = new TextView(this); message.setTextSize(15); message.setPadding(0, padding / 2, 0, padding / 2);
        if (adding) {
            input = new EditText(this); input.setHint("Что добавить"); input.setTextSize(17);
            input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
            input.setFilters(new InputFilter[]{new InputFilter.LengthFilter(200)}); input.setMaxLines(4);
            JSONObject pending = config.optJSONObject("pending_add");
            if (pending != null) {
                input.setText(pending.optString("text")); input.setEnabled(false);
                message.setText("Предыдущая отправка не подтверждена. Повторить её.");
            } else if (state != null) input.setText(state.getString("text", ""));
            body.addView(input);
        } else {
            JSONObject found = null, snapshot = config.optJSONObject("snapshot");
            JSONArray items = snapshot == null ? null : snapshot.optJSONArray("items");
            if (items != null) for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item != null && item.optLong("id") == itemId && item.optInt("version") == version) found = item;
            }
            if (found == null) { SyncJob.now(this, id, null); toast("Пункт изменился. Виджет обновляется"); finish(); return; }
            message.setText(found.optString("text"));
        }
        body.addView(message);
        LinearLayout buttons = new LinearLayout(this); buttons.setGravity(android.view.Gravity.END);
        close = new Button(this); close.setText("Закрыть"); close.setOnClickListener(v -> finish()); buttons.addView(close);
        submit = new Button(this); submit.setText(adding ? "Добавить" : "Удалить");
        submit.setOnClickListener(v -> send()); buttons.addView(submit); body.addView(buttons);
        setContentView(body);
        int width = Math.min((int)(340 * getResources().getDisplayMetrics().density), getResources().getDisplayMetrics().widthPixels - padding);
        getWindow().setLayout(width, WindowManager.LayoutParams.WRAP_CONTENT);
        if (adding && input.isEnabled()) {
            input.requestFocus(); getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
    }
    @Override protected void onSaveInstanceState(Bundle state) {
        if (input != null) state.putString("text", input.getText().toString());
        super.onSaveInstanceState(state);
    }
    @Override public void onBackPressed() { if (!working) super.onBackPressed(); }
    private void toast(String text) { Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }
    private void send() {
        if (working) return;
        JSONObject config = current(); if (config == null) { toast("Подключение изменилось"); finish(); return; }
        final boolean adding = "add".equals(operation);
        final JSONObject payload;
        try {
            if (adding) {
                String text = input.getText().toString().trim();
                if (text.isEmpty()) { input.setError("Ввести текст"); return; }
                payload = Store.prepareAdd(this, id, generation, text); requestId = payload.getString("request_id");
                input.setText(payload.getString("text")); input.setEnabled(false);
            } else payload = new JSONObject().put("version", version);
        } catch (Exception failure) { message.setText("Не удалось сохранить отправку. Попробовать ещё раз"); return; }
        working = true; submit.setEnabled(false); close.setEnabled(false); message.setText(adding ? "Добавляю…" : "Удаляю…");
        final android.content.Context app = getApplicationContext();
        Sync.EXECUTOR.execute(() -> {
            String error = ""; boolean invalid = false, rejected = false;
            try {
                JSONObject fresh = Store.get(app, id);
                if (fresh == null || !Protocol.current(fresh.optString("generation"), generation))
                    throw new IllegalStateException("Подключение изменилось");
                Api.call(fresh.getString("origin"), fresh.getString("token"), adding ? "/api/widget/items" : "/api/widget/items/" + itemId + "/delete", "POST", payload);
                if (adding) Store.clearAdd(app, id, generation, requestId);
                Sync.refresh(app, id, null);
                for (int other : Widget.ids(app)) {
                    JSONObject value = Store.get(app, other);
                    if (other != id && value != null && value.optLong("list_id") == fresh.optLong("list_id")
                            && value.optString("origin").equals(fresh.optString("origin"))) SyncJob.now(app, other, null);
                }
            } catch (Api.Failure failure) {
                invalid = failure.status == 401 || failure.status == 403;
                rejected = failure.status == 422 || failure.status == 409;
                if (invalid) { Store.removeCurrent(app, id, generation); Widget.render(app, id); error = "Подключить список заново"; }
                else if (failure.status == 409) { Sync.refresh(app, id, null); error = "Пункт изменился. Закрыть окно и выбрать его заново"; }
                else if (failure.status == 422) error = adding ? "До 200 символов; в списке — до 300 пунктов" : "Не удалось удалить пункт";
                else error = "Нет подтверждения от сервера. Повторить отправку";
                if (adding && rejected) try { Store.clearAdd(app, id, generation, requestId); } catch (Exception ignored) { }
            } catch (Exception failure) { error = "Нет подтверждения от сервера. Повторить отправку"; }
            final String result = error; final boolean disconnected = invalid, canEdit = adding && rejected, blocked = !adding && rejected;
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                working = false;
                if (result.isEmpty()) { toast(adding ? "Добавлено" : "Удалено"); finish(); return; }
                if (disconnected || current() == null) { toast(result); finish(); return; }
                message.setText(result); submit.setEnabled(!blocked); close.setEnabled(true);
                if (canEdit) input.setEnabled(true);
            });
        });
    }
}

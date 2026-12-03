package ru.npcore.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Bundle;
import android.graphics.Color;
import android.view.View;
import android.view.WindowManager;
import android.widget.*;
import android.text.InputType;
import org.json.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private Credentials credentials;
    private LinearLayout content;
    private String server, token;
    private boolean busy;
    private int screen;
    private boolean alive = true;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        credentials = new Credentials(this);
        try {
            JSONObject saved = credentials.load();
            if (saved != null) {
                server = Api.origin(saved.getString("origin"));
                token = saved.getString("token");
                if (!token.matches("[A-Za-z0-9_-]{43}")) throw new IllegalArgumentException();
            }
        } catch (Exception e) {
            server = null; token = null;
            Toast.makeText(this, "Не удалось открыть сохранённое подключение", Toast.LENGTH_LONG).show();
        }
        if (token == null) pairing(); else home();
    }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private void page(String title) {
        screen++;
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(20), dp(28), dp(20), dp(28));
        scroll.addView(content);
        setContentView(scroll);
        TextView heading = text(title, 28);
        heading.setTypeface(null, android.graphics.Typeface.BOLD);
    }
    private TextView text(String value, int size) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setPadding(0, dp(8), 0, dp(8));
        content.addView(view);
        return view;
    }
    private Button button(String label, Runnable action) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setMinHeight(dp(52));
        content.addView(b);
        b.setOnClickListener(v -> action.run());
        return b;
    }
    private EditText field(String hint, int inputType) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setSingleLine(true);
        e.setInputType(inputType);
        e.setSaveEnabled(false);
        e.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        content.addView(e);
        return e;
    }
    private interface Job { Object run() throws Exception; }
    private interface Result { void accept(Object result) throws Exception; }
    private void run(Job job, Result result, TextView status) {
        if (busy) return;
        busy = true;
        int generation = screen;
        status.setText("Выполняется…");
        worker.execute(() -> {
            Object value = null;
            Exception failure = null;
            try { value = job.run(); } catch (Exception e) { failure = e; }
            final Object output = value;
            final Exception error = failure;
            runOnUiThread(() -> {
                busy = false;
                if (!alive || generation != screen) return;
                if (error == null) {
                    try { result.accept(output); } catch (Exception e) { status.setText("Не удалось обработать ответ"); }
                } else if (error instanceof Api.HttpError) {
                    int http = ((Api.HttpError) error).status;
                    status.setText(http == 401 ? "Код или подключение недействительны" :
                        http == 409 ? "Достигнут лимит устройств" : "Ошибка сервера: " + http);
                } else status.setText("Не удалось выполнить запрос. Проверь адрес и связь.");
            });
        });
    }
    private void pairing() {
        page("NPCore");
        text("Подключи приложение через MiniApp → Система → NPCore для Android.", 16);
        EditText url = field("https://адрес-сервера", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        if (!BuildOrigin.VALUE.isEmpty()) {
            url.setText(BuildOrigin.VALUE);
            url.setEnabled(false);
        }
        EditText code = field("Одноразовый код", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        TextView status = text("", 15);
        button("Подключить", () -> {
            if (busy) return;
            final String origin;
            final String secret = code.getText().toString().trim();
            try { origin = Api.origin(url.getText().toString()); }
            catch (Exception e) { status.setText("Укажи точный HTTPS-адрес NPCore"); return; }
            if (!secret.matches("[A-Za-z0-9_-]{32}")) { status.setText("Нужен код из 32 символов"); return; }
            code.setText("");
            run(() -> {
                JSONObject body = new JSONObject().put("code", secret).put("name", android.os.Build.MODEL);
                JSONObject response = (JSONObject) Api.request(origin, "pair", null, body);
                String newToken = response.getString("token");
                if (!newToken.matches("[A-Za-z0-9_-]{43}")) throw new IllegalArgumentException();
                credentials.save(origin, newToken);
                return newToken;
            }, value -> { server = origin; token = (String) value; home(); }, status);
        });
    }
    private void home() {
        page("NPCore");
        TextView status = text("Личное рабочее пространство", 16);
        button("Задачи", () -> records("todos", "Задачи"));
        button("Заметки", () -> records("notes", "Заметки"));
        button("Напоминания", () -> records("reminders", "Напоминания"));
        button("Проверить подключение", () -> run(
            () -> Api.request(server, "session", token, null),
            value -> status.setText("Подключение активно"), status));
        button("Отключить устройство", () -> {
            if (busy) return;
            new AlertDialog.Builder(this).setMessage("Отозвать ключ этого телефона?")
                .setNegativeButton("Отмена", null).setPositiveButton("Отключить", (d, w) -> run(() -> {
                    try { Api.request(server, "disconnect", token, null); }
                    catch (Api.HttpError e) { if (e.status != 401) throw e; }
                    credentials.clear();
                    return null;
                }, value -> { token = null; server = null; pairing(); }, status)).show();
        });
        button("Забыть локальное подключение", () -> {
            if (busy) return;
            new AlertDialog.Builder(this).setMessage("Ключ на сервере останется действующим до отзыва в MiniApp или истечения срока.")
                .setNegativeButton("Отмена", null).setPositiveButton("Забыть", (d,w) -> run(() -> {
                    credentials.clear(); return null;
                }, value -> { token = null; server = null; pairing(); }, status)).show();
        });
    }
    private void records(String action, String title) {
        if (busy) return;
        page(title);
        button("← Главная", () -> { if (!busy) home(); });
        TextView status = text("", 15);
        LinearLayout rows = new LinearLayout(this);
        rows.setOrientation(LinearLayout.VERTICAL);
        content.addView(rows);
        Runnable load = () -> run(() -> Api.request(server, action, token, null), value -> {
            JSONArray items = value instanceof JSONArray ? (JSONArray) value : ((JSONObject) value).getJSONArray("items");
            rows.removeAllViews();
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.getJSONObject(i);
                TextView row = new TextView(this);
                row.setTextSize(17);
                row.setPadding(0, dp(12), 0, dp(12));
                row.setText(item.optString("text", item.optString("title", "Запись")) +
                    (item.optBoolean("done", false) ? " ✓" : ""));
                rows.addView(row);
                View line = new View(this);
                line.setBackgroundColor(Color.GRAY);
                rows.addView(line, new LinearLayout.LayoutParams(-1, dp(1)));
            }
            status.setText(items.length() == 0 ? "Нет записей" : "Записей: " + items.length());
        }, status);
        button("Обновить", load);
        load.run();
    }
    @Override public void onBackPressed() {
        if (busy) return;
        if (token != null) home(); else super.onBackPressed();
    }
    @Override protected void onDestroy() {
        alive = false;
        worker.shutdownNow();
        super.onDestroy();
    }
}

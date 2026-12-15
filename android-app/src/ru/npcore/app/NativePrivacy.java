package ru.npcore.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Device-local app lock and task-preview protection, separate from vault encryption. */
final class NativePrivacy {
    private final Activity activity;
    private final SharedPreferences prefs;
    private final Runnable captureChanged;
    private boolean resumed, locked, closed;
    private FrameLayout frame;
    private View content, shield;
    private TextView status;
    private Button unlock;
    private AlertDialog settings, confirmation;
    private CancellationSignal pending;
    private boolean promptRunning;
    private Runnable deferredStartup;

    NativePrivacy(Activity activity, Runnable captureChanged) {
        this.activity = activity;
        this.captureChanged = captureChanged;
        prefs = activity.getSharedPreferences("npcore_native_privacy_v1", Context.MODE_PRIVATE);
        locked = lockEnabled();
        updateRecents();
    }
    boolean lockEnabled() { return prefs.getBoolean("lock", false); }
    boolean recentsProtected() { return prefs.getBoolean("recents", true); }
    boolean blocked() { return locked || (!resumed && (recentsProtected() || lockEnabled())); }
    boolean permitsCapture() {
        return resumed && !locked && !(recentsProtected() && Build.VERSION.SDK_INT < 33);
    }
    private void updateRecents() {
        if (Build.VERSION.SDK_INT >= 33)
            activity.setRecentsScreenshotEnabled(!recentsProtected() && !lockEnabled());
        if (!permitsCapture()) secure();
    }
    private void secure() {
        activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }
    private int dp(int value) {
        return Math.round(value * activity.getResources().getDisplayMetrics().density);
    }
    View wrap(View next) {
        frame = new FrameLayout(activity);
        content = next;
        frame.addView(content, new FrameLayout.LayoutParams(-1, -1));
        LinearLayout cover = new LinearLayout(activity);
        cover.setOrientation(LinearLayout.VERTICAL);
        cover.setGravity(Gravity.CENTER);
        cover.setPadding(dp(24),dp(24),dp(24),dp(24));
        cover.setBackgroundColor(Color.rgb(14,17,22));
        cover.setClickable(true);
        cover.setFocusableInTouchMode(true);
        TextView title = new TextView(activity);
        title.setText("NPCore");
        title.setTextSize(28);
        title.setTextColor(Color.WHITE);
        title.setGravity(Gravity.CENTER);
        cover.addView(title);
        status = new TextView(activity);
        status.setTextColor(Color.LTGRAY);
        status.setTextSize(16);
        status.setGravity(Gravity.CENTER);
        status.setPadding(0,dp(16),0,dp(12));
        cover.addView(status);
        unlock = new Button(activity);
        unlock.setAllCaps(false);
        unlock.setText("Разблокировать");
        unlock.setOnClickListener(v -> requestUnlock());
        cover.addView(unlock);
        shield = cover;
        frame.addView(cover,new FrameLayout.LayoutParams(-1,-1));
        apply();
        return frame;
    }
    private void apply() {
        boolean hide = locked || (!resumed && (recentsProtected() || lockEnabled()));
        if (hide) secure();
        if (shield == null || content == null) return;
        content.setVisibility(hide ? View.INVISIBLE : View.VISIBLE);
        shield.setVisibility(hide ? View.VISIBLE : View.GONE);
        if (hide) {
            content.clearFocus();
            shield.requestFocus();
            status.setText(locked ? "Приложение заблокировано" : "Содержимое скрыто");
            unlock.setVisibility(locked && resumed ? View.VISIBLE : View.GONE);
            unlock.setEnabled(!promptRunning);
        }
    }
    void startWhenUnlocked(Runnable action) {
        deferredStartup = action;
        runDeferredStartup();
    }
    private void runDeferredStartup() {
        if (closed || locked || !resumed || deferredStartup == null) return;
        Runnable action = deferredStartup;
        deferredStartup = null;
        action.run();
    }
    void resume() {
        if (closed) return;
        resumed = true;
        updateRecents();
        apply();
        if (locked) requestUnlock();
        else { runDeferredStartup(); captureChanged.run(); }
    }
    void pause() {
        resumed = false;
        if (recentsProtected() || lockEnabled()) secure();
        apply();
    }
    void stop() {
        if (lockEnabled()) locked = true;
        if (confirmation != null) confirmation.dismiss();
        if (settings != null) settings.dismiss();
        apply();
    }
    void destroy() {
        closed = true;
        deferredStartup = null;
        if (confirmation != null) confirmation.dismiss();
        if (settings != null) settings.dismiss();
        CancellationSignal signal = pending;
        pending = null;
        promptRunning = false;
        if (signal != null) signal.cancel();
    }
    private boolean available() {
        if (Build.VERSION.SDK_INT < 30) return false;
        try {
            BiometricManager manager = activity.getSystemService(BiometricManager.class);
            return manager != null && manager.canAuthenticate(
                BiometricManager.Authenticators.BIOMETRIC_STRONG |
                BiometricManager.Authenticators.DEVICE_CREDENTIAL) == BiometricManager.BIOMETRIC_SUCCESS;
        } catch (RuntimeException e) { return false; }
    }
    private void requestUnlock() {
        if (!locked || !resumed || promptRunning || closed) return;
        authenticate("Разблокировка NPCore", () -> {
            locked = false;
            updateRecents();
            apply();
            if (resumed) { runDeferredStartup(); captureChanged.run(); }
        }, () -> { if (status != null) status.setText("Подтверди личность для доступа к NPCore"); });
    }
    private void authenticate(String title, Runnable success, Runnable failure) {
        if (closed || !resumed || promptRunning) return;
        if (!available()) { failure.run(); return; }
        final CancellationSignal signal = new CancellationSignal();
        pending = signal;
        promptRunning = true;
        apply();
        try {
            new BiometricPrompt.Builder(activity)
                .setTitle(title)
                .setSubtitle("Биометрия или системный PIN / пароль")
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG |
                    BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                .setConfirmationRequired(true).build()
                .authenticate(signal, activity.getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                    @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                        if (closed || pending != signal || signal.isCanceled()) return;
                        pending = null;
                        promptRunning = false;
                        success.run();
                    }
                    @Override public void onAuthenticationError(int code, CharSequence message) {
                        if (closed || pending != signal) return;
                        pending = null;
                        promptRunning = false;
                        apply();
                        failure.run();
                    }
                });
        } catch (RuntimeException e) {
            pending = null;
            promptRunning = false;
            apply();
            failure.run();
        }
    }
    private void savePreview(String value) {
        if(!TelegramNotifyJob.setPreviewMode(activity,value)) {
            android.widget.Toast.makeText(activity,"Не удалось сохранить режим уведомлений",android.widget.Toast.LENGTH_SHORT).show();
            if(settings!=null)settings.dismiss();
            activity.getWindow().getDecorView().post(this::showSettings);
        }
    }
    void showSettings() {
        if (closed || locked || !resumed || promptRunning) return;
        if ((settings != null && settings.isShowing()) || (confirmation != null && confirmation.isShowing())) return;
        String[] modes = {"Без имени и текста", "Имя чата", "Имя чата и текст", "Отключить на этом устройстве"};
        String[] values = {"hidden", "sender", "full", "none"};
        LinearLayout panel = new LinearLayout(activity);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(20),dp(8),dp(20),dp(8));
        Button lock = new Button(activity);
        lock.setAllCaps(false);
        lock.setText(lockEnabled() ? "Блокировка NPCore: включена" : "Блокировка NPCore: выключена");
        lock.setOnClickListener(v -> {
            if (settings != null) settings.dismiss();
            final boolean wanted = !lockEnabled();
            if(!wanted&&new OfflineQueue(activity).exists()){
                android.widget.Toast.makeText(activity,"Сначала синхронизируй или явно удали очередь офлайн-записей.",android.widget.Toast.LENGTH_LONG).show();return;
            }
            authenticate(wanted ? "Включение блокировки NPCore" : "Отключение блокировки NPCore", () -> {
                if (prefs.edit().putBoolean("lock",wanted).commit()) {
                    locked = false;
                    updateRecents();
                    apply();
                    if(!wanted)new OfflineStore(activity).disable();
                    TodayWidget.clear(activity);
                    TodayWidget.refresh(activity);
                    ReminderNotifyJob.privacyChanged(activity);
                    captureChanged.run();
                }
                if (resumed) showSettings();
            }, () -> android.widget.Toast.makeText(activity,"Системная аутентификация не выполнена",android.widget.Toast.LENGTH_SHORT).show());
        });
        panel.addView(lock);
        TextView explain = new TextView(activity);
        explain.setText("Блокировка при запуске и возвращении после ухода приложения в фон. Android 11 и новее; требуется системная защита экрана.");
        panel.addView(explain);
        android.widget.CheckBox recent = new android.widget.CheckBox(activity);
        recent.setText("Скрывать содержимое в недавних приложениях");
        recent.setChecked(recentsProtected());
        recent.setOnCheckedChangeListener((b, value) -> {
            if (!prefs.edit().putBoolean("recents",value).commit()) {
                b.setChecked(recentsProtected());
                return;
            }
            updateRecents();
            apply();
            captureChanged.run();
        });
        panel.addView(recent);
        TextView caption = new TextView(activity);
        caption.setText(Build.VERSION.SDK_INT < 33 ? "На этой версии Android защита также запрещает снимки экрана." : "Защита недавних приложений не мешает обычным снимкам экрана вне хранилища паролей.");
        panel.addView(caption);
        android.widget.CheckBox widget = new android.widget.CheckBox(activity);
        widget.setText("Показывать счётчики на рабочем столе");
        widget.setChecked(TodayWidget.enabled(activity));
        widget.setOnCheckedChangeListener((b,value)->{
            if(!TodayWidget.setEnabled(activity,value)) b.setChecked(TodayWidget.enabled(activity));
        });
        panel.addView(widget);
        TextView widgetNote=new TextView(activity);
        widgetNote.setText("Только количество задач, напоминаний, заметок и выбранных непрочитанных чатов, без текста и имён. При включённой блокировке NPCore счётчики скрываются.");
        panel.addView(widgetNote);
        TextView notificationLabel = new TextView(activity);
        notificationLabel.setText("Содержимое уведомлений Telegram на этом устройстве");
        notificationLabel.setPadding(0,dp(12),0,0);
        panel.addView(notificationLabel);
        android.widget.RadioGroup group = new android.widget.RadioGroup(activity);
        String current = TelegramNotifyJob.previewMode(activity);
        for (int i=0;i<values.length;i++) {
            android.widget.RadioButton radio = new android.widget.RadioButton(activity);
            radio.setId(View.generateViewId());
            radio.setText(modes[i]);
            radio.setTag(values[i]);
            group.addView(radio);
            if (values[i].equals(current)) group.check(radio.getId());
        }
        group.setOnCheckedChangeListener((g,id) -> {
            View selected = g.findViewById(id);
            if (selected == null || blocked() || closed) return;
            String value = String.valueOf(selected.getTag());
            if ("sender".equals(value) || "full".equals(value)) {
                confirmation = new AlertDialog.Builder(activity)
                    .setMessage("Название чата или текст смогут появляться в системных уведомлениях разблокированного телефона. На экране блокировки содержимое скрывается. Продолжить?")
                    .setPositiveButton("Включить",(d,w) -> { if(!blocked()&&!closed) savePreview(value); })
                    .setNegativeButton("Отмена",(d,w) -> { if(settings!=null)settings.dismiss();activity.getWindow().getDecorView().post(this::showSettings); })
                    .setOnCancelListener(d -> { if(settings!=null)settings.dismiss();activity.getWindow().getDecorView().post(this::showSettings); }).create();
                confirmation.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                confirmation.show();
            } else savePreview(value);
        });
        panel.addView(group);
        TextView note = new TextView(activity);
        note.setText("Серверный запрет уведомлений и настройки каждого чата имеют приоритет. Фоновая доставка зависит от Android.");
        panel.addView(note);
        Button live = new Button(activity);
        live.setAllCaps(false);
        live.setText(TelegramLiveService.running()?"Остановить быструю доставку":"Быстрая доставка на 1 час");
        live.setOnClickListener(v->{
            if(blocked()||closed)return;
            if(TelegramLiveService.running()){
                TelegramLiveService.stop(activity);
                live.setText("Быстрая доставка на 1 час");
                return;
            }
            if(!TelegramNotifyJob.enabled(activity)||!TelegramNotifyJob.allowed(activity)||"none".equals(TelegramNotifyJob.previewMode(activity))){
                android.widget.Toast.makeText(activity,"Сначала включи уведомления Telegram и разреши их в Android.",android.widget.Toast.LENGTH_LONG).show();
                return;
            }
            confirmation=new AlertDialog.Builder(activity).setMessage("Включить событийную доставку до одного часа? NPCore покажет постоянное системное уведомление. Можно остановить в любое время. Android может прервать фоновую работу.")
                .setNegativeButton("Отмена",null).setPositiveButton("Включить",(d,w)->{
                    if(!blocked()&&!closed&&TelegramLiveService.start(activity))live.setText("Остановить быструю доставку");
                    else android.widget.Toast.makeText(activity,"Не удалось запустить быструю доставку.",android.widget.Toast.LENGTH_LONG).show();
                }).create();
            confirmation.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            confirmation.show();
        });
        panel.addView(live);
        TextView liveNote=new TextView(activity);
        liveNote.setText("Событийный режим работает при активной фоновой службе. После окончания сеанса остаётся обычная периодическая доставка.");
        panel.addView(liveNote);
        android.widget.ScrollView scroll = new android.widget.ScrollView(activity);
        scroll.addView(panel);
        settings = new AlertDialog.Builder(activity).setTitle("Конфиденциальность NPCore")
            .setView(scroll).setPositiveButton("Готово",null).create();
        settings.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        settings.show();
    }
}

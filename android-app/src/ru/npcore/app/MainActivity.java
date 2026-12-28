package ru.npcore.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Bundle;
import android.graphics.Color;
import android.view.View;
import android.view.WindowManager;
import android.widget.*;
import android.webkit.*;
import android.net.Uri;
import android.content.Intent;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;
import java.io.InputStream;
import java.io.OutputStream;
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
    private WebView web;
    private NativeChatRecorder chatRecorder;
    private void clearChatRecorder(){if(chatRecorder!=null)chatRecorder.clear();}
    private ValueCallback<Uri[]> chooser;
    private boolean workspaceReady;
    private String pendingDownload;
    private boolean opening;
    private boolean fullscreen;
    // Fail closed after a vault visit: delayed exports can display decrypted text.
    private boolean vaultCaptureLocked;
    private boolean captureReady;
    private boolean captureResetPending;
    private long captureEpoch;
    private String captureRestoreTab;
    private boolean vaultVisible;
    private VaultBiometrics vaultBiometrics;
    private NativePrivacy nativePrivacy;
    private NativeIntake nativeIntake;
    private boolean quickResumed;
    private boolean offlineSyncRunning;
    private android.net.ConnectivityManager.NetworkCallback offlineNetwork;
    private Runnable queueRefresh;
    private AlertDialog offlineEditForm;
    private boolean onlineForQueue(){
        try{
            android.net.ConnectivityManager cm=getSystemService(android.net.ConnectivityManager.class);
            android.net.Network network=cm==null?null:cm.getActiveNetwork();
            android.net.NetworkCapabilities caps=network==null?null:cm.getNetworkCapabilities(network);
            return caps!=null&&caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET);
        }catch(RuntimeException e){return false;}
    }
    private void scheduleOfflineSync(){
        if(userEdition()||!quickResumed||privacyBlocked()||offlineSyncRunning||token==null||!onlineForQueue())return;
        OfflineQueue queue=new OfflineQueue(this);
        if(!new OfflineStore(this).lockEnabled()||!queue.exists())return;
        final String origin=server,credential=token;
        offlineSyncRunning=true;
        worker.execute(()->{
            int sent=0;
            try{sent=queue.sync(origin,credential);}catch(Exception ignored){}
            final int confirmed=sent;
            runOnUiThread(()->{
                offlineSyncRunning=false;
                if(!alive||!quickResumed||privacyBlocked())return;
                if(!busy&&queueRefresh!=null)queueRefresh.run();
                if(confirmed==10)scheduleOfflineSync();
            });
        });
    }
    private void listenOfflineNetwork(){
        if(userEdition()||offlineNetwork!=null)return;
        try{
            android.net.ConnectivityManager cm=getSystemService(android.net.ConnectivityManager.class);
            if(cm==null)return;
            android.net.ConnectivityManager.NetworkCallback cb=new android.net.ConnectivityManager.NetworkCallback(){
                @Override public void onAvailable(android.net.Network network){runOnUiThread(()->{if(alive)scheduleOfflineSync();});}
            };
            cm.registerDefaultNetworkCallback(cb);offlineNetwork=cb;
        }catch(RuntimeException ignored){}
    }
    private void stopOfflineNetwork(){
        if(offlineNetwork==null)return;
        try{android.net.ConnectivityManager cm=getSystemService(android.net.ConnectivityManager.class);if(cm!=null)cm.unregisterNetworkCallback(offlineNetwork);}catch(RuntimeException ignored){}
        offlineNetwork=null;
    }
    private final WorkoutFocus workoutFocus = new WorkoutFocus();
    private final class WorkoutFocus {
        private android.media.AudioFocusRequest current;
        private final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
        private final Runnable timeout = this::release;
        void release() {
            handler.removeCallbacks(timeout);
            android.media.AudioFocusRequest old = current;
            current = null;
            if (old != null) {
                try { getSystemService(android.media.AudioManager.class).abandonAudioFocusRequest(old); }
                catch (RuntimeException ignored) {}
            }
        }
        boolean begin() {
            release();
            try {
                android.media.AudioAttributes attrs = new android.media.AudioAttributes.Builder()
                    .setUsage(android.media.AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                    .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH).build();
                android.media.AudioFocusRequest req = new android.media.AudioFocusRequest.Builder(
                    android.media.AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(attrs).build();
                if (getSystemService(android.media.AudioManager.class).requestAudioFocus(req)
                    != android.media.AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false;
                current = req;
                handler.postDelayed(timeout,12000);
                return true;
            } catch (RuntimeException ignored) { release(); return false; }
        }
    }
    private boolean quickReady(WebView view) { return quickResumed && view!=null && view==web && !privacyBlocked() && workspaceReady && trustedWorkspace(view,view.getUrl()) && token!=null && !vaultVisible; }
    private void pumpQuick() { if(nativeIntake!=null && web!=null)nativeIntake.pump(web); }
    private void acceptQuick(Intent intent) { if(nativeIntake!=null&&token!=null)nativeIntake.receive(intent); setIntent(new Intent(this,MainActivity.class)); }
    private boolean privacyBlocked() { return nativePrivacy != null && nativePrivacy.blocked(); }
    private boolean privacyCaptureAllowed() { return nativePrivacy == null || nativePrivacy.permitsCapture(); }
    private void refreshPrivacyCapture() {
        if(privacyBlocked())clearChatRecorder();
        if (!privacyCaptureAllowed()) { captureEpoch++; getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE); }
        else if (web != null) { allowRegularCapture(web); if(trustedWorkspace(web,web.getUrl())) web.evaluateJavascript("if(typeof NPCoreAndroidCaptureReady==='function')NPCoreAndroidCaptureReady();",null); }
        pumpQuick();
        scheduleOfflineSync();
    }
    private void privateContent(View view) { setContentView(nativePrivacy == null ? view : nativePrivacy.wrap(view)); }
    private static final int BLOB_LIMIT=8*1024*1024;
    private static final int BLOB_CHUNK=48*1024;
    private String blobId, blobName;
    private int blobExpected, blobOffset;
    private byte[] blobBytes;
    private boolean blobPicker;
    private final android.os.Handler blobHandler=new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable blobTimeout=()->{if(!blobPicker)clearBlob();};
    private static final int WEB_PERMISSION = 44;
    private PermissionRequest pendingMedia;
    private String[] pendingMediaResources;
    private boolean hardwareResultReady;
    private boolean hardwareResultAllowed;
    private GeolocationPermissions.Callback pendingLocation;
    private String pendingLocationOrigin;
    private WebView permissionView;
    private boolean permissionPromptInFlight;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        if (!userEdition()) {
            nativePrivacy = new NativePrivacy(this, this::refreshPrivacyCapture);
        }
        nativeIntake = new NativeIntake(this,this::quickReady);
        credentials = new Credentials(this);
        if(android.os.Build.VERSION.SDK_INT>=30) vaultBiometrics=new VaultBiometrics(this);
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
        if(state==null)acceptQuick(getIntent());
        Runnable launch = () -> { if (token == null) pairing(); else { startup(); TelegramNotifyJob.restore(this); ReminderNotifyJob.restore(this); } };
        if (nativePrivacy != null && nativePrivacy.lockEnabled()) {
            privateContent(new FrameLayout(this));
            nativePrivacy.startWhenUnlocked(launch);
        } else launch.run();
    }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private void page(String title) {
        queueRefresh=null;
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        screen++;
        if (android.os.Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(true);
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(20), dp(28), dp(20), dp(28));
        scroll.addView(content);
        privateContent(scroll);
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
        if (busy || opening) return;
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
                    if(token!=null&&(http==401||http==403))TodayWidget.clear(this);
                    if (!userEdition() && token != null && (http == 401 || http == 403)) new OfflineStore(this).clearData();
                    status.setText(http == 401 ? "Код или подключение недействительны" :
                        http == 409 ? "Достигнут лимит устройств" : "Ошибка сервера: " + http);
                } else status.setText("Не удалось выполнить запрос. Проверь адрес и связь.");
            });
        });
    }
    private boolean userEdition() { return "ru.npcore.user".equals(getPackageName()); }
    private final android.os.Handler loginHandler=new android.os.Handler(android.os.Looper.getMainLooper());
    private String loginProof;
    private long loginUntil;
    private boolean loginRunning;
    private TextView loginStatus;
    private final Runnable loginTick=()->pollUserLogin();
    private static String loginChallenge(String proof)throws Exception{
        byte[] bytes=java.security.MessageDigest.getInstance("SHA-256").digest(proof.getBytes(java.nio.charset.StandardCharsets.US_ASCII));
        StringBuilder out=new StringBuilder(64);
        for(byte b:bytes)out.append(String.format(java.util.Locale.ROOT,"%02x",b&255));
        return out.toString();
    }
    private void clearUserLogin(){
        loginHandler.removeCallbacks(loginTick);
        loginProof=null;loginUntil=0;loginStatus=null;
        credentials.clearPending();
    }
    private void pairing() {
        if(userEdition()&&!BuildOrigin.VALUE.isEmpty()){userLogin();return;}
        manualPairing();
    }
    private void userLogin(){
        page("NPCore User");
        text("Вход через твой Telegram. Если ты добавлен в MiniApp, достаточно подтвердить подключение. Код вводить не нужно.",16);
        loginStatus=text("Вход откроется в Telegram. После подтверждения вернись в NPCore.",15);
        try{
            JSONObject saved=credentials.loadPending();
            if(saved!=null){loginProof=saved.getString("proof");loginUntil=saved.getLong("until");showLoginWaiting();}
        }catch(Exception e){clearUserLogin();loginStatus=text("Начни новое подключение.",15);}
        button("Войти через Telegram",this::beginTelegramLogin);
        button("Отменить запрос",()->{
            if(loginRunning)return;
            clearUserLogin();userLogin();
        });
        button("Вход по коду (резервный способ)",()->{
            if(loginRunning)return;
            clearUserLogin();manualPairing();
        });
        if(quickResumed){maybeBeginInitialUserLogin();pollUserLogin();}
    }
    private void maybeBeginInitialUserLogin(){
        if(!alive||!quickResumed||!userEdition()||token!=null||loginStatus==null||loginProof!=null||loginRunning||busy||opening)return;
        android.content.SharedPreferences onboarding=getSharedPreferences("user_onboarding",MODE_PRIVATE);
        if(onboarding.getBoolean("telegram_started",false))return;
        if(!onboarding.edit().putBoolean("telegram_started",true).commit())return;
        beginTelegramLogin();
    }
    private void beginTelegramLogin(){
            if(!alive||!quickResumed||!userEdition()||loginStatus==null||token!=null||loginRunning||busy||opening)return;
            try{
                if(loginProof==null||System.currentTimeMillis()>=loginUntil){
                    byte[] random=new byte[32];new java.security.SecureRandom().nextBytes(random);
                    loginProof=android.util.Base64.encodeToString(random,android.util.Base64.URL_SAFE|android.util.Base64.NO_WRAP|android.util.Base64.NO_PADDING);
                    java.util.Arrays.fill(random,(byte)0);
                    loginUntil=System.currentTimeMillis()+300000;
                    credentials.savePending(loginProof,loginUntil);
                }
                showLoginWaiting();
                String challenge=loginChallenge(loginProof);
                try{
                    startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse("tg://resolve?domain=NPCore_bot&appname=notes&startapp=npuser_"+challenge)));
                }catch(android.content.ActivityNotFoundException e){
                    startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse("https://t.me/NPCore_bot/notes?startapp=npuser_"+challenge)));
                }
                loginHandler.removeCallbacks(loginTick);
                loginHandler.postDelayed(loginTick,2000);
            }catch(Exception e){
                if(loginStatus!=null)loginStatus.setText("Не удалось открыть Telegram. Можно использовать вход по коду.");
            }
    }
    private void showLoginWaiting()throws Exception{
        if(loginStatus!=null&&loginProof!=null)loginStatus.setText("Подтверди вход в Telegram. Номер запроса: "+loginChallenge(loginProof).substring(0,8).toUpperCase(java.util.Locale.ROOT)+"\nПосле подтверждения вернись в NPCore.");
    }
    private void pollUserLogin(){
        loginHandler.removeCallbacks(loginTick);
        if(!alive||!quickResumed||!userEdition()||loginProof==null||loginStatus==null||loginRunning||busy||opening||token!=null)return;
        long remaining=loginUntil-System.currentTimeMillis();
        if(remaining<=0||remaining>300000){
            TextView status=loginStatus;clearUserLogin();loginStatus=status;status.setText("Запрос истёк. Нажми «Войти через Telegram».");return;
        }
        final String proof=loginProof,origin=BuildOrigin.VALUE;
        final int generation=screen;
        loginRunning=true;
        worker.execute(()->{
            JSONObject response=null;Exception failure=null;
            try{
                response=(JSONObject)Api.request(origin,"full/user-link/redeem",null,new JSONObject().put("proof",proof).put("name",android.os.Build.MODEL));
            }catch(Exception e){failure=e;}
            final JSONObject result=response;final Exception error=failure;
            runOnUiThread(()->{
                loginRunning=false;
                if(!alive||generation!=screen||!proof.equals(loginProof)||token!=null)return;
                if(error==null&&result!=null&&!result.optBoolean("pending",false)){
                    try{
                        String next=result.getString("token");
                        if(!next.matches("[A-Za-z0-9_-]{43}"))throw new IllegalArgumentException();
                        credentials.save(origin,next);clearUserLogin();server=origin;token=next;startup();return;
                    }catch(Exception e){loginStatus.setText("Не удалось сохранить подключение. Повторяем.");}
                }else if(error instanceof Api.HttpError){
                    int code=((Api.HttpError)error).status;
                    if(code==401||code==403||code==409||code==422){
                        TextView status=loginStatus;clearUserLogin();loginStatus=status;
                        status.setText(code==409?"Достигнут лимит устройств. Отзови старое в MiniApp.":"Запрос недействителен. Начни вход заново.");return;
                    }
                    loginStatus.setText("Сервер временно недоступен. Повторяем.");
                }else if(error!=null)loginStatus.setText("Нет связи. Повторяем автоматически.");
                else try{showLoginWaiting();}catch(Exception ignored){}
                if(quickResumed)loginHandler.postDelayed(loginTick,error==null?2000:5000);
            });
        });
    }
    private void manualPairing() {
        page("NPCore");
        text("Открой MiniApp под своим аккаунтом: Команды → NPCore для Android → Код для полного приложения. Для владельца подключение также доступно в разделе Система.", 16);
        EditText url = field("https://адрес-сервера", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        if (!BuildOrigin.VALUE.isEmpty()) {
            url.setText(BuildOrigin.VALUE);
            url.setEnabled(false);
        }
        EditText code = field("Одноразовый код", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        TextView status = text("", 15);
        button("Подключить", () -> {
            if (busy || opening) return;
            final String origin;
            final String secret = code.getText().toString().trim();
            try { origin = Api.origin(url.getText().toString()); }
            catch (Exception e) { status.setText("Укажи точный HTTPS-адрес NPCore"); return; }
            if (!secret.matches("[A-Za-z0-9_-]{32}")) { status.setText("Нужен код из 32 символов"); return; }
            code.setText("");
            run(() -> {
                JSONObject body = new JSONObject().put("code", secret).put("name", android.os.Build.MODEL);
                JSONObject response = (JSONObject) Api.request(origin, userEdition() ? "full/user-pair" : "full/pair", null, body);
                String newToken = response.getString("token");
                if (!newToken.matches("[A-Za-z0-9_-]{43}")) throw new IllegalArgumentException();
                credentials.save(origin, newToken);
                credentials.clearPending();
                return newToken;
            }, value -> { server = origin; token = (String) value; startup(); }, status);
        });
    }
    private TextView connectionStatus;
    private void startup() {
        queueRefresh=null;
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        screen++;
        LinearLayout splash = new LinearLayout(this);
        splash.setOrientation(LinearLayout.VERTICAL);
        splash.setGravity(android.view.Gravity.CENTER);
        splash.setPadding(dp(24),dp(32),dp(24),dp(32));
        splash.setBackgroundColor(Color.rgb(14,17,22));
        privateContent(splash);
        content = splash;
        TextView title = text("NPCore", 30);
        title.setTextColor(Color.WHITE);
        title.setGravity(android.view.Gravity.CENTER);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        TextView status = text("Подключение…", 15);
        status.setTextColor(Color.LTGRAY);
        status.setGravity(android.view.Gravity.CENTER);
        Button retry = button("Повторить", () -> startup());
        Button manage = button("Управление подключением", () -> home());
        Button offline = !userEdition() ? button("Офлайн-копия", () -> offlineRecords()) : null;
        if(offline!=null)offline.setVisibility(View.GONE);
        retry.setVisibility(View.GONE);
        manage.setVisibility(View.GONE);
        status.addTextChangedListener(new android.text.TextWatcher() {
            public void beforeTextChanged(CharSequence s,int start,int count,int after) {}
            public void onTextChanged(CharSequence s,int start,int before,int count) {
                boolean loading = "Выполняется…".contentEquals(s) || "Подключение…".contentEquals(s);
                retry.setVisibility(loading ? View.GONE : View.VISIBLE);
                manage.setVisibility(loading ? View.GONE : View.VISIBLE);
                if(offline!=null)offline.setVisibility(loading ? View.GONE : View.VISIBLE);
            }
            public void afterTextChanged(android.text.Editable e) {}
        });
        openWorkspace(status);
    }
    void showWidgetSettings() {
        if(token==null||privacyBlocked()||!quickResumed||vaultVisible)return;
        final boolean enabled=TodayWidget.enabled(this);
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("Виджеты NPCore")
            .setMessage("Счётчики задач, напоминаний, заметок и выбранных непрочитанных чатов видны на рабочем столе. Тексты и имена не отображаются. При включённой блокировке NPCore данные скрываются. Обновление зависит от Android и связи с сервером.")
            .setNegativeButton("Отмена",null)
            .setPositiveButton(enabled?"Скрыть счётчики":"Показывать счётчики",(d,w)->{
                if(token==null||privacyBlocked()||!quickResumed||vaultVisible)return;
                if(!TodayWidget.setEnabled(this,!enabled))Toast.makeText(this,"Не удалось изменить настройку",Toast.LENGTH_SHORT).show();
            }).create();
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.show();
    }
    private void showReminderNotificationSettings() {
        if(token==null||privacyBlocked()||!quickResumed||vaultVisible)return;
        boolean enabled=ReminderNotifyJob.enabled(this);
        new AlertDialog.Builder(this).setTitle("Уведомления напоминаний")
            .setMessage("Уведомления NPCore с действиями «Выполнено» и «Открыть». Проверка доставки зависит от фонового расписания Android; Telegram продолжает доставлять напоминания как раньше.")
            .setNegativeButton("Отмена",null).setPositiveButton(enabled?"Отключить":"Включить",(d,w)->{
                if(token==null||privacyBlocked())return;
                if(enabled)ReminderNotifyJob.disable(this);
                else if(android.os.Build.VERSION.SDK_INT>=33&&!hasPermission("android.permission.POST_NOTIFICATIONS")){
                    try{requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},46);}catch(RuntimeException e){Toast.makeText(this,"Уведомления недоступны",Toast.LENGTH_SHORT).show();}
                }else if(!ReminderNotifyJob.enable(this))Toast.makeText(this,"Уведомления недоступны",Toast.LENGTH_SHORT).show();
            }).show();
    }
    private void home() {
        page("NPCore");
        TextView status = text("Подключение NPCore", 16);
        connectionStatus = status;
        button("Открыть NPCore", () -> openWorkspace(status));
        button("Виджеты рабочего стола", this::showWidgetSettings);
        button("Уведомления напоминаний", this::showReminderNotificationSettings);
        text("Если подключение создано в версии 0.1, отключи его и получи код полного доступа.", 14);
        if (!userEdition()) {
            if(nativePrivacy!=null) button("Конфиденциальность NPCore", () -> nativePrivacy.showSettings());
            button("Офлайн-копия задач и заметок", () -> offlineRecords());
            button("Очередь офлайн-записей", () -> offlineQueue());
            button("Задачи", () -> records("todos", "Задачи"));
            button("Заметки", () -> records("notes", "Заметки"));
            button("Напоминания", () -> records("reminders", "Напоминания"));
        }
        button("Проверить подключение", () -> run(
            () -> Api.request(server, "session", token, null),
            value -> status.setText("Подключение активно"), status));
        button("Отключить устройство", () -> {
            if (busy || opening) return;
            new AlertDialog.Builder(this).setMessage(userEdition() ? "Отозвать ключ этого телефона и удалить локальные черновики и кэш приложения? Серверные записи сохранятся." : "Отозвать ключ этого телефона и удалить локальную копию и очередь неотправленных записей? Серверные записи сохранятся.")
                .setNegativeButton("Отмена", null).setPositiveButton("Отключить", (d, w) -> run(() -> {
                    try { Api.request(server, "disconnect", token, null); }
                    catch (Api.HttpError e) { if (e.status != 401) throw e; }
                    if(android.os.Build.VERSION.SDK_INT>=30) {
                        try { VaultBiometrics.forget(this,server,token); } catch(Exception ignored) {}
                    }
                    TelegramNotifyJob.disable(this);
                    ReminderNotifyJob.disable(this);
                    if(!userEdition()){new OfflineStore(MainActivity.this).disable();new OfflineQueue(MainActivity.this).discardAll();}
                    TodayWidget.setEnabled(MainActivity.this,false);
                    credentials.clear();
                    TodayWidget.clear(MainActivity.this);
                    CookieManager.getInstance().removeAllCookies(null);
                    CookieManager.getInstance().flush();
                    return null;
                }, value -> { if(nativeIntake!=null)nativeIntake.discard(); token = null; server = null; if(userEdition()) WebStorage.getInstance().deleteAllData(); pairing(); }, status)).show();
        });
        button("Забыть локальное подключение", () -> {
            if (busy || opening) return;
            new AlertDialog.Builder(this).setMessage(userEdition() ? "Удалить локальное подключение, черновики и кэш? Серверные записи сохранятся. Ключ останется действующим до отзыва или истечения срока." : "Удалить локальную копию и очередь неотправленных записей? Ключ на сервере останется действующим до отзыва в MiniApp или истечения срока.")
                .setNegativeButton("Отмена", null).setPositiveButton("Забыть", (d,w) -> run(() -> {
                    if(android.os.Build.VERSION.SDK_INT>=30) {
                        try { VaultBiometrics.forget(this,server,token); } catch(Exception ignored) {}
                    }
                    TelegramNotifyJob.disable(this);
                    ReminderNotifyJob.disable(this);
                    if(!userEdition()){new OfflineStore(MainActivity.this).disable();new OfflineQueue(MainActivity.this).discardAll();}
                    TodayWidget.setEnabled(MainActivity.this,false);
                    credentials.clear();
                    TodayWidget.clear(MainActivity.this);
                    CookieManager.getInstance().removeAllCookies(null);
                    CookieManager.getInstance().flush(); return null;
                }, value -> { if(nativeIntake!=null)nativeIntake.discard(); token = null; server = null; if(userEdition()) WebStorage.getInstance().deleteAllData(); pairing(); }, status)).show();
        });
    }
    private void openWorkspace(TextView status) {
        if (opening || busy || web != null) return;
        run(() -> Api.request(server, userEdition() ? "full/user-web-session" : "full/web-session", token, null), value -> {
            opening = true;
            final int generation = screen;
            CookieManager cookies = CookieManager.getInstance();
            cookies.setAcceptCookie(true);
            cookies.setCookie(server, (String) value, ok -> {
                opening = false;
                if (!alive || generation != screen) return;
                if (!Boolean.TRUE.equals(ok)) { status.setText("Не удалось создать защищённую сессию"); return; }
                cookies.flush();
                showWorkspace();
            });
        }, status);
    }
    private boolean trusted(String url) {
        try {
            Uri u = Uri.parse(url);
            Uri base = Uri.parse(server);
            return "https".equals(u.getScheme()) && base.getHost().equalsIgnoreCase(u.getHost())
                && (u.getPort() == -1 || u.getPort() == 443) && u.getUserInfo() == null;
        } catch (Exception e) { return false; }
    }
    private void external(String url) {
        try {
            Uri u = Uri.parse(url);
            if ("https".equals(u.getScheme()) || "http".equals(u.getScheme()))
                startActivity(new Intent(Intent.ACTION_VIEW, u));
        } catch (Exception e) { Toast.makeText(this, "Не удалось открыть ссылку", Toast.LENGTH_SHORT).show(); }
    }
    // Only the authenticated NPCore page may use hardware. Never grant protected
    // media or any permission to an external origin or an old WebView.
    private boolean hardwareOrigin(WebView view, String origin) {
        if (!alive || isFinishing() || view != web || view == null ||
                !trusted(origin) || !trusted(view.getUrl())) return false;
        Uri u = Uri.parse(origin);
        String p = u.getPath();
        return (p == null || p.isEmpty() || "/".equals(p)) &&
            u.getQuery() == null && u.getFragment() == null &&
            "/android/app".equals(Uri.parse(view.getUrl()).getPath());
    }
    private boolean hasPermission(String name) {
        return checkSelfPermission(name) == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }
    private String mediaPermission(String resource) {
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) return android.Manifest.permission.RECORD_AUDIO;
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) return android.Manifest.permission.CAMERA;
        return null;
    }
    private boolean mediaGranted(String[] resources) {
        if(resources==null||resources.length<1||resources.length>2)return false;
        java.util.HashSet<String> seen=new java.util.HashSet<>();
        for(String resource:resources){
            String permission=mediaPermission(resource);
            if(permission==null||!seen.add(resource)||!hasPermission(permission))return false;
        }
        return true;
    }
    private void completeHardwareIfResumed(){
        if(hardwareResultReady&&quickResumed&&!privacyBlocked()){
            finishHardwarePermission(hardwareResultAllowed);
        }
    }
    private boolean locationGranted() {
        return hasPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) ||
            hasPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION);
    }
    private boolean hardwarePending() {
        return permissionPromptInFlight || pendingMedia != null || pendingLocation != null;
    }
    private void finishHardwarePermission(boolean allow) {
        PermissionRequest media = pendingMedia;
        String[] resources = pendingMediaResources;
        hardwareResultReady=false;
        GeolocationPermissions.Callback location = pendingLocation;
        String origin = pendingLocationOrigin;
        WebView view = permissionView;
        pendingMedia = null; pendingMediaResources=null; pendingLocation = null;
        pendingLocationOrigin = null; permissionView = null;
        if (media != null) {
            try {
                if (allow && quickResumed && !privacyBlocked() && hardwareOrigin(view,media.getOrigin().toString()) &&
                    mediaGranted(resources))
                    media.grant(resources);
                else media.deny();
            } catch (Exception ignored) {}
        }
        if (location != null) {
            try { location.invoke(origin,allow && !privacyBlocked() && hardwareOrigin(view,origin) && locationGranted(),false); }
            catch (Exception ignored) {}
        }
    }
    private void askHardware(String[] permissions) {
        permissionPromptInFlight=true;
        try { requestPermissions(permissions,WEB_PERMISSION); }
        catch (Exception e) { permissionPromptInFlight=false; finishHardwarePermission(false); }
    }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results) {
        super.onRequestPermissionsResult(code,permissions,results);
        if(code==45 && results.length>0 && results[0]==android.content.pm.PackageManager.PERMISSION_GRANTED && token!=null) TelegramNotifyJob.enable(this);
        if(code==46 && results.length>0 && results[0]==android.content.pm.PackageManager.PERMISSION_GRANTED && token!=null) ReminderNotifyJob.enable(this);
        if(code==WEB_PERMISSION) {
            permissionPromptInFlight=false;
            hardwareResultReady=true;
            hardwareResultAllowed=results.length>0;
            completeHardwareIfResumed();
        }
    }
    private boolean trustedWorkspace(WebView view,String url) {
        return hardwareOrigin(view,server) && trusted(url) &&
            "/android/app".equals(Uri.parse(url).getPath());
    }
    private void setFullscreen(boolean enabled) {
        fullscreen=enabled;
        if(android.os.Build.VERSION.SDK_INT>=30){
            android.view.WindowInsetsController controller=getWindow().getInsetsController();
            if(controller!=null){
                controller.setSystemBarsBehavior(android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                if(enabled)controller.hide(android.view.WindowInsets.Type.systemBars());
                else controller.show(android.view.WindowInsets.Type.systemBars());
            }
        }else{
            getWindow().getDecorView().setSystemUiVisibility(enabled?
                View.SYSTEM_UI_FLAG_FULLSCREEN|View.SYSTEM_UI_FLAG_HIDE_NAVIGATION|View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY:0);
        }
        getWindow().getDecorView().requestApplyInsets();
    }
    private void clearBlob() {
        blobHandler.removeCallbacks(blobTimeout);
        if(blobBytes!=null)java.util.Arrays.fill(blobBytes,(byte)0);
        blobBytes=null;blobId=null;blobName=null;blobExpected=0;blobOffset=0;
    }
    private String safeName(String name) {
        StringBuilder out=new StringBuilder();
        for(int i=0;i<name.length()&&out.length()<160;i++){
            char ch=name.charAt(i);
            out.append(ch=='/'||ch==92||Character.isISOControl(ch)?'_':ch);
        }
        String cleaned=out.toString().trim();
        return cleaned.isEmpty()||cleaned.equals(".")||cleaned.equals("..")?"file":cleaned;
    }
    private String blobCommand(JSONObject p) throws Exception {
        String action=p.getString("action");
        if("begin".equals(action)){
            if(blobPicker||blobId!=null||pendingDownload!=null)return "";
            int size=p.getInt("size");
            if(size<0||size>BLOB_LIMIT)return "";
            blobName=safeName(p.optString("name","file"));
            blobExpected=size;blobOffset=0;blobBytes=new byte[size];
            blobId=java.util.UUID.randomUUID().toString();
            blobHandler.postDelayed(blobTimeout,30000);
            return blobId;
        }
        if(blobId==null||!blobId.equals(p.optString("id"))||blobPicker)return "";
        if("abort".equals(action)){clearBlob();return "ok";}
        if("chunk".equals(action)){
            String encoded=p.getString("data");
            if(encoded.length()>65536||p.getInt("offset")!=blobOffset){clearBlob();return "";}
            byte[] part=android.util.Base64.decode(encoded,android.util.Base64.NO_WRAP);
            if(part.length==0||part.length>BLOB_CHUNK||part.length>blobExpected-blobOffset){
                java.util.Arrays.fill(part,(byte)0);clearBlob();return "";
            }
            System.arraycopy(part,0,blobBytes,blobOffset,part.length);
            blobOffset+=part.length;java.util.Arrays.fill(part,(byte)0);
            return "ok";
        }
        if("finish".equals(action)&&blobOffset==blobExpected){
            Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/octet-stream");intent.putExtra(Intent.EXTRA_TITLE,blobName);
            blobPicker=true;blobHandler.removeCallbacks(blobTimeout);
            try{startActivityForResult(intent,45);return "ok";}
            catch(Exception e){blobPicker=false;clearBlob();return "";}
        }
        clearBlob();return "";
    }
    private void saveBlob(byte[] bytes,Uri destination) {
        worker.execute(()->{
            boolean ok=false;
            try(OutputStream out=getContentResolver().openOutputStream(destination,"w")){
                if(out==null)throw new java.io.IOException();
                out.write(bytes);out.flush();ok=true;
            }catch(Exception e){
                ok=false;
                try{android.provider.DocumentsContract.deleteDocument(getContentResolver(),destination);}catch(Exception ignored){}
            }finally{java.util.Arrays.fill(bytes,(byte)0);}
            final boolean success=ok;
            runOnUiThread(()->{if(alive)Toast.makeText(this,success?"Файл сохранён":"Не удалось сохранить файл",Toast.LENGTH_LONG).show();});
        });
    }
    // A vault-bearing WebView must never be unprotected. Destroy it first.
    private void allowRegularCapture(WebView view) {
        final long epoch=++captureEpoch;
        if(!privacyCaptureAllowed()||!captureReady||vaultCaptureLocked||vaultVisible||!trustedWorkspace(view,view.getUrl()))return;
        view.postVisualStateCallback(epoch,new WebView.VisualStateCallback(){
            @Override public void onComplete(long id){
                view.post(()->{
                    if(epoch==captureEpoch&&privacyCaptureAllowed()&&captureReady&&!vaultCaptureLocked&&!vaultVisible&&
                        trustedWorkspace(view,view.getUrl()))
                        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                });
            }
        });
    }
    private void resetCaptureWorkspace(WebView view,String tab) {
        clearChatRecorder();
        if(view!=web||!vaultCaptureLocked||vaultVisible||!trustedWorkspace(view,view.getUrl())||
            hardwarePending()||chooser!=null||blobPicker||blobId!=null||pendingDownload!=null)return;
        if(nativeIntake!=null)nativeIntake.cancel();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        captureEpoch++;
        captureReady=false;
        if(vaultBiometrics!=null)vaultBiometrics.cancel();
        finishHardwarePermission(false);
        clearBlob();
        if(fullscreen)setFullscreen(false);
        web=null;
        view.stopLoading();
        android.view.ViewParent parent=view.getParent();
        if(parent instanceof android.view.ViewGroup)((android.view.ViewGroup)parent).removeView(view);
        view.destroy();
        captureRestoreTab=tab;
        showWorkspace();
    }
    private void showWorkspace() {
        if(web!=null)return;
        captureEpoch++;
        captureReady=false;
        captureResetPending=false;
        vaultCaptureLocked=false;
        vaultVisible=false;
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        screen++;
        workspaceReady = false;
        web = new WebView(this);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        WebView.setWebContentsDebuggingEnabled(false);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setGeolocationEnabled(true);
        settings.setTextZoom(90);
        settings.setUserAgentString(settings.getUserAgentString()+" NPCoreAndroidQR/1 NPCoreAndroidFiles/1 NPCoreAndroidCompact/1 NPCoreAndroidBio/1 NPCoreAndroidCapture/2 NPCoreReminderNotice/1"+(userEdition()?" NPCoreAndroidUserTelegram/1 NPCoreAndroidQuick/1 NPCoreAndroidMedia/1 NPCoreAndroidNativeRecord/1":" NPCoreAndroidTelegram/1 NPCoreAndroidPrivacy/1 NPCoreAndroidQuick/1 NPCoreAndroidMedia/1 NPCoreAndroidNativeRecord/1"));
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSafeBrowsingEnabled(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (privacyBlocked()) return true;
                String url = request.getUrl().toString();
                if (trusted(url)) return false;
                if (request.isForMainFrame() && request.hasGesture()) external(url);
                return true;
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
        workoutFocus.release();
                if(view==web)clearChatRecorder();
                if(view!=web)return;
                if(nativeIntake!=null)nativeIntake.cancel();
                captureEpoch++;
                captureReady=false;
                vaultVisible=false;
                if(vaultBiometrics!=null)vaultBiometrics.cancel();
                if (permissionView==view) finishHardwarePermission(false);
                clearBlob();
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                if(fullscreen)setFullscreen(false);
                workspaceReady=false;
            }
            @Override public void onPageFinished(WebView view, String url) {
                if(view!=web)return;
                workspaceReady = trusted(url);
                if(trustedWorkspace(view,url)){
                    view.evaluateJavascript("window.npWorkoutFocusV1=true",null);
                     captureReady=true;
                    String restore=captureRestoreTab;
                    captureRestoreTab=null;
                    String script="";
                    if(restore!=null)script="if(typeof showTab==='function' && typeof currentTab==='string' && currentTab!=="+
                        JSONObject.quote(restore)+")showTab("+JSONObject.quote(restore)+");";
                    view.evaluateJavascript(script+"if(typeof NPCoreAndroidCaptureReady==='function')NPCoreAndroidCaptureReady();else if(typeof NPCoreAndroidTab==='function' && typeof currentTab==='string')NPCoreAndroidTab(currentTab);",ignored->pumpQuick());
                }
            }
            @Override public void onReceivedError(WebView view,WebResourceRequest req,android.webkit.WebResourceError error){
                if(view!=web||!req.isForMainFrame())return;
                leaveWorkspace();
                Toast.makeText(MainActivity.this,"Нет связи с NPCore. Можно открыть локальную копию и очередь.",Toast.LENGTH_LONG).show();
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse response) {
                if(view!=web)return;
                if (req.isForMainFrame() && (response.getStatusCode()==401 || response.getStatusCode()==403)) {
                    TodayWidget.clear(MainActivity.this);
                    if(!userEdition())new OfflineStore(MainActivity.this).clearData();
                    leaveWorkspace();
                    Toast.makeText(MainActivity.this,"Подключи NPCore заново",Toast.LENGTH_LONG).show();
                }
            }
        });
        final WebView permissionOwner = web;
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onJsPrompt(WebView view,String url,String message,String value,JsPromptResult result){
                if(privacyBlocked()){result.cancel();return true;}
                if("NPCore:workoutFocus:v1".equals(message)){
                     if(!quickReady(view)||!trustedWorkspace(view,url)){result.cancel();return true;}
                     if("end".equals(value)){workoutFocus.release();result.confirm("ok");}
                     else if("begin".equals(value))result.confirm(workoutFocus.begin()?"ok":"denied");
                     else result.cancel();
                     return true;
                 }
                 if("NPCore:privacy:v1".equals(message)){
                    if(nativePrivacy==null||token==null||!trustedWorkspace(view,url)||!"settings".equals(value)){result.cancel();return true;}
                    result.confirm("ok");view.post(()->{if(!privacyBlocked()&&trustedWorkspace(view,url))nativePrivacy.showSettings();});return true;
                }
                if("NPCore:chat-record:v1".equals(message)){
                    if(token==null||vaultVisible||!quickReady(view)||!trustedWorkspace(view,url)){
                        result.cancel();return true;
                    }
                    if(!hasPermission(android.Manifest.permission.RECORD_AUDIO)||
                        ("begin:video".equals(value)&&!hasPermission(android.Manifest.permission.CAMERA))||hardwarePending()){
                        clearChatRecorder();result.cancel();return true;
                    }
                    if(chatRecorder==null)chatRecorder=new NativeChatRecorder(MainActivity.this);
                    result.confirm(chatRecorder.command(value));return true;
                }
                if("NPCore:media-permissions:v1".equals(message)){
                    if(token==null||vaultVisible||!quickResumed||!trustedWorkspace(view,url)||
                        (!"audio".equals(value)&&!"video".equals(value))){result.cancel();return true;}
                    java.util.ArrayList<String> missing=new java.util.ArrayList<>();
                    if(!hasPermission(android.Manifest.permission.RECORD_AUDIO))missing.add(android.Manifest.permission.RECORD_AUDIO);
                    if("video".equals(value)&&!hasPermission(android.Manifest.permission.CAMERA))missing.add(android.Manifest.permission.CAMERA);
                    if(missing.isEmpty()){result.confirm("ok");return true;}
                    if(hardwarePending()){result.confirm("busy");return true;}
                    result.confirm("permission");
                    view.post(()->{if(quickResumed&&!privacyBlocked()&&trustedWorkspace(view,url)&&!hardwarePending())askHardware(missing.toArray(new String[0]));});
                    return true;
                }
                if("NPCore:reminder-notify:v1".equals(message)){
                    if(token==null||!quickReady(view)||!trustedWorkspace(view,url)){result.cancel();return true;}
                    if("settings".equals(value)){result.confirm("ok");view.post(()->showReminderNotificationSettings());}
                    else if("refresh".equals(value)){ReminderNotifyJob.immediate(MainActivity.this);TodayWidget.refresh(MainActivity.this);result.confirm("ok");}
                    else result.cancel();
                    return true;
                }
                if("NPCore:telegram-notify:v1".equals(message)){
                    if(token==null||!quickReady(view)||!trustedWorkspace(view,url)){result.cancel();return true;}
                    if("off".equals(value)){TelegramNotifyJob.disable(MainActivity.this);result.confirm("ok");}
                    else if("on".equals(value)){
                        if(android.os.Build.VERSION.SDK_INT>=33&&!hasPermission("android.permission.POST_NOTIFICATIONS")){
                            try { requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},45);result.confirm("permission"); }
                            catch (RuntimeException e) { result.confirm("denied"); }
                        }else result.confirm(TelegramNotifyJob.enable(MainActivity.this)?"ok":"denied");
                    }else result.cancel();
                    return true;
                }
                if("NPCore:bio:v1".equals(message)){
                    if(vaultBiometrics==null||value==null||!vaultVisible||!trustedWorkspace(view,url)){result.cancel();return true;}
                    vaultBiometrics.handle(server,token,value,result,()->vaultVisible&&trustedWorkspace(view,url));
                    return true;
                }
                if(!"NPCore:files:v1".equals(message)&&!"NPCore:fullscreen:v1".equals(message)&&!"NPCore:capture:v1".equals(message))
                    return super.onJsPrompt(view,url,message,value,result);
                if(!trustedWorkspace(view,url)||value==null||value.length()>70000){result.cancel();return true;}
                try{
                    if("NPCore:capture:v1".equals(message)){
                        if("vault".equals(value)){
                            clearChatRecorder();
                            captureEpoch++;
                            vaultCaptureLocked=true;
                            vaultVisible=true;
                            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                        }else if("regular".equals(value)){
                            vaultVisible=false;
                            if(vaultBiometrics!=null)vaultBiometrics.cancel();
                            allowRegularCapture(view);
                        }else if(value.matches("reset:[a-z0-9]{1,32}")&&!"reset:vault".equals(value)){
                            if(!vaultCaptureLocked||vaultVisible||captureResetPending||hardwarePending()||
                                chooser!=null||blobPicker||blobId!=null||pendingDownload!=null){result.cancel();return true;}
                            captureResetPending=true;
                            String next=value.substring(6);
                            result.confirm("ok");
                            view.post(()->{captureResetPending=false;resetCaptureWorkspace(view,next);});
                            return true;
                        }else{result.cancel();return true;}
                        result.confirm("ok");
                    }else if("NPCore:fullscreen:v1".equals(message)){
                        if(!"on".equals(value)&&!"off".equals(value)){result.cancel();return true;}
                        setFullscreen("on".equals(value));result.confirm("ok");
                    }else result.confirm(blobCommand(new JSONObject(value)));
                }catch(Exception e){if(!blobPicker)clearBlob();result.cancel();}
                return true;
            }
            @Override public void onPermissionRequest(PermissionRequest request) {
                String[] resources = request.getResources();
                if (privacyBlocked() || !hardwareOrigin(permissionOwner,request.getOrigin().toString()) ||
                    !quickResumed || hardwarePending() || resources==null || resources.length<1 || resources.length>2) {
                    request.deny(); return;
                }
                java.util.HashSet<String> seen=new java.util.HashSet<>();
                java.util.ArrayList<String> missing=new java.util.ArrayList<>();
                for(String resource:resources){
                    String permission=mediaPermission(resource);
                    if(permission==null||!seen.add(resource)){request.deny();return;}
                    if(!hasPermission(permission))missing.add(permission);
                }
                if(missing.isEmpty()){
                    request.grant(resources.clone());return;
                }
                pendingMedia=request; pendingMediaResources=resources.clone(); permissionView=permissionOwner;
                askHardware(missing.toArray(new String[0]));
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if(pendingMedia==request){pendingMedia=null;pendingMediaResources=null;permissionView=null;}
            }
            @Override public void onGeolocationPermissionsShowPrompt(String origin,GeolocationPermissions.Callback callback) {
                if (privacyBlocked() || !hardwareOrigin(permissionOwner,origin) || hardwarePending()) {
                    callback.invoke(origin,false,false); return;
                }
                if (locationGranted()) { callback.invoke(origin,true,false); return; }
                pendingLocation=callback; pendingLocationOrigin=origin; permissionView=permissionOwner;
                askHardware(new String[]{android.Manifest.permission.ACCESS_FINE_LOCATION,
                    android.Manifest.permission.ACCESS_COARSE_LOCATION});
            }
            @Override public void onGeolocationPermissionsHidePrompt() {
                if(permissionView==permissionOwner && pendingLocation!=null) {
                    pendingLocation=null; pendingLocationOrigin=null; permissionView=null;
                }
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (privacyBlocked() || view != web) { callback.onReceiveValue(null); return true; }
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = callback;
                try { startActivityForResult(params.createIntent(), 42); return true; }
                catch (Exception e) { chooser = null; callback.onReceiveValue(null); return true; }
            }
        });
        web.setDownloadListener((url, ua, disposition, mime, length) -> {
            if (privacyBlocked() || !trusted(url) || pendingDownload != null || blobId != null || blobPicker) {
                Toast.makeText(this,"Этот способ скачивания недоступен",Toast.LENGTH_SHORT).show();
                return;
            }
            String filename = URLUtil.guessFileName(url, disposition, mime);
            filename = safeName(filename);
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/octet-stream");
            intent.putExtra(Intent.EXTRA_TITLE, filename);
            pendingDownload = url;
            try { startActivityForResult(intent, 43); }
            catch (Exception e) { pendingDownload=null; Toast.makeText(this,"Не удалось выбрать место сохранения",Toast.LENGTH_SHORT).show(); }
        });
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(14,17,22));
        root.setDescendantFocusability(android.view.ViewGroup.FOCUS_AFTER_DESCENDANTS);
        root.addView(web, new FrameLayout.LayoutParams(-1,-1));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
        } else {
            getWindow().getDecorView().setSystemUiVisibility(0);
        }
        root.setPadding(dp(6),dp(8),dp(6),dp(8));
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            int left=0, top=0, right=0, bottom=0;
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets safe = insets.getInsets(
                    android.view.WindowInsets.Type.systemBars() |
                    android.view.WindowInsets.Type.displayCutout());
                android.graphics.Insets ime = insets.getInsets(android.view.WindowInsets.Type.ime());
                left=safe.left; top=safe.top; right=safe.right;
                bottom=Math.max(safe.bottom,ime.bottom);
            }
            int l=left+dp(6), t=top+dp(8), r=right+dp(6), b=bottom+dp(8);
            if (view.getPaddingLeft()!=l || view.getPaddingTop()!=t ||
                view.getPaddingRight()!=r || view.getPaddingBottom()!=b) {
                view.setPadding(l,t,r,b);
            }
            // The root owns these insets; do not apply them again in WebView.
            if (android.os.Build.VERSION.SDK_INT >= 30) return android.view.WindowInsets.CONSUMED;
            return insets;
        });
        privateContent(root);
        web.requestFocus(View.FOCUS_FORWARD);
        root.requestApplyInsets();
        web.loadUrl(server + "/android/app");
    }
    private void leaveWorkspace() {
        clearChatRecorder();
        if(nativeIntake!=null)nativeIntake.cancel();
        captureEpoch++;
        captureReady=false;
        captureRestoreTab=null;
        vaultVisible=false;
        if(vaultBiometrics!=null)vaultBiometrics.cancel();
        finishHardwarePermission(false);
        clearBlob();if(fullscreen)setFullscreen(false);
        if (web != null) { web.stopLoading(); web.destroy(); web = null; }
        workspaceReady = false;
        home();
    }
    private void saveDownload(String url, Uri destination) {
        final String session = CookieManager.getInstance().getCookie(url);
        worker.execute(() -> {
            boolean ok = false;
            HttpsURLConnection c = null;
            try {
                if (!trusted(url) || session == null || session.isEmpty()) throw new java.io.IOException();
                c = (HttpsURLConnection)new URL(url).openConnection();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(15000);
                c.setReadTimeout(30000);
                c.setRequestProperty("Cookie",session);
                c.setRequestProperty("Cache-Control","no-store");
                if(c.getResponseCode()!=200) throw new java.io.IOException();
                final long limit = 128L*1024*1024;
                if(c.getContentLengthLong()>limit) throw new java.io.IOException();
                try(InputStream in=c.getInputStream(); OutputStream out=getContentResolver().openOutputStream(destination,"w")){
                    if(out==null) throw new java.io.IOException();
                    byte[] buf=new byte[32768]; long total=0; int n;
                    while((n=in.read(buf))!=-1) {
                        total+=n;
                        if(total>limit || Thread.currentThread().isInterrupted()) throw new java.io.IOException();
                        out.write(buf,0,n);
                    }
                    if(c.getContentLengthLong()>=0 && total!=c.getContentLengthLong()) throw new java.io.IOException();
                    out.flush();
                }
                ok=true;
            } catch(Exception e) {
                try { android.provider.DocumentsContract.deleteDocument(getContentResolver(),destination); } catch(Exception ignored) {}
            } finally { if(c!=null)c.disconnect(); }
            final boolean success=ok;
            runOnUiThread(()->{if(alive)Toast.makeText(this,success?"Файл сохранён":"Не удалось сохранить файл",Toast.LENGTH_LONG).show();});
        });
    }
    @Override protected void onActivityResult(int requestCode,int resultCode,Intent data) {
        super.onActivityResult(requestCode,resultCode,data);
        if(requestCode==45){
            blobPicker=false;
            byte[] bytes=blobBytes;
            blobBytes=null;clearBlob();
            if(resultCode==RESULT_OK&&data!=null&&data.getData()!=null){
                Uri destination=data.getData();
                if(bytes!=null&&web!=null&&trustedWorkspace(web,web.getUrl()))saveBlob(bytes,destination);
                else {
                    if(bytes!=null)java.util.Arrays.fill(bytes,(byte)0);
                    worker.execute(()->{try{android.provider.DocumentsContract.deleteDocument(getContentResolver(),destination);}catch(Exception ignored){}});
                    Toast.makeText(this,"Сохранение отменено: страница изменилась",Toast.LENGTH_LONG).show();
                }
            }else if(bytes!=null)java.util.Arrays.fill(bytes,(byte)0);
            return;
        }
        if(requestCode==43) {
            String url=pendingDownload; pendingDownload=null;
            if(resultCode==RESULT_OK && data!=null && data.getData()!=null && url!=null) saveDownload(url,data.getData());
            return;
        }
        if(requestCode==42 && chooser!=null) {
            chooser.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode,data));
            chooser=null;
        }
    }
    private void offlineQueue() {
        if(userEdition()||busy||opening||privacyBlocked()||token==null)return;
        page("Офлайн-записи");
        button("← Главная",()->{if(!busy)home();});
        if(!new OfflineStore(this).lockEnabled()){
            text("Включи блокировку NPCore в настройках конфиденциальности.",16);return;
        }
        text("Новые заметки и задачи сохраняются в зашифрованной очереди. При восстановлении связи приложение отправляет их с неизменным идентификатором. Задачи создаются в списке по умолчанию.",14);
        OfflineQueue queue=new OfflineQueue(this);
        final String origin=server,credential=token;
        android.widget.Spinner kind=new android.widget.Spinner(this);
        kind.setAdapter(new android.widget.ArrayAdapter<String>(this,android.R.layout.simple_spinner_dropdown_item,new String[]{"Заметка","Задача"}));
        content.addView(kind);
        EditText body=new EditText(this);
        body.setHint("Текст новой записи");body.setMinLines(3);body.setMaxLines(8);
        body.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        body.setSaveEnabled(false);body.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        body.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(4000)});
        content.addView(body);
        TextView status=text("",15);
        LinearLayout rows=new LinearLayout(this);rows.setOrientation(LinearLayout.VERTICAL);content.addView(rows);
        int generation=screen;
        Result draw=value->{
            rows.removeAllViews();
            JSONArray pending=(JSONArray)value;
            status.setText("В очереди: "+pending.length());
            for(int i=0;i<pending.length();i++){
                JSONObject row=pending.getJSONObject(i);
                String state=row.getString("state"),id=row.getString("request_id");
                TextView item=new TextView(this);item.setTextSize(15);item.setPadding(0,dp(8),0,dp(6));
                item.setText(("todo".equals(row.getString("kind"))?"Задача":"Заметка")+(row.has("record_id")?" · правка #"+row.optLong("record_id"):" · новая")+" · "+
                    ("review".equals(state)?"Проверить на сервере":"error".equals(state)?"Ошибка — нужна проверка":"Ожидает отправки")+"\n"+row.getString("text"));
                rows.addView(item);
                Button remove=new Button(this);remove.setAllCaps(false);remove.setText("Убрать из очереди");rows.addView(remove);
                remove.setOnClickListener(v->{
                    if(busy||offlineSyncRunning||privacyBlocked())return;
                    new AlertDialog.Builder(this).setMessage("Убрать локальную запись? Если сервер уже сохранил её, серверная запись останется.")
                        .setNegativeButton("Отмена",null).setPositiveButton("Убрать",(d,w)->{
                            if(!busy&&!offlineSyncRunning&&!privacyBlocked())run(()->{queue.remove(origin,credential,id);return queue.list(origin,credential);},thisValue->{
                                // Refresh through the active screen callback.
                                if(queueRefresh!=null)queueRefresh.run();
                            },status);
                        }).show();
                });
            }
        };
        queueRefresh=()->{
            if(screen==generation&&!busy&&!privacyBlocked())run(()->queue.list(origin,credential),draw,status);
        };
        button("Сохранить в очередь",()->{
            if(busy||privacyBlocked())return;
            final String value=body.getText().toString();
            if(value.trim().isEmpty()){status.setText("Введи текст записи");return;}
            final String type=kind.getSelectedItemPosition()==0?"note":"todo";
            run(()->{queue.add(origin,credential,type,value);return queue.list(origin,credential);},result->{
                if(body.getText().toString().equals(value))body.setText("");
                draw.accept(result);scheduleOfflineSync();
            },status);
        });
        button("Синхронизировать",()->{
            if(busy||offlineSyncRunning||privacyBlocked())return;
            run(()->{queue.sync(origin,credential);return queue.list(origin,credential);},draw,status);
        });
        button("Обновить список",()->{if(queueRefresh!=null)queueRefresh.run();});
        button("Удалить всю локальную очередь",()->{
            if(busy||offlineSyncRunning||privacyBlocked())return;
            new AlertDialog.Builder(this).setMessage("Удалить все неотправленные записи с телефона? Серверные записи сохранятся.")
                .setNegativeButton("Отмена",null).setPositiveButton("Удалить",(d,w)->{
                    if(!busy&&!offlineSyncRunning&&!privacyBlocked())run(()->{queue.discardAll();return new JSONArray();},draw,status);
                }).show();
        });
        queueRefresh.run();
    }
    private void offlineRecords() {
        if(userEdition()||busy||opening||privacyBlocked()||token==null)return;
        OfflineStore store=new OfflineStore(this);
        page("Офлайн-копия");
        button("← Главная", () -> {if(!busy)home();});
        if(!store.lockEnabled()){
            text("Включи блокировку NPCore в настройках конфиденциальности. Без неё локальная копия недоступна.",16);
            return;
        }
        button("Создать запись без связи / очередь",()->offlineQueue());
        text("До 50 заметок и 200 задач. Можно поставить правку текста в очередь; при изменении записи на сервере потребуется проверка. Без вложений и переписки. Копия хранится до 24 часов и удаляется после перезагрузки телефона при следующем открытии.",14);
        TextView status=text("",15);
        LinearLayout rows=new LinearLayout(this);
        rows.setOrientation(LinearLayout.VERTICAL);
        content.addView(rows);
        final String origin=server, credential=token;
        Result display=value->{
            rows.removeAllViews();
            if(value==null){status.setText("Нет действующей локальной копии. Обнови при подключении к серверу.");return;}
            JSONObject data=(JSONObject)value;
            String date=new java.text.SimpleDateFormat("dd.MM.yyyy HH:mm",java.util.Locale.getDefault()).format(new java.util.Date(data.getLong("updated")*1000L));
            status.setText("Копия от "+date+(data.optBoolean("limited")?" · показана часть записей":""));
            for(String section:new String[]{"tasks","notes"}){
                TextView label=new TextView(this);label.setText("tasks".equals(section)?"Задачи":"Заметки");label.setTextSize(20);label.setPadding(0,dp(16),0,dp(8));rows.addView(label);
                JSONArray items=data.getJSONArray(section);
                if(items.length()==0){TextView empty=new TextView(this);empty.setText("Нет записей");rows.addView(empty);}
                for(int i=0;i<items.length();i++){
                    JSONObject item=items.getJSONObject(i);
                    TextView row=new TextView(this);row.setTextSize(16);row.setPadding(0,dp(8),0,dp(8));
                    String list=item.optString("list","");
                    row.setText((list.isEmpty()?"":list+" · ")+(item.optBoolean("done")?"✓ ":"")+item.getString("text"));rows.addView(row);
                    if(item.optLong("id",0)>0&&item.optString("revision","").matches("[a-f0-9]{64}")){
                        Button edit=new Button(this);edit.setAllCaps(false);edit.setText("Править текст офлайн");rows.addView(edit);
                        final String type="tasks".equals(section)?"todo":"note";
                        edit.setOnClickListener(v->offlineEdit(origin,credential,type,item,status));
                    }
                }
            }
        };
        Runnable read=()->{
            if(busy||privacyBlocked())return;
            rows.removeAllViews();run(()->store.load(origin,credential),display,status);
        };
        Runnable refresh=()->{
            if(busy||privacyBlocked())return;
            rows.removeAllViews();
            run(()->{
                JSONObject data=(JSONObject)Api.request(origin,"offline-snapshot",credential,null);
                JSONObject saved=credentials.load();
                if(saved==null||!origin.equals(saved.getString("origin"))||!credential.equals(saved.getString("token")))throw new IllegalStateException();
                store.save(origin,credential,data);return data;
            },display,status);
        };
        button("Показать сохранённую копию",read);
        button("Обновить копию с сервера",()->{
            if(busy||privacyBlocked())return;
            if(store.enabled()){refresh.run();return;}
            new AlertDialog.Builder(this).setTitle("Офлайн-доступ").setMessage("Разрешить сохранить на этом телефоне зашифрованные тексты задач и заметок? При отсутствии связи сервер не может проверить отзыв доступа. Не сохраняй копию на чужом устройстве.")
                .setNegativeButton("Отмена",null).setPositiveButton("Разрешить",(d,w)->{
                    if(!privacyBlocked()&&store.enable())refresh.run();
                }).show();
        });
        button("Удалить локальную копию",()->{
            if(busy||privacyBlocked())return;
            rows.removeAllViews();run(()->{store.disable();return null;},v->status.setText("Копия удалена, серверные записи сохранены"),status);
        });
        if(store.enabled())read.run();else status.setText("Офлайн-копия ещё не включена.");
    }
    private void offlineEdit(String origin,String credential,String type,JSONObject item,TextView status){
        if(busy||offlineSyncRunning||privacyBlocked())return;
        EditText body=new EditText(this);
        body.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        body.setSaveEnabled(false);body.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        body.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(4000)});
        body.setText(item.optString("text"));body.setMinLines(3);
        AlertDialog form=new AlertDialog.Builder(this).setTitle("Офлайн-правка текста").setView(body)
            .setNegativeButton("Отмена",null).setPositiveButton("В очередь",null).create();
        offlineEditForm=form;
        form.setOnDismissListener(d->{if(offlineEditForm==form)offlineEditForm=null;});
        form.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        form.show();
        form.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            if(busy||offlineSyncRunning||privacyBlocked())return;
            String value=body.getText().toString();
            if(value.trim().isEmpty()){body.setError("Нужен текст");return;}
            if(value.equals(item.optString("text"))){form.dismiss();return;}
            form.dismiss();
            run(()->new OfflineQueue(this).addEdit(origin,credential,type,value,item.getLong("id"),item.getString("revision")),output->{
                status.setText("Правка в очереди. Обнови копию после синхронизации.");scheduleOfflineSync();
            },status);
        });
    }
    private void records(String action, String title) {
        if (busy || opening) return;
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
        if (privacyBlocked()) { finish(); return; }
        if (busy || opening) return;
        if (web != null) {
            if (!workspaceReady) { leaveWorkspace(); return; }
            web.evaluateJavascript("(typeof NPCoreAssistantBack==='function' && NPCoreAssistantBack()) || (typeof NPCoreTelegramBack==='function' && NPCoreTelegramBack()) || (typeof NPCoreAndroidBack==='function' && NPCoreAndroidBack())", result -> {
                if (!"true".equals(result) && web != null) {
                    if(fullscreen){
                        setFullscreen(false);
                        web.evaluateJavascript("if(typeof NPCoreAndroidFullscreenChanged==='function') NPCoreAndroidFullscreenChanged(false)",null);
                    }else finish();
                }
            });
            return;
        }
        super.onBackPressed();
    }
    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if(nativeIntake!=null){acceptQuick(intent);if(nativeIntake.hasPending()&&web==null&&!busy&&!opening&&token!=null&&!privacyBlocked())startup();else pumpQuick();}
    }
    @Override protected void onResume() {
        super.onResume();
        quickResumed=true;
        if(userEdition()){maybeBeginInitialUserLogin();if(loginProof!=null)pollUserLogin();}
        listenOfflineNetwork();
        if(nativePrivacy!=null)nativePrivacy.resume();
        completeHardwareIfResumed();
        pumpQuick();
        scheduleOfflineSync();
        ReminderNotifyJob.immediate(this);
        TodayWidget.refresh(this);
    }
    @Override protected void onPause() {
        workoutFocus.release();
        clearChatRecorder();
        quickResumed=false;
        if(web!=null&&trustedWorkspace(web,web.getUrl()))web.evaluateJavascript("if(window.NPCoreTelegramSuspendRecording)window.NPCoreTelegramSuspendRecording()",null);
        loginHandler.removeCallbacks(loginTick);
        if(offlineEditForm!=null)offlineEditForm.dismiss();
        stopOfflineNetwork();
        if(nativeIntake!=null)nativeIntake.pause();
        if(nativePrivacy!=null)nativePrivacy.pause();
        super.onPause();
    }
    @Override protected void onStop() {
        finishHardwarePermission(false);
        if(nativePrivacy!=null)nativePrivacy.stop();
        TodayWidget.refresh(this);
        if(vaultBiometrics!=null)vaultBiometrics.cancel();
        super.onStop();
    }
    @Override protected void onDestroy() {
        workoutFocus.release();
        clearChatRecorder();
        if(offlineEditForm!=null)offlineEditForm.dismiss();
        stopOfflineNetwork();queueRefresh=null;
        if(nativeIntake!=null)nativeIntake.destroy();
        if(nativePrivacy!=null)nativePrivacy.destroy();
        captureEpoch++;
        captureReady=false;
        vaultVisible=false;
        if(vaultBiometrics!=null)vaultBiometrics.cancel();
        alive = false;
        loginHandler.removeCallbacksAndMessages(null);
        clearBlob();
        finishHardwarePermission(false);
        if (chooser != null) chooser.onReceiveValue(null);
        if (web != null) { web.stopLoading(); web.destroy(); web=null; }
        worker.shutdownNow();
        super.onDestroy();
    }
}

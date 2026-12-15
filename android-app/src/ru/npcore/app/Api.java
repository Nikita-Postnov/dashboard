package ru.npcore.app;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;
import org.json.JSONTokener;

final class Api {
    static final class HttpError extends Exception {
        final int status;
        HttpError(int status) { super("HTTP " + status); this.status = status; }
    }

    static String origin(String input) throws Exception {
        URI uri = new URI(input.trim());
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null ||
            uri.getRawUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null ||
            !(uri.getRawPath().isEmpty() || "/".equals(uri.getRawPath())) ||
            !(uri.getPort() == -1 || uri.getPort() == 443))
            throw new IllegalArgumentException("HTTPS origin required");
        String normalized = new URI("https", null, uri.getHost().toLowerCase(java.util.Locale.ROOT), -1, null, null, null).toASCIIString();
        if (!BuildOrigin.VALUE.isEmpty() && !normalized.equals(BuildOrigin.VALUE))
            throw new IllegalArgumentException("Untrusted NPCore origin");
        return normalized;
    }

    static Object request(String server, String action, String token, JSONObject body) throws Exception {
        return request(server,action,token,body,"hidden");
    }

    static Object request(String server, String action, String token, JSONObject body, String preview) throws Exception {
        if (!"hidden".equals(preview) && (!"telegram/notification-status".equals(action) ||
            !("sender".equals(preview) || "full".equals(preview)))) throw new IllegalArgumentException("Invalid notification mode");
        boolean pairing = "pair".equals(action) || "full/pair".equals(action) || "full/user-pair".equals(action) || "full/user-link/redeem".equals(action);
        boolean webSession = "full/web-session".equals(action) || "full/user-web-session".equals(action);
        boolean offlineCreate = "offline-create".equals(action);
        boolean notificationWatch = "telegram/notification-watch".equals(action);
        boolean reminderDone = "reminder-notice-done".equals(action);
        boolean post = pairing || offlineCreate || notificationWatch || reminderDone || "disconnect".equals(action) || webSession || "telegram/notification-status".equals(action) || "user-telegram/notification-status".equals(action);
        if (!post && !("session".equals(action) || "notes".equals(action) ||
                       "todos".equals(action) || "reminders".equals(action) || "reminder-notices".equals(action) || "widget-summary".equals(action) || "widget-summary-v2".equals(action) || "user-widget-summary".equals(action) || "widget-unread".equals(action) || "user-widget-unread".equals(action) || "offline-snapshot".equals(action)))
            throw new IllegalArgumentException("Unsupported action");
        if (pairing ? token != null || body == null :
            token == null || !token.matches("[A-Za-z0-9_-]{43}") || ((offlineCreate || notificationWatch || reminderDone) ? body == null : body != null))
            throw new IllegalArgumentException("Invalid credentials");
        HttpsURLConnection c = (HttpsURLConnection) new URL(origin(server) + "/api/android/" + action).openConnection();
        try {
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(10000);
            c.setReadTimeout(("telegram/notification-status".equals(action)||"user-telegram/notification-status".equals(action)) ? 100000 : notificationWatch ? 35000 : 15000);
            c.setUseCaches(false);
            c.setRequestMethod(post ? "POST" : "GET");
            c.setRequestProperty("Accept", "application/json");
            c.setRequestProperty("Cache-Control", "no-store");
            if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
            if ("telegram/notification-status".equals(action) && !"hidden".equals(preview))
                c.setRequestProperty("X-NPCore-Notification-Preview",preview);
            if (body != null) {
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                c.setFixedLengthStreamingMode(bytes.length);
                try (java.io.OutputStream out = c.getOutputStream()) { out.write(bytes); }
            }
            int status = c.getResponseCode();
            if (status != 200) throw new HttpError(status);
            try (InputStream in = c.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1) {
                    if (out.size() + n > 8 * 1024 * 1024) throw new java.io.IOException("Response too large");
                    out.write(buf, 0, n);
                }
                Object result = new JSONTokener(new String(out.toByteArray(), StandardCharsets.UTF_8)).nextValue();
                if (webSession) {
                    String cookie = c.getHeaderField("Set-Cookie");
                    if (cookie == null || !cookie.startsWith("__Host-npcore_android=")) throw new java.io.IOException("Missing session cookie");
                    return cookie;
                }
                return result;
            }
        } finally { c.disconnect(); }
    }
}

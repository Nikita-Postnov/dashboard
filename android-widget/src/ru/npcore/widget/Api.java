package ru.npcore.widget;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

final class Api {
    static final class Failure extends Exception {
        final int status;
        Failure(int status) { super("HTTP " + status); this.status = status; }
    }
    static JSONObject call(String origin, String token, String path, String method, JSONObject body) throws Exception {
        Protocol.origin(origin);
        HttpURLConnection connection = (HttpURLConnection)new URL(origin + path).openConnection();
        try {
            connection.setConnectTimeout(12000); connection.setReadTimeout(12000);
            connection.setInstanceFollowRedirects(false); connection.setUseCaches(false);
            connection.setRequestMethod(method); connection.setRequestProperty("Accept", "application/json");
            if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                connection.setDoOutput(true); connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8); connection.setFixedLengthStreamingMode(bytes.length);
                try (java.io.OutputStream stream = connection.getOutputStream()) { stream.write(bytes); }
            }
            int status = connection.getResponseCode();
            if (status != 200) throw new Failure(status);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InputStream in = connection.getInputStream()) {
                byte[] bytes = new byte[4096]; int count;
                while ((count = in.read(bytes)) != -1) {
                    if (out.size() + count > 512 * 1024) throw new IllegalStateException("Ответ слишком большой");
                    out.write(bytes, 0, count);
                }
            }
            JSONObject result = new JSONObject(out.toString("UTF-8"));
            if (!result.optBoolean("ok")) throw new IllegalStateException("Не удалось обновить список");
            return result;
        } finally { connection.disconnect(); }
    }
}

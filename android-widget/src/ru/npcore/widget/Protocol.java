package ru.npcore.widget;

import java.net.URI;

/** Pure Java parsing: refuse paths, credentials, cleartext and mixed origins. */
final class Protocol {
    static String[] pairing(String input) {
        String[] fields = input.trim().split("\\|", -1);
        if (fields.length != 3 || !fields[0].equals("NPCORE1")
                || !fields[2].matches("[A-Za-z0-9_-]{43}")) throw new IllegalArgumentException("Неверный код подключения");
        origin(fields[1]);
        return fields;
    }
    static void origin(String value) {
        try {
            URI uri = new URI(value);
            if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getRawUserInfo() != null
                    || uri.getRawQuery() != null || uri.getRawFragment() != null
                    || !uri.getRawPath().isEmpty() || uri.getPort() == 0 || uri.getPort() > 65535)
                throw new IllegalArgumentException();
        } catch (Exception error) { throw new IllegalArgumentException("Нужен HTTPS-адрес сервера"); }
    }
    static final int MEMBER_NAMES_SHOWN = 3;
    /** Widget line under the title. null = server/cache predates members: keep the line hidden. */
    static String members(String[] names) {
        if (names == null) return null;
        StringBuilder shown = new StringBuilder();
        int count = 0, total = 0;
        for (String name : names) {
            String value = name == null ? "" : name.trim().replaceAll("\\s+", " ");
            if (value.isEmpty()) continue;
            total++;
            if (count == MEMBER_NAMES_SHOWN) continue;
            if (count++ > 0) shown.append(", ");
            shown.append(value);
        }
        if (total == 0) return "\uD83D\uDC64 Только я";
        if (total > count) shown.append(" и ещё ").append(total - count);
        return "\uD83D\uDC65 " + shown;
    }
    static boolean current(String stored, String action) {
        return stored != null && !stored.isEmpty() && stored.equals(action);
    }
}

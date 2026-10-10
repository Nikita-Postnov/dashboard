package ru.npcore.widget;

public final class ProtocolTest {
    public static void main(String[] args) {
        String token = "A".repeat(43);
        if (!Protocol.pairing(" NPCORE1|https://example.org:8443|" + token + " ")[1].equals("https://example.org:8443")) throw new AssertionError();
        String[] bad = {"http://example.org", "https://user:secret@example.org", "https://example.org/",
                "https://example.org/path", "https://example.org?redirect=evil", "https://example.org#token", "https://example.org:0",
                "https://example.org:65536", "https://example.org\\@evil.test", "https://", "file:///private"};
        for (String origin : bad) {
            try { Protocol.pairing("NPCORE1|" + origin + "|" + token); throw new AssertionError(origin); }
            catch (IllegalArgumentException expected) { }
        }
        for (String value : new String[]{"NPCORE1|https://example.org|short", "NPCORE2|https://example.org|" + token,
                "NPCORE1|https://example.org|" + token + "|extra", "NPCORE1|https://example.org|" + "+".repeat(43)}) {
            try { Protocol.pairing(value); throw new AssertionError(value); } catch (IllegalArgumentException expected) { }
        }
        if (Protocol.current("new", "old") || Protocol.current(null, "old") || Protocol.current("", "")
                || !Protocol.current("same", "same")) throw new AssertionError("stale configuration accepted");
        System.out.println("PASS: pairing origin/secret validation and stale configuration guards");
    }
}

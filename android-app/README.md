# NPCore Android — 0.1

Independent Android client; existing Telegram/VK MiniApp and widget remain supported.
Package ru.npcore.app, minimum Android 8 (API 26). Initial client uses a native shell
and a restricted existing web interface; no bot credentials or Telegram launch data in APK.

## Security boundary
- Separate android_sessions.db; no reuse of desktop/widget credentials.
- Pairing issued only by an authenticated owner in MiniApp; 192-bit random code,
  single use, ten-minute lifetime; exchange in POST body over HTTPS.
- Random 256-bit device token, SHA-256 digest only on server; bounded lifetime,
  explicit revocation; Android Keystore protects token at rest.
- Initial native API is an explicit method/path allowlist; deny all other routes,
  including system operations, vault, restart, users, and device enrollment.
- No credentials in URL, logs, WebView JS or localStorage. Native HTTP calls only
  to the configured HTTPS origin; reject redirects with credentials.
- Do not use a generic JavaScript bridge that can make arbitrary authenticated requests.
- Account identity comes from authenticated server context, never client-supplied UID.
- Existing Telegram/VK authentication and widget policies remain unchanged.

## Incremental delivery
1. Isolated credential store and tests (not mounted on production API).
2. API integration with explicit scope, owner pairing/revocation UI and HTTP tests.
3. Android shell, connection and native read-only screens for tasks/notes/reminders.
4. Controlled reuse of existing screens, mutation idempotency, notifications, offline.
5. Signed APK, emulator and real Android smoke tests, staged deployment.

Do not deploy until the authorization boundary and existing authentication regression
tests pass. Keep the existing widget package and signing configuration unchanged.

/* No tokens, page cookies, account data or full HTML are sent to the server. */
(function () {
  'use strict';
  let previous = '', stable = 0, attempts = 0;
  const timer = setInterval(() => {
    attempts++;
    const value = NPCoreOzon.capture(document, location.href);
    const key = JSON.stringify(value);
    stable = key === previous ? stable + 1 : 0;
    previous = key;
    // Mobile Ozon may expose only one price type. Send a stable partial
    // observation; the background worker selects the user's requested type.
    const anyPrice = value && (Number.isFinite(value.regular) || Number.isFinite(value.card));
    if ((anyPrice && stable >= 3 && attempts >= 10) || attempts >= 40) {
      clearInterval(timer);
      chrome.runtime.sendMessage({ type: 'capture', value }).catch(() => {});
    }
  }, 500);
})();

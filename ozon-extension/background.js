importScripts('parser.js');
'use strict';
let chain = Promise.resolve();
const enqueue = fn => {
  const task = chain.then(fn);
  chain = task.catch(() => {});
  return task;
};
const OPTIONS = chrome.runtime.getURL('options.html');
const state = () => chrome.storage.local.get(['server', 'token', 'jobs', 'notice', 'retryAfter']);
async function notice(text) { await chrome.storage.local.set({ notice: text.slice(0, 300) }); }

function serverOrigin(value) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash ||
      u.pathname !== '/' || !u.hostname.includes('.') ||
      /^[\d.]+$/.test(u.hostname) || /(?:^|\.)(?:localhost|local|internal)$/.test(u.hostname)) {
    throw new Error('Нужен HTTPS-адрес моего MiniApp');
  }
  return u.origin;
}
async function api(s, path, body) {
  const response = await fetch(s.server + '/api/watch/browser/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(s.token ? { Authorization: 'Bearer ' + s.token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const error = new Error(response.status === 403 ? 'Подключи браузер заново' : 'Сервер: HTTP ' + response.status);
    error.status = response.status;
    throw error;
  }
  const result = await response.json();
  if (!result.ok) throw new Error('Сервер не подтвердил запрос');
  return result;
}
async function clearJobs(s) {
  await chrome.storage.local.set({ jobs: {} });
  for (const id of Object.keys(s.jobs || {})) await chrome.tabs.remove(Number(id)).catch(() => {});
}
async function finish(id, capture, error, tabWasRemoved = false) {
  const s = await state(), job = (s.jobs || {})[id];
  if (!job) return;
  // Remove the completed job BEFORE closing any tab. Our own successful close
  // also fires onRemoved, which must not generate a second error observation.
  delete s.jobs[id];
  await chrome.storage.local.set({ jobs: s.jobs });

  if (tabWasRemoved) {
    // A background tab may be discarded or closed before the content script
    // reports its first capture. Reopen it AT MOST ONCE, without recording a
    // failure or changing the watched product. A second close is a real error.
    if (!job.closeRetried && s.server && s.token) {
      try {
        const tab = await chrome.tabs.create({ url: job.watch.url, active: false });
        s.jobs[String(tab.id)] = { watch: job.watch, expires: Date.now() + 60000, closeRetried: true };
        await chrome.storage.local.set({ jobs: s.jobs });
        await notice('Вкладка Ozon закрылась до получения цены — повторяю проверку один раз');
        return;
      } catch (_) {
        error = 'Не удалось повторно открыть вкладку Ozon. Проверь разрешения расширения.';
      }
    } else {
      error = 'Вкладка Ozon закрылась повторно. Открой товар вручную в этом браузере.';
    }
  }

  try {
    const w = job.watch;
    const price = capture && capture.product_id === w.product_id ? capture[w.price_kind] : null;
    const body = { id: w.id, product_id: w.product_id, price_kind: w.price_kind,
                   last_check: w.last_check, browser_requested_at: w.browser_requested_at };
    if (Number.isFinite(price) && price > 0) {
      body.price = price; body.title = capture.title;
    } else {
      body.error = error || 'Выбранную цену не удалось прочитать. Открой товар в браузере и проверь доступ.';
    }
    await api(s, 'observe', body);
    await notice(body.error || 'Цена передана: ' + price + ' ₽ · ' + new Date().toLocaleTimeString());
  } catch (e) {
    if (e.status !== 409 && e.status !== 404) {
      await chrome.storage.local.set({ retryAfter: Date.now() + 60000 });
      await notice(e.message);
      if (e.status === 403) await chrome.storage.local.remove('token');
    }
  } finally {
    if (!tabWasRemoved) await chrome.tabs.remove(Number(id)).catch(() => {});
  }
  await poll();
}

async function androidBrowser() {
  try {
    return (await chrome.runtime.getPlatformInfo()).os === 'android';
  } catch (_) {
    // On older compatible browsers this API may not be implemented.
    return /\bAndroid\b/i.test(globalThis.navigator?.userAgent || '');
  }
}

async function poll() {
  const s = await state();
  if (!s.token || !s.server || (s.retryAfter || 0) > Date.now()) return;
  const jobs = s.jobs || {}, ids = Object.keys(jobs);
  if (ids.length) {
    const id = ids[0];
    if (jobs[id].expires < Date.now()) await finish(id, null, 'Браузер не получил цену за отведённое время');
    return;
  }
  try {
    const d = await api(s, 'feed');
    const w = d.items.find(w => w.due && NPCoreOzon.productId(w.url) === w.product_id && ['card', 'regular'].includes(w.price_kind));
    if (!w) return;
    if (await androidBrowser()) {
      // Yandex Browser on Android can close or suspend background tabs. Do not
      // create an unstable automatic job or eventually pause a valid watcher.
      // Open the watched product from this extension's options in a normal tab.
      const hint = 'На телефоне: открой товар Ozon № ' + w.product_id +
                   ' через «Показать товары для проверки».';
      if (s.notice !== hint) await notice(hint);
      return;
    }
    const tab = await chrome.tabs.create({ url: w.url, active: false });
    jobs[tab.id] = { watch: w, expires: Date.now() + 60000 };
    await chrome.storage.local.set({ jobs });
    await notice('Проверяю товар Ozon · ' + w.product_id);
  } catch (e) {
    await chrome.storage.local.set({ retryAfter: Date.now() + 60000 });
    await notice(e.message);
    if (e.status === 403) await chrome.storage.local.remove('token');
  }
}

// Mobile Yandex Browser may close background tabs. A product opened by the user
// in a normal browser tab can still submit its selected price. This path never
// closes that tab, never exposes the pairing token to the site, and only accepts
// already-due watches for the authenticated owner.
async function observeOpenProduct(s, sender, capture) {
  const productId = NPCoreOzon.productId(sender.url);
  if (!s.token || !s.server || !sender.tab || sender.frameId !== 0 ||
      !productId || (capture !== null && (Array.isArray(capture) ||
      typeof capture !== 'object' || capture.product_id !== productId ||
      typeof capture.title !== 'string' || capture.title.length > 120))) {
    return { ok: false };
  }
  const feed = await api(s, 'feed');
  const watches = feed.items.filter(w =>
    w.due && w.product_id === productId && ['regular', 'card'].includes(w.price_kind));
  if (!watches.length) return { ok: true, updated: 0 };
  if (!capture) {
    await notice('Открылся Ozon, но цена не появилась за 20 секунд. ' +
                 'Проверь доступ к товару в Яндекс Браузере.');
    return { ok: true, updated: 0, skipped: watches.length };
  }
  let updated = 0, skipped = 0;
  for (const w of watches) {
    const price = capture[w.price_kind];
    if (!Number.isFinite(price) || price <= 0) {
      skipped++;
      continue;
    }
    const body = { id: w.id, product_id: productId, price_kind: w.price_kind,
                   last_check: w.last_check, browser_requested_at: w.browser_requested_at,
                   price, title: capture.title };
    try {
      await api(s, 'observe', body);
      updated++;
    } catch (e) {
      // Another tab or worker may have already observed this exact version.
      if (e.status !== 409 && e.status !== 404) throw e;
    }
  }
  if (updated) await notice('Цена Ozon передана из открытой вкладки · ' +
                            new Date().toLocaleTimeString());
  else if (skipped) await notice('Не нашёл выбранную цену Ozon на открытой карточке. ' +
                                'Проверь доступ и вид цены.');
  return { ok: true, updated, skipped };
}

async function ensureAlarm() {
  if (!await chrome.alarms.get('npcore-ozon')) await chrome.alarms.create('npcore-ozon', { periodInMinutes: 1 });
}
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'npcore-ozon') enqueue(poll); });
chrome.runtime.onStartup.addListener(() => enqueue(async () => { await ensureAlarm(); await poll(); }));
chrome.runtime.onInstalled.addListener(() => enqueue(async () => { await ensureAlarm(); await poll(); }));
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
chrome.tabs.onRemoved.addListener(id => enqueue(() => finish(String(id), null, 'Вкладка проверки была закрыта', true)));
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const task = enqueue(async () => {
    if (message.type === 'capture') {
      const s = await state(), id = sender.tab && String(sender.tab.id), job = id && (s.jobs || {})[id];
      if (sender.frameId !== 0 || !sender.tab || !NPCoreOzon.productId(sender.url)) return { ok: false };
      const v = message.value;
      if (job) {
        if (NPCoreOzon.productId(sender.url) !== job.watch.product_id) return { ok: false };
        if (v && (typeof v !== 'object' || Array.isArray(v) ||
                  v.product_id !== job.watch.product_id ||
                  typeof v.title !== 'string' || v.title.length > 120)) return { ok: false };
        await finish(id, v, null);
        return { ok: true };
      }
      // A real user-opened Ozon tab is not a disposable background job.
      // In particular, NEVER close it after the capture.
      return await observeOpenProduct(s, sender, v);
    }
    if (sender.url !== OPTIONS) return { ok: false, error: 'Нет доступа' };
    if (message.type === 'status') {
      const s = await state();
      return { ok: true, connected: !!s.token, server: s.server || '', notice: s.notice || '' };
    }
    if (message.type === 'connect') {
      const server = serverOrigin(message.server);
      if (typeof message.code !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(message.code)) throw new Error('Код подключения недействителен');
      const result = await api({ server }, 'pair', { code: message.code });
      const s = await state();
      await clearJobs(s);
      await chrome.storage.local.set({ server, token: result.token, retryAfter: 0 });
      await notice('Браузер подключён');
      await ensureAlarm(); await poll();
      return { ok: true };
    }
    if (message.type === 'products') {
      const s = await state();
      if (!s.token || !s.server) return { ok: false, error: 'Сначала подключи браузер' };
      const feed = await api(s, 'feed');
      return { ok: true, items: feed.items.filter(w =>
        NPCoreOzon.productId(w.url) === w.product_id).map(w => ({
          url: w.url, product_id: w.product_id, price_kind: w.price_kind, due: !!w.due
        })) };
    }
    if (message.type === 'sync') { await poll(); return { ok: true }; }
    if (message.type === 'disconnect') {
      const s = await state(); await clearJobs(s);
      await chrome.storage.local.remove(['token', 'server']);
      await notice('Подключение удалено с этого устройства');
      return { ok: true };
    }
    return { ok: false, error: 'Неизвестное действие' };
  });
  task.then(reply, e => reply({ ok: false, error: e.message }));
  return true;
});
enqueue(async () => {
  // Content scripts cannot read or overwrite the pairing token or job registry.
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  await ensureAlarm();
});

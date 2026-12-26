/* Optional MiniApp section; loaded only on demand. */
(function () {
// ─────── PAGEWATCH v1: слежение за страницей/ценой ───────
var _wtOpen = null;
var _wtIntervals = [];
var _wtBrowserConfig = '';

async function loadWatch() {
  var box = document.getElementById('watch-list');
  if (!box) return;
  _keepScroll('watch-list');
  if (!window.NPWorkspace?.isRefreshing() && !box.querySelector('.wt-card,.wt-form,.empty')) box.innerHTML = '<div class="loading">Загрузка...</div>';
  try {
    var d = await _cachedJson('/api/watch');
    if (window.NPWorkspace?.deferRender('watch')) return;
    if (!d || !d.ok) throw new Error('bad');
    _wtRender(box, d);
  } catch (e) {
    window.NPWorkspace?.refreshFailed(); if (!window.NPWorkspace?.isRefreshing() && !box.querySelector('.wt-card,.wt-form,.empty')) box.innerHTML = '<div class="empty">Ошибка загрузки</div>';
  }
}
function _wtRender(box, d) {
  _wtIntervals = d.intervals || _wtIntervals;
  var keep = {};
  ['wt-url', 'wt-cond', 'wt-kind', 'wt-int'].forEach(function (id) { var el = document.getElementById(id); if (el) keep[id] = el.value; });
  var browserOpen = document.getElementById('wt-browser')?.open || false;
  var items = d.items || [];
  var cnt = document.getElementById('watch-count');
  if (cnt) {
    var bad = items.filter(function (w) { return w.last_error; }).length;
    cnt.textContent = bad ? '⚠' + bad : '';
  }
  var opts = _wtIntervals.map(function (i) {
    return '<option value="' + i.value + '"' + (i.value === d.default_interval ? ' selected' : '') + '>' +
      'проверять: ' + escHtml(i.label) + '</option>';
  }).join('');
  var html =
    (d.browser_supported ? '<details class="card" id="wt-browser"' + (browserOpen ? ' open' : '') + '><summary>Ozon через мой браузер</summary>' +
      '<p>1. <a href="/api/watch/browser/extension.zip" download onclick="return wtBrowserDownload(event,this)">Скачать расширение</a> и распаковать в постоянную папку.</p>' +
      '<p>2. В Chrome: chrome://extensions → Режим разработчика → Загрузить распакованное. В Edge: edge://extensions.</p>' +
      '<p>3. Получить код, скопировать подключение и вставить его в настройки расширения.</p>' +
      '<div class="row"><button onclick="wtBrowserCode()">Получить код</button><button onclick="wtBrowserRevoke()">Отключить браузер</button></div>' +
      '<div id="wt-browser-config"' + (_wtBrowserConfig ? '' : ' hidden') + '><input id="wt-browser-secret" type="password" readonly autocomplete="off" value="' + escHtml(_wtBrowserConfig) + '">' +
      '<button onclick="wtBrowserCopy()">Копировать подключение</button><p>Код действует 10 минут.</p></div>' +
      '<p>' + (d.browser_status?.connected ? 'Браузер подключён' : 'Браузер ещё не подключён') + '</p>' +
      '<p>Проверки идут, пока включены компьютер и браузер. Товар добавляю ниже; выбираю нужную цену.</p></details>' : '') +
    '<div class="wt-form" data-np-key="watch-form" data-np-local>' +
      (_qrAny() ? '<div class="row" style="margin-top:0"><input id="wt-url" inputmode="url" placeholder="Ссылка на товар или страницу" onkeydown="if(event.key===\'Enter\')wtAdd()"><button class="qr-btn" title="Сканировать QR-код" onclick="qrScan(function(t){var u=document.getElementById(\'wt-url\');u.value=t;u.focus();})">📷 QR</button></div>' : '') +
      (_qrAny() ? '' : '<input id="wt-url" inputmode="url" placeholder="Ссылка на товар или страницу" ' +
        'onkeydown="if(event.key===\'Enter\')wtAdd()">') +
      '<div class="row"><input id="wt-cond" placeholder="ниже 5000" ' +
        'onkeydown="if(event.key===\'Enter\')wtAdd()">' +
      '<select id="wt-int">' + opts + '</select></div>' +
      (d.browser_supported ? '<div class="row" id="wt-kind-row" hidden><select id="wt-kind"><option value="regular">Ozon: с другими банками</option><option value="card">Ozon: с банками-партнёрами</option></select></div>' : '') +
      '<div class="row" style="justify-content:flex-end"><button id="wt-add" onclick="wtAdd()">👁 Следить</button></div>' +
    '</div>';
  if (!items.length) {
    _npPatchList(box, html + '<div class="empty">Сторожей нет</div>');
  } else {
    _npPatchList(box, html + items.map(_wtCard).join(''));
  }
  Object.keys(keep).forEach(function (id) { var el = document.getElementById(id); if (el) el.value = keep[id]; });
  var urlInput = document.getElementById('wt-url');
  urlInput.oninput = wtUrlChanged;
  wtUrlChanged();
}

function wtUrlChanged() {
  var row = document.getElementById('wt-kind-row');
  if (row) {
    row.hidden = !/^(?:https?:\/\/)?(?:www\.)?ozon\.ru\/product\//i.test(document.getElementById('wt-url').value.trim());
    row.style.display = row.hidden ? 'none' : '';
  }
}
window.wtBrowserDownload = function (event, link) {
  var tg = window.Telegram?.WebApp;
  if (tg && typeof tg.openLink === 'function') {
    try {
      tg.openLink(new URL(link.getAttribute('href'),location.origin).href, {try_browser:'chrome',try_instant_view:false});
      event.preventDefault();
      return false;
    } catch (_) {}
  }
  return true;
};
window.wtBrowserCode = async function () {
  var d = await _wtReq('/api/watch/browser/code', 'POST', {});
  if (!d) return;
  _wtBrowserConfig = JSON.stringify({server:location.origin,code:d.code});
  document.getElementById('wt-browser-secret').value = _wtBrowserConfig;
  document.getElementById('wt-browser-config').hidden = false;
};
window.wtBrowserCopy = async function () {
  if (!_wtBrowserConfig) return;
  try { await navigator.clipboard.writeText(_wtBrowserConfig); toast('Подключение скопировано'); }
  catch (_) {
    var el = document.getElementById('wt-browser-secret');
    el.type = 'text'; el.focus(); el.select();
    toast('Выделено — скопируй подключение');
  }
};
window.wtBrowserRevoke = async function () {
  if (!await _wtReq('/api/watch/browser/revoke', 'POST', {})) return;
  _wtBrowserConfig = '';
  document.getElementById('wt-browser-secret').value = '';
  document.getElementById('wt-browser-config').hidden = true;
  toast('Доступ браузера отозван');
};

function _wtSpark(h) {
  if (!h || h.length < 2) return '';
  var lo = Math.min.apply(null, h), hi = Math.max.apply(null, h), n = h.length;
  var pts = h.map(function (v, i) {
    var x = (i / (n - 1)) * 100;
    var y = hi === lo ? 17 : 31 - ((v - lo) / (hi - lo)) * 28;
    return (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
  }).join(' ');
  return '<svg class="wt-spark" viewBox="0 0 100 34" preserveAspectRatio="none" aria-label="история цены"><path d="' + pts + '"/></svg>';
}

function _wtCard(w) {
  var mode = { price: 'цена', selector: 'элемент', page: 'страница' }[w.mode] || w.mode;
  var val = w.mode === 'price'
    ? escHtml(w.last_value) + (w.currency ? ' <small>' + escHtml(w.currency) + '</small>' : '')
    : '<small>' + escHtml(mode) + '</small>';
  var opts = _wtIntervals.map(function (i) {
    return '<option value="' + i.value + '"' + (i.value === w.interval_min ? ' selected' : '') + '>' + escHtml(i.label) + '</option>';
  }).join('');
  return '<div class="wt-card' + (w.status === 'paused' ? ' paused' : '') + (_wtOpen === w.id ? ' open' : '') + '" id="wt-' + w.id + '">' +
    '<div class="wt-top" onclick="wtToggle(' + w.id + ')">' +
      '<div class="wt-title">' + escHtml(w.title || w.host) + '<div class="wt-host">' + escHtml(w.host) + '</div></div>' +
      '<div class="wt-val">' + val + '</div>' +
    '</div>' +
    (w.mode === 'price' ? _wtSpark(w.history) : '') +
    '<div class="wt-meta">' +
      (w.op ? '<span>🎯 ' + (w.op === '<' ? 'ниже ' : 'выше ') + escHtml(w.threshold_label) + '</span>' : '') +
      (w.provider === 'browser' ? '<span>Ozon · ' + (w.price_kind === 'card' ? 'с банками-партнёрами' : 'с другими банками') + ' · мой браузер</span>' : '') +
      '<span>🔁 ' + escHtml(w.interval_label) + '</span>' +
      '<span>проверено ' + escHtml(w.checked) + '</span>' +
      (w.changed ? '<span>менялось ' + escHtml(w.changed) + '</span>' : '') +
      (w.status === 'paused' ? '<span>⏸ пауза</span>' : '') +
    '</div>' +
    (w.last_error ? '<div class="wt-err">⚠️ ' + escHtml(w.last_error) + '</div>' : '') +
    '<div class="wt-acts">' +
      '<button onclick="wtCheck(' + w.id + ')">🔁 Проверить</button>' +
      (w.status === 'paused'
        ? '<button onclick="wtSet(' + w.id + ',{status:\'active\'})">▶ Возобновить</button>'
        : '<button onclick="wtSet(' + w.id + ',{status:\'paused\'})">⏸ Пауза</button>') +
      '<select onchange="wtSet(' + w.id + ',{interval:+this.value})">' + opts + '</select>' +
      (w.mode === 'price'
        ? '<div class="wt-cond-row"><input id="wt-c-' + w.id + '" placeholder="ниже 5000 — пусто: любое изменение" value="' +
            (w.op ? (w.op === '<' ? 'ниже ' : 'выше ') + escHtml(w.threshold_label) : '') +
            '" onkeydown="if(event.key===\'Enter\')wtCondSave(' + w.id + ')">' +
          '<button onclick="wtCondSave(' + w.id + ')">🎯 Сохранить</button></div>' : '') +
      '<button onclick="wtOpenUrl(' + w.id + ')">🔗</button>' +
      '<button onclick="wtDel(' + w.id + ')">🗑</button>' +
    '</div>' +
  '</div>';
}

window.wtToggle = function (id) {
  _wtOpen = _wtOpen === id ? null : id;
  document.querySelectorAll('#watch-list .wt-card').forEach(function (el) {
    el.classList.toggle('open', el.id === 'wt-' + _wtOpen);
  });
};

async function _wtReq(url, method, body) {
  try {
    var r = await fetch(url, { method: method, headers: { 'Content-Type': 'application/json' },
                               body: body ? JSON.stringify(body) : undefined });
    if (r.status === 403) { toast('Нет доступа'); return null; }
    var d = await r.json();
    if (!d.ok) { toast(d.error || 'Ошибка'); return null; }
    return d;
  } catch (e) { toast('Нет связи'); return null; }
}

window.wtAdd = async function () {
  var url = (document.getElementById('wt-url').value || '').trim();
  if (!url) { document.getElementById('wt-url').focus(); return; }
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  //НП: Короткие ссылки Ozon нельзя передавать обычному HTTP-мониторингу.
  //НП: Для отслеживания цены нужна полная ссылка на карточку товара.
  if (/^https:\/\/(?:www\.)?ozon\.ru\/t\/(?:[^/?#]+)(?:[/?#]|$)/i.test(url)) {
    toast('Для Ozon нужна полная ссылка на товар из адресной строки браузера');
    return;
  }
  var btn = document.getElementById('wt-add');
  btn.disabled = true; btn.textContent = '⏳ Открываю…';
  var d = await _wtReq('/api/watch', 'POST', {
    url: url, cond: document.getElementById('wt-cond').value.trim(),
    interval: +document.getElementById('wt-int').value,
    price_kind: /^https:\/\/(?:www\.)?ozon\.ru\/product\//i.test(url) ? document.getElementById('wt-kind')?.value : undefined
  });
  btn.disabled = false; btn.textContent = '👁 Следить';
  if (!d) return;
  document.getElementById('wt-url').value = '';
  document.getElementById('wt-cond').value = '';
  if (d.queued) { toast('Сохранено на устройстве · ждёт отправки'); return; }
  toast(d.note || ('Слежу: ' + (d.item.mode === 'price' ? d.item.last_value : 'страница')));
  _wtOpen = d.id;
  loadWatch();
};

window.wtCheck = async function (id) {
  toast('Проверяю…');
  var d = await _wtReq('/api/watch/' + id + '/check', 'POST');
  if (d) toast(d.queued ? d.note : (d.changed ? 'Изменилось: ' + d.value : 'Без изменений'));
  loadWatch();
};

window.wtSet = async function (id, body) {
  if (await _wtReq('/api/watch/' + id, 'PATCH', body)) loadWatch();
};

// без prompt(): в Telegram WebView он ломает фокус — условие правится полем в карточке
window.wtCondSave = async function (id) {
  var el = document.getElementById('wt-c-' + id);
  if (!el) return;
  var v = el.value.replace(/\u00a0/g, ' ').trim();
  if (await _wtReq('/api/watch/' + id, 'PATCH', { cond: v })) {
    toast(v ? 'Условие: ' + v : 'Условие снято');
    loadWatch();
  }
};

window.wtOpenUrl = async function (id) {
  try {
    var d = await _cachedJson('/api/watch');
    var w = (d.items || []).find(function (x) { return x.id === id; });
    if (!w) return;
    var tgw = window.Telegram && Telegram.WebApp;
    if (tgw && tgw.openLink) tgw.openLink(w.url); else window.open(w.url, '_blank');
  } catch (e) {}
};

window.wtDel = async function (id) {
  if (!confirm('Удалить сторожа?')) return;
  if (await _wtReq('/api/watch/' + id, 'DELETE')) { _wtOpen = null; toast('Удалено'); loadWatch(); }
};

window.NPLazyModules.register('watch', {watch:loadWatch});
})();


// ── TOTP2FA v1: коды 2FA (RFC 6238) — считаются на устройстве, ключ хранится зашифрованным в сейфе ──
(function (G) {
  var B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  function b32dec(s) {
    s = String(s || '').toUpperCase().replace(/[\s=\-]/g, '');
    if (!s || /[^A-Z2-7]/.test(s)) return null;
    var bits = 0, val = 0, out = [];
    for (var i = 0; i < s.length; i++) {
      val = (val << 5) | B32.indexOf(s[i]); bits += 5;
      if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
    }
    return out.length >= 5 ? new Uint8Array(out) : null;
  }
  function b32enc(bytes) {
    var bits = 0, val = 0, out = '';
    for (var i = 0; i < bytes.length; i++) {
      val = (val << 8) | bytes[i]; bits += 8;
      while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
    }
    if (bits > 0) out += B32[(val << (5 - bits)) & 31];
    return out;
  }
  var ALG = { 'SHA1': 'SHA-1', 'SHA-1': 'SHA-1', 'SHA256': 'SHA-256', 'SHA-256': 'SHA-256', 'SHA512': 'SHA-512', 'SHA-512': 'SHA-512' };
  // строка из поля → {secret, issuer, account, digits, period, algo} | null
  function parse(raw) {
    var s = String(raw || '').trim();
    if (!s) return null;
    if (/^otpauth:\/\//i.test(s)) {
      var m = s.match(/^otpauth:\/\/([a-z]+)\/([^?]*)\??(.*)$/i);
      if (!m || m[1].toLowerCase() !== 'totp') return null;
      var q = {};
      m[3].split('&').forEach(function (kv) {
        var i = kv.indexOf('='); if (i < 0) return;
        try { q[kv.slice(0, i).toLowerCase()] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' ')); } catch (e) {}
      });
      var label = ''; try { label = decodeURIComponent(m[2]); } catch (e) { label = m[2]; }
      var li = label.indexOf(':');
      var r = { secret: (q.secret || '').toUpperCase().replace(/[\s=]/g, ''),
                issuer: q.issuer || (li > 0 ? label.slice(0, li).trim() : ''),
                account: li >= 0 ? label.slice(li + 1).trim() : label.trim(),
                digits: parseInt(q.digits || '6', 10), period: parseInt(q.period || '30', 10),
                algo: ALG[(q.algorithm || 'SHA1').toUpperCase()] || null };
      if (!b32dec(r.secret) || !r.algo || [6, 7, 8].indexOf(r.digits) < 0 || !(r.period >= 10 && r.period <= 120)) return null;
      return r;
    }
    var sec = s.toUpperCase().replace(/[\s=\-]/g, '');
    if (!b32dec(sec)) return null;
    return { secret: sec, issuer: '', account: '', digits: 6, period: 30, algo: 'SHA-1' };
  }
  // в сейф пишем ключ, а если есть особые параметры — полную ссылку otpauth
  function store(p) {
    if (p.digits === 6 && p.period === 30 && p.algo === 'SHA-1' && !p.issuer && !p.account) return p.secret;
    var lab = encodeURIComponent((p.issuer ? p.issuer + ':' : '') + (p.account || ''));
    var q = [['secret', p.secret]];   // параметры парами: строка 'secret=…' пугает скан секретов
    if (p.issuer) q.push(['issuer', encodeURIComponent(p.issuer)]);
    if (p.digits !== 6) q.push(['digits', p.digits]);
    if (p.period !== 30) q.push(['period', p.period]);
    if (p.algo !== 'SHA-1') q.push(['algorithm', p.algo.replace('-', '')]);
    return 'otpauth://totp/' + lab + '?' + q.map(function (x) { return x[0] + '=' + x[1]; }).join('&');
  }
  async function code(p, nowMs) {
    var key = b32dec(p.secret);
    var ctr = Math.floor((nowMs == null ? Date.now() : nowMs) / 1000 / p.period);
    var msg = new Uint8Array(8);
    for (var i = 7, c = ctr; i >= 0; i--) { msg[i] = c & 255; c = Math.floor(c / 256); }
    var k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: p.algo }, false, ['sign']);
    var h = new Uint8Array(await crypto.subtle.sign('HMAC', k, msg));
    var o = h[h.length - 1] & 15;
    var bin = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
    return String(bin % Math.pow(10, p.digits)).padStart(p.digits, '0');
  }
  function left(p, nowMs) { var t = (nowMs == null ? Date.now() : nowMs) / 1000; return p.period - Math.floor(t % p.period); }
  // Google Authenticator «Перенос аккаунтов»: otpauth-migration://offline?data=<base64 protobuf>
  function migration(raw) {
    var m = String(raw || '').match(/^otpauth-migration:\/\/offline\?(?:.*&)?data=([^&]+)/i);
    if (!m) return null;
    var b64; try { b64 = decodeURIComponent(m[1]); } catch (e) { return null; }
    var bin; try { bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/')); } catch (e) { return null; }
    var buf = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    function rd(b, pos, end) {             // → [{f, wt, v}]
      var out = [];
      function varint() { var x = 0, sh = 0, by; do { by = b[pos++]; x += (by & 127) * Math.pow(2, sh); sh += 7; } while (by & 128 && pos < end); return x; }
      while (pos < end) {
        var tag = varint(), f = Math.floor(tag / 8), wt = tag & 7, v;
        if (wt === 0) v = varint();
        else if (wt === 2) { var n = varint(); v = b.subarray(pos, pos + n); pos += n; }
        else if (wt === 5) { pos += 4; continue; } else if (wt === 1) { pos += 8; continue; } else break;
        out.push({ f: f, wt: wt, v: v });
      }
      return out;
    }
    var dec = new TextDecoder();
    var acc = [];
    acc.batch = { size: 1, index: 0, id: 0 };             // экспорт бывает на нескольких QR
    rd(buf, 0, buf.length).forEach(function (fld) {
      if (fld.wt === 0 && fld.f === 3) acc.batch.size = fld.v || 1;
      if (fld.wt === 0 && fld.f === 4) acc.batch.index = fld.v || 0;
      if (fld.wt === 0 && fld.f === 5) acc.batch.id = fld.v || 0;
      if (fld.f !== 1 || fld.wt !== 2) return;            // OtpParameters
      var p = { secret: '', account: '', issuer: '', algo: 'SHA-1', digits: 6, period: 30, type: 2 };
      rd(fld.v, 0, fld.v.length).forEach(function (x) {
        if (x.f === 1) p.secret = b32enc(x.v);
        else if (x.f === 2) p.account = dec.decode(x.v);
        else if (x.f === 3) p.issuer = dec.decode(x.v);
        else if (x.f === 4) p.algo = ({ 1: 'SHA-1', 2: 'SHA-256', 3: 'SHA-512' })[x.v] || 'SHA-1';
        else if (x.f === 5) p.digits = x.v === 2 ? 8 : 6;
        else if (x.f === 6) p.type = x.v;                   // 1 — HOTP (по счётчику), 2 — TOTP
      });
      // GA хранит имя как «Сервис:логин» — разделяем, иначе логин не совпадёт с записью
      var li = p.account.indexOf(':');
      if (li > 0) {
        var pre = p.account.slice(0, li).trim();
        if (!p.issuer || pre.toLowerCase() === p.issuer.toLowerCase()) { p.issuer = p.issuer || pre; p.account = p.account.slice(li + 1).trim(); }
      }
      acc.push(p);
    });
    return acc;
  }
  G._totp = { b32dec: b32dec, b32enc: b32enc, parse: parse, store: store, code: code, left: left, migration: migration };
})(typeof window !== 'undefined' ? window : globalThis);

// ── живые коды: один таймер на все видимые ──
var _totpLive = {}, _totpSeq = 0, _totpTimer = null;
function _totpWidget(p, who, itemId) {
  var id = 'tl' + (++_totpSeq);
  _totpLive[id] = { p: p, ctr: -1 };
  return '<div class="totp-live" id="' + id + '" onclick="_totpCopy(this.id)" title="Нажать — скопировать">'
    + '<div style="flex:1;min-width:0;">' + (who ? '<div class="totp-who">' + escHtml(who) + '</div>' : '')
    + '<div class="totp-code">······</div></div><div class="totp-ring"></div>'
    + (itemId != null ? '<button class="totp-more" data-id="' + itemId + '" onclick="event.stopPropagation();_totpMenu(' + (+itemId) + ')" title="Управление">⋯</button>' : '')
    + '</div>';
}
window._totpCopy = function (id) {
  var el = document.getElementById(id); if (!el) return;
  var c = (el.querySelector('.totp-code').textContent || '').replace(/\s/g, '');
  if (/^\d+$/.test(c)) copyNoteText(c);
};
function _fmtCode(c) { return c.length === 6 ? c.slice(0, 3) + ' ' + c.slice(3) : c.length === 8 ? c.slice(0, 4) + ' ' + c.slice(4) : c; }
window._totpTick = async function () {
  var ids = Object.keys(_totpLive), now = Date.now(), alive = 0;
  for (var i = 0; i < ids.length; i++) {
    var el = document.getElementById(ids[i]);
    if (!el) { delete _totpLive[ids[i]]; continue; }
    alive++;
    var L = _totpLive[ids[i]], p = L.p, left = _totp.left(p, now), ctr = Math.floor(now / 1000 / p.period);
    if (ctr !== L.ctr) {
      L.ctr = ctr;
      try { el.querySelector('.totp-code').textContent = _fmtCode(await _totp.code(p, now)); }
      catch (e) { el.querySelector('.totp-code').textContent = 'ошибка'; }
    }
    var ring = el.querySelector('.totp-ring'), pc = Math.round(left / p.period * 100);
    ring.textContent = left;
    ring.className = 'totp-ring' + (left <= 5 ? ' low' : '');
    ring.style.background = 'conic-gradient(' + (left <= 5 ? '#e74c3c' : 'var(--link)') + ' ' + pc + '%, var(--border) 0)';
  }
  clearTimeout(_totpTimer);
  if (alive) _totpTimer = setTimeout(_totpTick, 1000 - (Date.now() % 1000) + 20);
};
// ── форма: предпросмотр и QR ──
window.vfTotpPreview = function () {      // подписи нет — только ошибка, если ключ кривой
  var el = document.getElementById('vf-totp'), pv = document.getElementById('vf-totp-prev');
  if (!el || !pv) return;
  var v = el.value.trim();
  pv.textContent = v && !_totp.parse(v) ? 'Не похоже на ключ 2FA' : '';
};
window.vfTotpQr = function () {
  qrScan(function (t) {
    if (/^otpauth-migration:/i.test(t)) { vaultImportMigration(t); return; }
    var p = _totp.parse(t);
    if (!p) { toast(/^otpauth:\/\/hotp/i.test(t) ? 'Это код по счётчику (HOTP) — поддерживаются только коды по времени' : 'В QR-коде нет ключа 2FA'); return; }
    var tf = document.getElementById('vf-totp'); tf.value = _totp.store(p);
    var ti = document.getElementById('vf-title'), lg = document.getElementById('vf-login');
    if (ti && !ti.value.trim() && (p.issuer || p.account)) ti.value = p.issuer || p.account;
    if (lg && !lg.value.trim() && p.account) lg.value = p.account;
    vfTotpPreview();
    try { Telegram.WebApp.HapticFeedback.notificationOccurred('success'); } catch (e) {}
  });
};
// ── все записи с 2FA ──
async function _vaultTotpAll() {
  var out = [];
  await Promise.all(_vaultItems.map(async function (it) {
    try {
      var t = await _vaultDecrypt(_vaultKey, _b64ToBytes(it.nonce), _b64ToBytes(it.blob));
      var a = String(t).split('|').map(function (x) { return x.trim(); });
      for (var i = 2; i < a.length; i++) {
        var f = _vfSplit(a[i]);
        if (f.k === '2FA') { var p = _totp.parse(f.v); if (p) out.push({ it: it, p: p, login: a[0] || '' }); break; }
      }
    } catch (e) {}
  }));
  out.sort(function (x, y) { return (y.it.fav ? 1 : 0) - (x.it.fav ? 1 : 0) || String(x.it.title).localeCompare(String(y.it.title), 'ru'); });
  return out;
}
window.vaultCodes = async function () {
  if (!_vaultKey) { toast('Сначала разблокируй'); return; }
  var el = document.getElementById('vault-list');
  el.innerHTML = '<div class="loading">Расшифровываю…</div>';
  var list = await _vaultTotpAll();
  var h = '<div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;">'
    + '<button class="icon-btn" style="padding:9px 14px;border-radius:9px;background:var(--secondary);width:auto;" onclick="renderVault()">← Назад</button>'
    + '<div style="font-size:15px;font-weight:600;flex:1;">🔢 Коды 2FA</div></div>'
    + '<div class="totp-add-row"><button class="icon-btn ga-btn totp-add" onclick="vaultTotpAdd()">📷 Добавить по QR</button>'
    + '<button class="icon-btn ga-btn" onclick="vaultGaImport()">⤓ Из Google Authenticator</button></div>';
  if (!list.length) {
    h += '<div class="empty">Пока ни у одной записи нет ключа 2FA.<br>Включаешь 2FA на сайте — нажать «📷 Добавить по QR»: '
      + 'код сразу появится здесь, а ключ сам допишется в подходящую запись.<br><br>'
      + 'Перенос сразу всех из Google Authenticator — вторая кнопка.</div>';
  } else {
    h += list.map(function (x) {
      return _totpWidget(x.p, (x.it.fav ? '⭐ ' : '') + _vaultShortTitle(x.it.title) + (x.login ? ' · ' + x.login : ''), x.it.id);
    }).join('');
  }
  el.innerHTML = h;
  _totpTick();
};
// ── TOTPMANAGE v1: ⋯ у кода — открыть запись / убрать 2FA ──
window._totpMenu = function (id) {
  var it = _vaultItems.find(function (x) { return x.id === id; });
  if (!it) return;
  var old = document.getElementById('qr-sheet'); if (old) old.remove();
  var ov = document.createElement('div');
  ov.id = 'qr-sheet'; ov.className = 'qr-sheet-ov';
  ov.innerHTML = '<div class="qr-sheet"><div class="t">' + escHtml(_vaultShortTitle(it.title)) + '</div>'
    + '<button data-a="open">✏️ Открыть запись</button>'
    + '<button class="danger" data-a="rm">🗑 Убрать 2FA</button>'
    + '<button class="cancel" data-a="x">Отмена</button></div>';
  ov.addEventListener('click', function (e) {
    var a = e.target && e.target.getAttribute && e.target.getAttribute('data-a');
    if (e.target !== ov && !a) return;
    ov.remove();
    if (a === 'open') vaultForm(id);
    if (a === 'rm') _totpRemove(id);
  });
  document.body.appendChild(ov);
};
async function _totpRemove(id) {
  var it = _vaultItems.find(function (x) { return x.id === id; });
  if (!it) return;
  var name = _vaultShortTitle(it.title), parts;
  try {
    parts = String(await _vaultDecrypt(_vaultKey, _b64ToBytes(it.nonce), _b64ToBytes(it.blob))).split('|').map(function (x) { return x.trim(); });
  } catch (e) { toast('Не удалось расшифровать'); return; }
  while (parts.length < 2) parts.push('');
  var rest = parts.filter(function (x, i) { return i < 2 || _vfSplit(x).k !== '2FA'; });
  try {
    if (!rest[1] && rest.length <= 2) {
      // кроме ключа в записи ничего нет (так бывает после переноса из GA) — пустую запись не оставляем
      if (!confirm('В записи «' + name + '» нет ничего, кроме 2FA. Удалить запись целиком?')) return;
      var r = await fetch('/api/vault/item/' + id, { method: 'DELETE' });
      var d = await r.json();
      toast(d.ok ? 'Запись удалена' : 'Не найдено');
    } else {
      if (!confirm('Убрать 2FA из «' + name + '»? Пароль и остальные поля останутся.')) return;
      var enc = await _vaultEncrypt(_vaultKey, rest.join(' | '));
      var r2 = await fetch('/api/vault/item/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: it.title, nonce: enc.nonce, blob: enc.blob }) });
      var d2 = await r2.json();
      toast(d2.ok ? '2FA убран' : 'Ошибка сохранения');
    }
  } catch (e) { toast('Ошибка'); return; }
  _vaultDropSearchCache();
  await vaultReload();
  vaultCodes();
}
// ── TOTPSYNC v1: из Google Authenticator — ключи дописываются в подходящие записи ──
var _ga = null;          // { acc: {secret: acc}, batches: {id: {size, seen:{}}}, bad: 0 }
var _TR = {а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'c',ч:'ch',ш:'sh',щ:'sh',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya'};
function _gaNorm(x) {
  x = String(x || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  x = x.replace(/\.(ru|com|net|org|io|рф|me|dev|app)$/, '');
  return x.split('').map(function (c) { return _TR[c] !== undefined ? _TR[c] : c; }).join('').replace(/[^a-z0-9]+/g, '')
    .replace(/x/g, 'ks');              // Яндекс = yandeks = yandex
}
function _gaScore(a, rec) {
  var t = 0, l = 0, nt = _gaNorm(rec.title), ni = _gaNorm(a.issuer), na = String(a.account || '').trim().toLowerCase();
  var lg = String(rec.login || '').trim().toLowerCase();
  if (ni && nt) {
    if (ni === nt) t = 3;
    else if ((ni.length >= 3 && nt.indexOf(ni) >= 0) || (nt.length >= 3 && ni.indexOf(nt) >= 0)) t = 2;
  }
  if (na && lg && na === lg) l = 3;
  else if (na && lg && na.length >= 4 && (na.split('@')[0] === lg.split('@')[0])) l = 1;
  // сервис известен, а название не совпало — одна почта не повод: она бывает общей у многих записей
  if (ni && !t) l = Math.min(l, 1);
  return t + l;
}
function _gaAddText(t) {
  var m = _totp.migration(t);
  if (m) {
    var b = m.batch || { size: 1, index: 0, id: 0 };
    var bk = String(b.id || 'x');
    _ga.batches[bk] = _ga.batches[bk] || { size: b.size, seen: {} };
    _ga.batches[bk].seen[b.index] = 1;
    m.forEach(function (a) { if (_totp.b32dec(a.secret)) _ga.acc[a.secret] = a; });
    return m.length;
  }
  var p = _totp.parse(t);
  if (p) { p.type = 2; _ga.acc[p.secret] = p; return 1; }
  _ga.bad++;
  return 0;
}
window.vaultGaImport = function () {
  if (!_vaultKey) { toast('Сначала разблокируй'); return; }
  _ga = { acc: {}, batches: {}, bad: 0 };
  window._gaSingle = false;
  _gaPick();
};
// ── TOTPADD v1: «📷 Добавить по QR» — как в Google Authenticator: QR со страницы включения 2FA → код сразу тут ──
window.vaultTotpAdd = function () {
  if (!_vaultKey) { toast('Сначала разблокируй'); return; }
  var old = document.getElementById('qr-sheet'); if (old) old.remove();
  var ov = document.createElement('div');
  ov.id = 'qr-sheet'; ov.className = 'qr-sheet-ov';
  ov.innerHTML = '<div class="qr-sheet"><div class="t">QR со страницы включения 2FA</div>'
    + (_qrOk() ? '<button data-a="cam">📷 Сканировать камерой</button>' : '')
    + '<button data-a="gal">🖼 Скриншот из галереи</button>'
    + '<button data-a="key">⌨️ Ввести ключ вручную</button>'
    + '<button class="cancel" data-a="x">Отмена</button></div>';
  ov.addEventListener('click', function (e) {
    var a = e.target && e.target.getAttribute && e.target.getAttribute('data-a');
    if (e.target === ov || a === 'x') { ov.remove(); return; }
    if (a === 'cam') { ov.remove(); _qrCamera(_totpAddText); }
    if (a === 'gal') { ov.remove(); qrPickImage(_totpAddText); }
    if (a === 'key') { ov.remove(); _totpAddKey(); }
  });
  document.body.appendChild(ov);
};
function _totpAddKey() {      // сайт показывает QR на этом же телефоне — тогда «не могу отсканировать» → ключ текстом
  var old = document.getElementById('qr-sheet'); if (old) old.remove();
  var ov = document.createElement('div');
  ov.id = 'qr-sheet'; ov.className = 'qr-sheet-ov';
  ov.innerHTML = '<div class="qr-sheet"><div class="t">Ключ 2FA (сайт показывает его под QR: «не получается отсканировать?»)</div>'
    + '<input id="totp-key-in" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="JBSW Y3DP EHPK 3PXP" '
    + 'style="width:100%;box-sizing:border-box;padding:10px;border-radius:9px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:15px;margin-bottom:8px;">'
    + '<button data-a="ok">Готово</button><button class="cancel" data-a="x">Отмена</button></div>';
  ov.addEventListener('click', function (e) {
    var a = e.target && e.target.getAttribute && e.target.getAttribute('data-a');
    if (e.target === ov || a === 'x') { ov.remove(); return; }
    if (a === 'ok') {
      var v = document.getElementById('totp-key-in').value.trim();
      if (!_totp.parse(v)) { toast('Не похоже на ключ 2FA'); return; }
      ov.remove(); _totpAddText(v);
    }
  });
  document.body.appendChild(ov);
  _focusField('totp-key-in');
}
function _totpAddText(t) {
  t = String(t || '').trim();
  if (/^otpauth-migration:/i.test(t)) { window._gaSingle = false; vaultImportMigration(t); return; }
  var p = _totp.parse(t);
  if (!p) {
    toast(/^otpauth:\/\/hotp/i.test(t) ? 'Это код по счётчику (HOTP) — поддерживаются только коды по времени'
      : 'В QR-коде нет ключа 2FA');
    return;
  }
  p.type = 2;
  _ga = { acc: {}, batches: {}, bad: 0 };
  _ga.acc[p.secret] = p;
  window._gaSingle = true;
  try { Telegram.WebApp.HapticFeedback.notificationOccurred('success'); } catch (e) {}
  _gaReview();
}
window._totpAddText = _totpAddText;
// выбор: камера (по одному QR) или галерея (сразу несколько картинок)
function _gaPick() {
  var old = document.getElementById('qr-sheet'); if (old) old.remove();
  var ov = document.createElement('div');
  ov.id = 'qr-sheet'; ov.className = 'qr-sheet-ov';
  ov.innerHTML = '<div class="qr-sheet"><div class="t">QR экспорта из Google Authenticator<br>(☰ → Перенести аккаунты → Экспортировать)</div>'
    + '<button data-a="gal">🖼 Из галереи — можно несколько</button>'
    + (_qrOk() ? '<button data-a="cam">📷 Камерой</button>' : '')
    + '<button class="cancel" data-a="x">Отмена</button></div>';
  ov.addEventListener('click', function (e) {
    var a = e.target && e.target.getAttribute && e.target.getAttribute('data-a');
    if (e.target === ov || a === 'x') { ov.remove(); if (!Object.keys(_ga.acc).length) vaultCodes(); return; }
    if (a === 'cam') { ov.remove(); _qrCamera(function (t) { _gaAddText(t); _gaReview(); }); }
    if (a === 'gal') { ov.remove(); _gaGallery(); }
  });
  document.body.appendChild(ov);
}
function _gaGallery() {
  var inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = true; inp.id = 'ga-files';
  inp.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
  inp.onchange = async function () {
    var fs = Array.prototype.slice.call(inp.files || []);
    inp.remove();
    if (!fs.length) return;
    toast('Читаю QR-коды: ' + fs.length + '…');
    for (var i = 0; i < fs.length; i++) {
      try { var t = await qrFromFile(fs[i]); if (t) _gaAddText(String(t).trim()); else _ga.bad++; }
      catch (e) { _ga.bad++; }
    }
    _gaReview();
  };
  var o = document.getElementById('ga-files'); if (o) o.remove();
  document.body.appendChild(inp);
  inp.click();
}
async function _gaRecords() {          // все записи: название, логин, есть ли 2FA и какой
  var out = [];
  await Promise.all(_vaultItems.map(async function (it) {
    try {
      var t = await _vaultDecrypt(_vaultKey, _b64ToBytes(it.nonce), _b64ToBytes(it.blob));
      var a = String(t).split('|').map(function (x) { return x.trim(); }), sec = '';
      for (var i = 2; i < a.length; i++) { var f = _vfSplit(a[i]); if (f.k === '2FA') { var p = _totp.parse(f.v); sec = p ? p.secret : '?'; break; } }
      out.push({ id: it.id, title: it.title || '', login: a.length >= 2 ? a[0] : '', secret: sec });
    } catch (e) {}
  }));
  out.sort(function (x, y) { return String(x.title).localeCompare(String(y.title), 'ru'); });
  return out;
}
async function _gaReview() {
  var el = document.getElementById('vault-list');
  el.innerHTML = '<div class="loading">Сверяю с записями…</div>';
  var recs = await _gaRecords(), bySecret = {};
  recs.forEach(function (r) { if (r.secret) bySecret[r.secret] = r; });
  var accs = Object.keys(_ga.acc).map(function (k) { return _ga.acc[k]; });
  var miss = [];
  Object.keys(_ga.batches).forEach(function (k) {
    var b = _ga.batches[k], have = Object.keys(b.seen).length;
    if (have < b.size) miss.push('загружено ' + have + ' из ' + b.size + ' QR');
  });
  var h = '<div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;">'
    + '<button class="icon-btn" style="padding:9px 14px;border-radius:9px;background:var(--secondary);width:auto;" onclick="vaultCodes()">← Назад</button>'
    + '<div style="font-size:15px;font-weight:600;flex:1;">' + (window._gaSingle ? '📷 Новый код 2FA' : '⤓ Из Google Authenticator') + '</div></div>';
  if (window._gaSingle && accs.length === 1 && accs[0].type === 2) {
    var a0 = accs[0];
    h += _totpWidget(a0, (a0.issuer || a0.account || 'Код') + (a0.issuer && a0.account ? ' · ' + a0.account : ''), null)
      + '<div class="vault-warn" style="margin:-2px 0 10px;">Сайт просит код, чтобы включить 2FA, — вот он (нажать — скопируется). '
      + 'Сохранить ключ, чтобы код был здесь всегда.</div>';
  }
  if (miss.length) h += '<div class="ga-warn">⚠️ Экспорт на нескольких QR — ' + miss.join(', ') + '. Добавить остальные кнопкой «＋ Ещё QR».</div>';
  if (_ga.bad) h += '<div class="ga-warn">Не нашёл QR на картинках: ' + _ga.bad + '</div>';
  if (!accs.length) {
    h += '<div class="empty">Кодов не нашёл. Нужен QR из Google Authenticator: ☰ → «Перенести аккаунты» → «Экспортировать».</div>';
  }
  var used = {};
  accs.forEach(function (a, i) {
    var name = (a.issuer || a.account || 'без названия') + (a.issuer && a.account ? ' · ' + a.account : '');
    if (a.type !== 2) {
      h += '<div class="ga-row skip"><div class="n">' + escHtml(name) + '</div><div class="s">код по счётчику (HOTP) — не поддерживается</div></div>';
      return;
    }
    var same = bySecret[a.secret];
    if (same) {
      h += '<div class="ga-row skip"><div class="n">' + escHtml(name) + '</div><div class="s">✓ уже есть в «' + escHtml(_vaultShortTitle(same.title)) + '»</div></div>';
      return;
    }
    var scored = recs.map(function (r) { return { r: r, s: _gaScore(a, r) }; }).filter(function (x) { return x.s > 0; })
      .sort(function (x, y) { return y.s - x.s; });
    var best = scored[0] && scored[0].s >= 2 && !(scored[1] && scored[1].s === scored[0].s) && !used[scored[0].r.id] ? scored[0].r : null;
    if (best) used[best.id] = 1;
    var opts = '<option value="new"' + (best ? '' : ' selected') + '>➕ Новая запись</option><option value="skip">— Пропустить</option>';
    var shown = {};
    scored.concat(recs.map(function (r) { return { r: r, s: 0 }; })).forEach(function (x) {
      if (shown[x.r.id]) return; shown[x.r.id] = 1;
      opts += '<option value="' + x.r.id + '"' + (best && best.id === x.r.id ? ' selected' : '') + '>'
        + (x.s >= 2 ? '★ ' : '') + escHtml(_vaultShortTitle(x.r.title)) + (x.r.login ? ' (' + escHtml(x.r.login) + ')' : '')
        + (x.r.secret ? ' — заменит ключ' : '') + '</option>';
    });
    h += '<div class="ga-row"><div class="n">🔐 ' + escHtml(name) + '</div>'
      + '<select class="ga-sel" data-i="' + i + '"' + (window._gaSingle ? ' onchange="_gaNameSync(this)"' : '') + '>' + opts + '</select>'
      + (window._gaSingle ? '<input class="ga-name" data-i="' + i + '" maxlength="100" placeholder="Название новой записи" value="'
        + escHtml(a.issuer || a.account || '') + '"' + (best ? ' style="display:none"' : '') + '>' : '')
      + '</div>';
  });
  var todo = accs.filter(function (a) { return a.type === 2 && !bySecret[a.secret]; }).length;
  h += '<div style="display:flex;gap:8px;margin-top:12px;">'
    + (todo ? '<button class="btn-primary" style="flex:1;padding:11px;border-radius:9px;" onclick="vaultGaApply()">'
        + (window._gaSingle ? '💾 Сохранить' : 'Применить') + '</button>' : '')
    + (window._gaSingle ? '' : '<button class="icon-btn" style="flex:1;padding:11px;border-radius:9px;background:var(--secondary);" onclick="_gaPick()">＋ Ещё QR</button>')
    + '</div>'
    + '<div class="vault-warn">★ — найдено по названию или логину. Пароли и другие поля записей не меняются, дописывается только ключ 2FA.</div>';
  window._gaList = accs;
  el.innerHTML = h;
  if (window._gaSingle) _totpTick();
}
window._gaPick = _gaPick;
window.vaultGaApply = async function () {
  var sels = Array.prototype.slice.call(document.querySelectorAll('.ga-sel'));
  var add = 0, upd = 0, fail = 0;
  for (var k = 0; k < sels.length; k++) {
    var a = window._gaList[+sels[k].dataset.i], v = sels[k].value, f2 = '2FA: ' + _totp.store(Object.assign({}, a, { issuer: '', account: '' }));
    try {
      if (v === 'skip') continue;
      if (v === 'new') {
        var nmEl = document.querySelector('.ga-name[data-i="' + sels[k].dataset.i + '"]');
        var nm = (nmEl && nmEl.value.trim()) || a.issuer || a.account || '2FA';
        var enc = await _vaultEncrypt(_vaultKey, [a.account || '', '', f2].join(' | '));
        var r = await fetch('/api/vault/item', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: nm.slice(0, 100), nonce: enc.nonce, blob: enc.blob }) });
        if ((await r.json()).ok) add++; else fail++;
        continue;
      }
      var it = _vaultItems.find(function (x) { return String(x.id) === v; });
      if (!it) { fail++; continue; }
      var txt = await _vaultDecrypt(_vaultKey, _b64ToBytes(it.nonce), _b64ToBytes(it.blob));
      var parts = String(txt).split('|').map(function (x) { return x.trim(); });
      while (parts.length < 2) parts.push('');
      parts = parts.filter(function (x, i) { return i < 2 || _vfSplit(x).k !== '2FA'; });   // старый ключ — заменяем
      parts.push(f2);
      var enc2 = await _vaultEncrypt(_vaultKey, parts.join(' | '));
      var r2 = await fetch('/api/vault/item/' + it.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: it.title, nonce: enc2.nonce, blob: enc2.blob }) });
      if ((await r2.json()).ok) upd++; else fail++;
    } catch (e) { fail++; }
  }
  toast(window._gaSingle && !fail ? (upd ? '✅ Ключ 2FA добавлен в запись' : '✅ Сохранено новой записью')
    : 'Готово: дописано в записи ' + upd + ', новых ' + add + (fail ? ', ошибок ' + fail : ''));
  window._gaSingle = false;
  try { Telegram.WebApp.HapticFeedback.notificationOccurred(fail ? 'warning' : 'success'); } catch (e) {}
  _ga = null;
  _vaultDropSearchCache();
  await vaultReload();
  vaultCodes();
};
window._gaNameSync = function (sel) {
  var n = document.querySelector('.ga-name[data-i="' + sel.dataset.i + '"]');
  if (n) n.style.display = sel.value === 'new' ? '' : 'none';
};
// QR экспорта, отсканированный в форме записи, — туда же, в сверку
window.vaultImportMigration = function (url) {
  _ga = { acc: {}, batches: {}, bad: 0 };
  _gaAddText(url);
  _gaReview();
};

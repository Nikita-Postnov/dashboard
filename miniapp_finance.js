// ─────── EXPENSES v1: 💸 расходы ───────
// Категории — те же, что в dashboard.py _EXP_CATS (тест сверяет).
var _EXP_CATS = [['food', '🍎', 'Продукты'], ['cafe', '🍽', 'Кафе и еда'], ['transport', '🚕', 'Транспорт'],
  ['home', '🏠', 'Дом и ЖКХ'], ['connect', '📱', 'Связь и подписки'], ['health', '💊', 'Здоровье'],
  ['clothes', '👕', 'Одежда'], ['gifts', '🎁', 'Подарки'], ['fun', '🎮', 'Развлечения'], ['other', '📦', 'Другое']];
var _expMonth = null, _expData = null, _expCat = null, _expEditId = null;
var _receiptScript = null;
window.expReceiptOpen = async function (id) {
  if (typeof hideFabPopover === 'function') hideFabPopover();
  try {
    if (!window.NPReceipts) {
      if (!_receiptScript) _receiptScript = new Promise(function (resolve, reject) {
        var script = document.createElement('script'); script.src = '/miniapp/receipts.js';
        script.onload = resolve;
        script.onerror = function () { _receiptScript = null; script.remove(); reject(Error('Не удалось загрузить чеки. Повторить')); };
        document.head.appendChild(script);
      });
      await _receiptScript;
    }
    await window.NPReceipts.open(id);
  } catch (error) { toast(error.message || 'Не удалось открыть чек'); }
};
function _expCatOpts(sel) {
  return _EXP_CATS.map(function (c) {
    return '<option value="' + c[0] + '"' + (c[0] === sel ? ' selected' : '') + '>' + c[1] + ' ' + c[2] + '</option>';
  }).join('');
}
window._expCatOpts = _expCatOpts;
function _expDay(iso) {
  var p = String(iso || '').split('-');
  return p.length === 3 ? (p[2] + '.' + p[1]) : '';
}
window.loadExpenses = loadExpenses;
async function loadExpenses() {
  var box = document.getElementById('expenses-list');
  if (!box) return;
  _keepScroll('expenses-list');
  if (!window.NPWorkspace?.isRefreshing() && !box.querySelector('.exp-sum,.empty')) box.innerHTML = '<div class="loading">Загрузка...</div>';
  try {
    var d = await _cachedJson('/api/expenses' + (_expMonth ? '?month=' + encodeURIComponent(_expMonth) : ''));
    if (window.NPWorkspace?.deferRender('expenses')) return;
    if (!d || !d.ok) throw new Error('bad');
    _expData = d;
    _expRender(box, d);
  } catch (e) {
    window.NPWorkspace?.refreshFailed(); if (!window.NPWorkspace?.isRefreshing() && !box.querySelector('.exp-sum,.empty')) box.innerHTML = '<div class="empty">Ошибка загрузки</div>';
  }
}
function _expRender(box, d) {
  var cats = (d.categories || []).map(function (c) {
    return '<div class="exp-cat' + (_expCat === c.category ? ' sel' : '') + '" onclick="expFilter(\'' + c.category + '\')">' +
      '<div class="r"><span>' + c.emoji + ' ' + escHtml(c.title) + '</span><span>' + escHtml(c.label) + ' · ' + c.pct + '%</span></div>' +
      '<div class="bar"><i style="width:' + Math.max(2, c.pct) + '%"></i></div></div>';
  }).join('');
  var html = '<div class="exp-sum">' +
    '<div class="exp-nav">' +
      '<button ' + (d.prev_month ? 'onclick="expMonth(\'' + d.prev_month + '\')"' : 'disabled') + ' aria-label="Прошлый месяц">‹</button>' +
      '<span>' + escHtml(d.month_label) + '</span>' +
      '<button ' + (d.next_month ? 'onclick="expMonth(\'' + d.next_month + '\')"' : 'disabled') + ' aria-label="Следующий месяц">›</button>' +
    '</div>' +
    '<div class="big">' + escHtml(d.total_label) + '</div>' +
    '<div class="sub">' + (d.count ? escHtml(d.cmp_label || (d.count + ' ' + _expWord(d.count))) : 'трат нет') + '</div>' +
    (cats ? '<div class="exp-cats">' + cats + '</div>' : '') +
  '</div>' +
  '<div class="receipt-toolbar"><button class="btn-secondary" onclick="expReceiptOpen()">' +
    (_personalLocal.getItem('expense_receipt_draft_v1:new') ? '🧾 Продолжить чек' : '🧾 Чек') + '</button>' +
    '<button class="btn-primary" onclick="expEdit(null)">＋ Трата</button></div>' +
  '<div class="subs-quick">' +
    '<input id="exp-in" placeholder="такси 450 · вчера кофе 220" enterkeyhint="done" ' +
      'onkeydown="if(event.key===\'Enter\')expQuick()">' +
    '<button onclick="expQuick()" aria-label="Записать">＋</button>' +
  '</div>';
  if (_expCat) {
    var cc = _EXP_CATS.filter(function (c) { return c[0] === _expCat; })[0] || ['', '', ''];
    html += '<div class="exp-filter">Только ' + cc[1] + ' ' + escHtml(cc[2]) +
      ' <button onclick="expFilter(null)" aria-label="Показать все">✕</button></div>';
  }
  var days = (d.days || []).map(function (day) {
    var its = day.items.filter(function (it) { return !_expCat || it.category === _expCat; });
    if (!its.length) return '';
    var tot = _expCat ? its.reduce(function (s, it) { return s + it.amount; }, 0) : null;
    return '<div class="exp-day" data-np-group data-np-key="expense-day:' + escHtml(day.label) + '"><div class="exp-dh"><span>' + escHtml(day.label) + '</span><span>' +
      escHtml(tot === null ? day.total_label : _expMoney(tot)) + '</span></div>' +
      its.map(function (it) {
        return '<div class="exp-row" data-np-key="expense:' + it.id + '" onclick="expEdit(' + it.id + ')"><span class="e">' + it.emoji + '</span>' +
          '<span class="n">' + (it.receipt ? '🧾 ' : '') + escHtml(it.note) + '</span><span class="a">' + escHtml(it.amount_label) + '</span></div>';
      }).join('') + '</div>';
  }).join('');
  html += days || ('<div class="empty">' + (d.is_current ? 'Записать первую трату: «такси 450»' : 'В этом месяце трат нет') + '</div>');
  _npPatchList(box, html);
}
function _expWord(n) {
  var a = n % 100, b = n % 10;
  if (a > 10 && a < 20) return 'трат';
  return b === 1 ? 'трата' : (b >= 2 && b <= 4) ? 'траты' : 'трат';
}
function _expMoney(v) {
  var s = (Math.round(v * 100) / 100).toFixed(2).replace(/\.?0+$/, '');
  var p = s.split('.');
  return p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (p[1] ? ',' + p[1] : '') + ' ₽';
}
window.expMonth = function (m) { _expMonth = m; _expCat = null; loadExpenses(); };
window.expFilter = function (cat) {
  _expCat = (cat && _expCat !== cat) ? cat : null;
  if (_expData) _expRender(document.getElementById('expenses-list'), _expData);
};
window.expQuick = async function () {
  var inp = document.getElementById('exp-in');
  var v = inp ? (inp.value || '').trim() : '';
  if (!v) { expEdit(null); return; }
  try {
    var r = await fetch('/api/expenses', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                           body: JSON.stringify({ text: v }) });
    var d = await r.json();
    if (!d.ok) { toast(d.error || 'Не понял'); return; }
    inp.value = '';
    var today = _expData && _expData.today;
    toast('💸 ' + d.items.map(function (it) {
      return it.emoji + ' ' + it.note + ' · ' + it.amount_label + (it.day !== today ? ' · ' + _expDay(it.day) : '');
    }).join(', '));
    _expMonth = null;
    loadExpenses();
  } catch (e) { toast('Нет связи'); }
};
window.expEdit = function (id) {
  var it = null;
  if (id && _expData) (_expData.days || []).forEach(function (d) { d.items.forEach(function (x) { if (x.id === id) it = x; }); });
  if (it && it.receipt) { expReceiptOpen(it.id); return; }
  _expEditId = it ? it.id : null;
  var today = (_expData && _expData.today) || new Date().toISOString().slice(0, 10);
  document.getElementById('exp-f-title').textContent = it ? 'Трата' : 'Новая трата';
  document.getElementById('exp-f-amount').value = it ? String(it.amount).replace('.', ',') : '';
  document.getElementById('exp-f-cat').innerHTML = _expCatOpts(it ? it.category : 'other');
  document.getElementById('exp-f-note').value = it ? it.note : '';
  var dt = document.getElementById('exp-f-day');
  dt.value = it ? it.day : today; dt.max = today;
  document.getElementById('exp-f-del').style.display = it ? '' : 'none';
  document.getElementById('exp-overlay').classList.add('show'); window.NPWorkspace?.formOpened("exp-overlay");
  if (!it) _focusField('exp-f-amount');
};
window.expClose = function () { document.getElementById('exp-overlay').classList.remove('show'); };
window.expSave = async function () {
  var body = { amount: document.getElementById('exp-f-amount').value, category: document.getElementById('exp-f-cat').value,
               note: document.getElementById('exp-f-note').value, day: document.getElementById('exp-f-day').value };
  const savedForm = window.NPWorkspace?.saveCheckpoint?.('exp-overlay');
  try {
    var r = await fetch(_expEditId ? '/api/expenses/' + _expEditId : '/api/expenses', {
      method: _expEditId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    var d = await r.json();
    if (!d.ok) { toast(d.error || 'Ошибка'); return; }
    await window.NPWorkspace?.acknowledgeSaved?.(savedForm);
    expClose();
    toast(_expEditId ? '✅ Изменено' : '✅ Записано');
    loadExpenses();
  } catch (e) { toast('Нет связи'); }
};
window.expDel = async function () {
  if (!_expEditId || !confirm('Удалить трату?')) return;
  try {
    var d = await (await fetch('/api/expenses/' + _expEditId, { method: 'DELETE' })).json();
    if (!d.ok) { toast(d.error || 'Ошибка'); return; }
    expClose(); toast('Удалено'); loadExpenses();
  } catch (e) { toast('Нет связи'); }
};

// ─────── METERS v1: 🧮 показания счётчиков ───────
var _mtrData = null, _mtrOpen = null, _mtrEditId = null;
window.loadMeters = loadMeters;
async function loadMeters() {
  var box = document.getElementById('meters-list');
  if (!box) return;
  _keepScroll('meters-list');
  if (!window.NPWorkspace?.isRefreshing() && !box.querySelector('.mtr-card,.mtr-empty,.empty')) box.innerHTML = '<div class="loading">Загрузка...</div>';
  try {
    var d = await _cachedJson('/api/meters');
    if (window.NPWorkspace?.deferRender('meters')) return;
    if (!d || !d.ok) throw new Error('bad');
    _mtrData = d;
    _mtrRender(box, d);
  } catch (e) {
    window.NPWorkspace?.refreshFailed(); if (!window.NPWorkspace?.isRefreshing() && !box.querySelector('.mtr-card,.mtr-empty,.empty')) box.innerHTML = '<div class="empty">Ошибка загрузки</div>';
  }
}
function _mtrRender(box, d) {
  var ms = d.meters || [];
  var html = '';
  if (!ms.length) {
    _npPatchList(box, '<div class="mtr-empty"><div class="t">Счётчиков пока нет</div>' +
      '<div class="h">Добавить воду, свет или газ — потом раз в месяц вносишь цифры, а расход и сравнение с прошлым разом считаются сами.</div>' +
      '<div class="mtr-presets">' +
        '<button onclick="mtrPreset([\'cold\',\'hot\'])">💧🔥 Вода: холодная и горячая</button>' +
        '<button onclick="mtrPreset([\'elec\'])">⚡ Электричество</button>' +
        '<button onclick="mtrPreset([\'elec_day\',\'elec_night\'])">☀️🌙 Свет день/ночь</button>' +
        '<button onclick="mtrPreset([\'gas\'])">🔵 Газ</button>' +
        '<button class="np-action-primary" onclick="mtrAddOpen()">＋ Другой</button>' +
      '</div></div>');
    return;
  }
  if (d.due) html += '<div class="mtr-due">📅 Пора передать показания за этот месяц</div>';
  html += '<div class="mtr-acts"><button class="pri" onclick="mtrEnter()">📝 Внести показания</button>' +
    '<button onclick="mtrCopy()" ' + (d.copy_text ? '' : 'disabled') + '>📋 Для УК</button></div>';
  html += ms.map(_mtrCard).join('');
  var days = '<option value="">выкл.</option>';
  for (var i = 1; i <= 28; i++) days += '<option value="' + i + '"' + (d.prefs.day === i ? ' selected' : '') + '>' + i + '-го</option>';
  html += '<button class="mtr-add np-action-primary" onclick="mtrAddOpen()">＋ Добавить счётчик</button>' +
    '<div class="mtr-set"><span>🔔 Напоминать каждый месяц</span>' +
      '<select id="mtr-p-day" onchange="mtrPrefs()">' + days + '</select>' +
      '<input id="mtr-p-time" type="time" value="' + escHtml(d.prefs.hhmm || '10:00') + '" onchange="mtrPrefs()"' +
        (d.prefs.day ? '' : ' style="display:none"') + '></div>';
  _npPatchList(box, html);
}
function _mtrCard(m) {
  var last = m.last;
  var meta = [];
  if (m.reset) meta.push('новый отсчёт (меньше прошлого)');
  if (m.usage_label) meta.push('расход ' + m.usage_label + (m.unit ? ' ' + escHtml(m.unit) : ''));
  if (m.cost_label) meta.push('≈ ' + m.cost_label);
  if (typeof m.trend === 'number') meta.push((m.trend > 0 ? '↑ ' : m.trend < 0 ? '↓ ' : '= ') + Math.abs(m.trend) + '% к прошлому');
  if (last) meta.push((m.done_this_month ? '✅ ' : '') + _expDay(last.day));
  var hist = (m.history || []).map(function (h) {
    return '<div class="mtr-hr"><span>' + _expDay(h.day) + '</span><span class="v">' + h.value_label + '</span>' +
      '<span class="u">' + escHtml(h.usage_label || '') + '</span>' +
      '<button class="np-danger-icon" onclick="mtrDelReading(' + h.id + ')" aria-label="Удалить показание">✕</button></div>';
  }).join('');
  return '<div class="mtr-card' + (_mtrOpen === m.id ? ' open' : '') + '" id="mtr-' + m.id + '">' +
    '<div class="mtr-h" onclick="mtrToggle(' + m.id + ')"><span class="e">' + m.emoji + '</span>' +
      '<span class="n">' + escHtml(m.name) + '</span>' +
      '<span class="v">' + (last ? last.value_label + (m.unit ? ' <small>' + escHtml(m.unit) + '</small>' : '') : '—') + '</span></div>' +
    '<div class="mtr-m">' + (meta.length ? meta.join(' · ') : 'показаний ещё нет') + '</div>' +
    '<div class="mtr-more">' + (hist ? '<div class="mtr-hist">' + hist + '</div>' : '') +
      '<div class="subs-acts" style="display:flex"><button onclick="mtrAddOpen(' + m.id + ')">✏️ Изменить</button>' +
      '<button class="np-action-danger" onclick="mtrDel(' + m.id + ')">🗑 Удалить счётчик</button></div></div>' +
  '</div>';
}
window.mtrToggle = function (id) {
  _mtrOpen = _mtrOpen === id ? null : id;
  document.querySelectorAll('#meters-list .mtr-card').forEach(function (el) {
    el.classList.toggle('open', el.id === 'mtr-' + _mtrOpen);
  });
};
async function _mtrPost(url, body, method) {
  var r = await fetch(url, { method: method || 'POST', headers: { 'Content-Type': 'application/json' },
                             body: body ? JSON.stringify(body) : undefined });
  return await r.json();
}
window.mtrPreset = async function (kinds) {
  try {
    for (var i = 0; i < kinds.length; i++) {
      var d = await _mtrPost('/api/meters', { kind: kinds[i] });
      if (!d.ok) { toast(d.error || 'Ошибка'); break; }
    }
    await loadMeters();
    if (_mtrData && _mtrData.meters.length) mtrEnter();
  } catch (e) { toast('Нет связи'); }
};
window.mtrAddOpen = function (id) {
  var m = null;
  if (id && _mtrData) m = _mtrData.meters.filter(function (x) { return x.id === id; })[0] || null;
  _mtrEditId = m ? m.id : null;
  var kinds = (_mtrData && _mtrData.kinds) || [];
  var sel = document.getElementById('mtr-a-kind');
  sel.innerHTML = kinds.map(function (k) {
    return '<option value="' + k.id + '"' + ((m ? m.kind : 'cold') === k.id ? ' selected' : '') + '>' + k.emoji + ' ' + escHtml(k.title) + '</option>';
  }).join('');
  document.getElementById('mtr-a-title').textContent = m ? 'Счётчик' : 'Новый счётчик';
  document.getElementById('mtr-a-name').value = m ? m.name : '';
  document.getElementById('mtr-a-unit').value = m ? m.unit : '';
  document.getElementById('mtr-a-tariff').value = m && m.tariff != null ? String(m.tariff).replace('.', ',') : '';
  document.getElementById('mtr-a-init').value = '';
  document.getElementById('mtr-a-init-box').style.display = m ? 'none' : '';
  if (!m) mtrKindSync();
  document.getElementById('mtr-add-overlay').classList.add('show'); window.NPWorkspace?.formOpened("mtr-add-overlay");
  _kbReset();
  _focusField('mtr-a-name');
};
window.mtrKindSync = function () {
  var k = document.getElementById('mtr-a-kind').value;
  var info = ((_mtrData && _mtrData.kinds) || []).filter(function (x) { return x.id === k; })[0];
  if (!info) return;
  document.getElementById('mtr-a-name').placeholder = info.title;
  document.getElementById('mtr-a-unit').value = info.unit;
};
window.mtrAddClose = function () { document.getElementById('mtr-add-overlay').classList.remove('show'); };
window.mtrAddSave = async function () {
  var body = { kind: document.getElementById('mtr-a-kind').value, name: document.getElementById('mtr-a-name').value.trim(),
               unit: document.getElementById('mtr-a-unit').value.trim(), tariff: document.getElementById('mtr-a-tariff').value.trim() };
  if (!_mtrEditId) body.initial = document.getElementById('mtr-a-init').value.trim();
  const savedForm = window.NPWorkspace?.saveCheckpoint?.('mtr-add-overlay');
  try {
    var d = await _mtrPost(_mtrEditId ? '/api/meters/' + _mtrEditId : '/api/meters', body, _mtrEditId ? 'PATCH' : 'POST');
    if (!d.ok) { toast(d.error || 'Ошибка'); return; }
    await window.NPWorkspace?.acknowledgeSaved?.(savedForm);
    mtrAddClose(); toast(_mtrEditId ? '✅ Сохранено' : '✅ Счётчик добавлен'); loadMeters();
  } catch (e) { toast('Нет связи'); }
};
window.mtrDel = async function (id) {
  var m = _mtrData && _mtrData.meters.filter(function (x) { return x.id === id; })[0];
  if (!m || !confirm('Удалить счётчик «' + m.name + '» со всеми показаниями?')) return;
  try {
    var d = await _mtrPost('/api/meters/' + id, null, 'DELETE');
    if (!d.ok) { toast(d.error || 'Ошибка'); return; }
    _mtrOpen = null; toast('Удалено'); loadMeters();
  } catch (e) { toast('Нет связи'); }
};
window.mtrDelReading = async function (rid) {
  if (!confirm('Удалить это показание?')) return;
  try {
    var d = await _mtrPost('/api/meters/readings/' + rid, null, 'DELETE');
    if (!d.ok) { toast(d.error || 'Ошибка'); return; }
    loadMeters();
  } catch (e) { toast('Нет связи'); }
};
window.mtrEnter = function () {
  if (!_mtrData) return;
  var today = _mtrData.today;
  var dt = document.getElementById('mtr-r-day');
  dt.value = today; dt.max = today;
  document.getElementById('mtr-r-rows').innerHTML = _mtrData.meters.map(function (m) {
    var was = m.last ? 'было ' + m.last.value_label + ' · ' + _expDay(m.last.day) : 'первое показание';
    return '<label for="mtr-r-' + m.id + '">' + m.emoji + ' ' + escHtml(m.name) + (m.unit ? ', ' + escHtml(m.unit) : '') +
      ' <span class="mtr-was">' + was + '</span></label>' +
      '<input id="mtr-r-' + m.id + '" data-mid="' + m.id + '" inputmode="decimal" autocomplete="off" placeholder="' +
        (m.last ? escHtml(m.last.value_label) : '0') + '">';
  }).join('');
  document.getElementById('mtr-overlay').classList.add('show'); window.NPWorkspace?.formOpened("mtr-overlay");
  _focusField(document.querySelector('#mtr-r-rows input'));
};
window.mtrEnterClose = function () { document.getElementById('mtr-overlay').classList.remove('show'); };
window.mtrEnterSave = async function (force) {
  var items = [];
  document.querySelectorAll('#mtr-r-rows input').forEach(function (i) {
    if (i.value.trim()) items.push({ meter_id: Number(i.dataset.mid), value: i.value.trim() });
  });
  if (!items.length) { toast('Впиши хотя бы одно показание'); return; }
  const savedForm = window.NPWorkspace?.saveCheckpoint?.('mtr-overlay');
  try {
    var d = await _mtrPost('/api/meters/readings', { day: document.getElementById('mtr-r-day').value, items: items, force: !!force });
    if (!d.ok && d.need_force) {
      if (confirm(d.error)) return mtrEnterSave(true);
      return;
    }
    if (!d.ok) { toast(d.error || 'Ошибка'); return; }
    await window.NPWorkspace?.acknowledgeSaved?.(savedForm);
    mtrEnterClose(); toast('✅ Сохранено показаний: ' + d.saved); loadMeters();
  } catch (e) { toast('Нет связи'); }
};
window.mtrCopy = function () {
  var t = _mtrData && _mtrData.copy_text;
  if (!t) return;
  var ok = function () { toast('📋 Скопировано — вставить в сообщение УК'); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(ok, function () { _copyFallback(t, ok); });
  else _copyFallback(t, ok);
};
window.mtrPrefs = async function () {
  var day = document.getElementById('mtr-p-day').value;
  var tm = document.getElementById('mtr-p-time');
  tm.style.display = day ? '' : 'none';
  try {
    var d = await _mtrPost('/api/meters/prefs', { day: day ? Number(day) : null, hhmm: tm.value || '10:00' });
    if (!d.ok) { toast(d.error || 'Ошибка'); return; }
    toast(d.day ? '🔔 Напомню ' + d.day + '-го числа в ' + d.hhmm : '🔕 Напоминание выключено');
    loadMeters();
  } catch (e) { toast('Нет связи'); }
};


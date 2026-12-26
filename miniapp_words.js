/* Optional MiniApp section; loaded only on demand. */
(function () {
// ─────── UXPACK v1: «📚 Словарь» (тот же Data/words.json, что /word в боте) ───────
var _wdQuiz = null;   // {word, shown}

async function loadWords() {
  var box = document.getElementById('words-list');
  if (!box) return;
  if (!document.getElementById('wd-in')) {
    box.innerHTML =
      '<div class="wd-add"><input id="wd-in" maxlength="60" placeholder="Слово" autocomplete="off" ' +
        'oninput="_wdRender()" onkeydown="if(event.key===\'Enter\')wdAdd()">' +
        '<button id="wd-btn" onclick="wdAdd()" title="Значение из Викисловаря">＋</button>' +
        '<button class="wd-own-btn" onclick="wdOwnOpen()" title="Своё определение">✍️ Своё</button></div>' +
      '<div class="wd-bar"><span id="wd-cnt"></span><span class="wd-bar-btns"><button id="wd-sync" onclick="wdSyncAll(this)" title="Обновить значения из Викисловаря">📖 Сверить все</button><button onclick="wdQuiz()">🎯 Проверить себя</button></span></div>' +
      '<div id="wd-quiz"></div><div id="wd-feed"><div class="loading">Загрузка...</div></div>';
  }
  // без таймаута «Загрузка...» висела вечно, если сеть подвисла
  var ac = (typeof AbortController === 'function') ? new AbortController() : null;
  var tmo = ac ? setTimeout(function () { ac.abort(); }, 15000) : null;
  try {
    var r = await fetch('/api/words', ac ? { signal: ac.signal } : undefined);
    if (window.NPWorkspace?.deferRender('words')) return;
    if (r.status === 403) { document.getElementById('wd-feed').innerHTML = '<div class="empty">Только для владельца</div>'; return; }
    var d = await r.json();
    if (window.NPWorkspace?.deferRender('words')) return;
    _wdItems = d.items || [];
  } catch (e) {
    window.NPWorkspace?.refreshFailed();
    if (!_wdItems.length) document.getElementById('wd-feed').innerHTML =
      '<div class="empty">Не загрузилось · <button class="wd-retry" onclick="loadWords()">Повторить</button></div>';
    return;
  } finally {
    if (tmo) clearTimeout(tmo);
  }
  _wdRender();
}

// RUDICT v1: значения из Викисловаря — списком, с пометами, примером из статьи и ссылкой на источник
function _wdDefHtml(w) {
  var ss = w.senses || [];
  if (!ss.length) return escHtml(w.definition || '—');
  var per = {}; ss.forEach(function (s) { if (!s.sub) per[s.hom || ''] = (per[s.hom || ''] || 0) + 1; });
  var multiHom = Object.keys(per).length > 1, n = 0, last = null;
  var html = ss.map(function (s) {
    if (s.sub) return '<div class="wd-sub">• ' + escHtml(s.text) + '</div>';
    var newHom = (s.hom || '') !== last;          // у омонимов (I, II) нумерация своя
    if (newHom) { n = 0; last = s.hom || ''; }
    n++;
    var top = per[s.hom || ''];
    var m = s.text.match(/^((?:[а-яёa-z-]+\.,?\s+(?:и\s+|или\s+)?)+)/i);
    var lab = m ? m[1] : '', rest = m ? s.text.slice(m[1].length) : s.text;
    return '<div class="wd-sense">' + (multiHom && s.hom && newHom ? '<b>' + escHtml(s.hom) + '</b> ' : '')
      + (top > 1 ? '<span class="wd-n">' + n + ')</span> ' : '')
      + (lab ? '<i class="wd-lab">' + escHtml(lab.trim()) + '</i> ' : '') + escHtml(rest) + '</div>';
  }).join('');
  var more = String(w.definition || '').match(/… ещё значений: (\d+)/);
  return html + (more ? '<div class="wd-sub">… ещё значений: ' + more[1] + ' — в словаре</div>' : '');
}
window._wdDefHtml = _wdDefHtml;
function _wdSrc(w) {
  if (w.url) return '<a class="wd-src" href="' + escHtml(w.url) + '" onclick="event.stopPropagation();return _wdOpenLink(this.href)">📚 ' + escHtml(w.source || 'Викисловарь') + ' ↗</a>';
  if (w.ai) return '<div class="wd-src ai">🤖 Значение от ИИ — в словаре не нашёл, проверить</div>';
  if (w.own) return '';
  return '<div class="wd-src old">Старое значение от ИИ — «🔄 Из словаря» сверит</div>';
}
window._wdOpenLink = function (u) {
  try { if (window.Telegram && Telegram.WebApp && Telegram.WebApp.openLink) { Telegram.WebApp.openLink(u); return false; } } catch (e) {}
  return true;
};
function _wdCard(w) {
  var syn = (w.synonyms || []).join(', ');
  var badge = w.own ? '✍️ своё · ' : w.url ? '📚 · ' : w.ai ? '🤖 · ' : '';
  return '<div class="wd-card' + (_wdOpen === w.word ? ' open' : '') + '" data-np-key="word:' + escHtml(w.word) + '" data-w="' + escHtml(w.word) + '" onclick="wdToggle(this.dataset.w)">' +
    '<div class="h"><div class="w">' + escHtml(w.word) + '</div><div class="dt">' + badge + escHtml(String(w.added || '').slice(0, 10)) + '</div></div>' +
    '<div class="def">' + _wdDefHtml(w) + '</div>' +
    '<div class="wd-more">' +
      (w.example ? '<div class="ex">💬 ' + escHtml(w.example) + (w.example_src ? ' <i>— ' + escHtml(w.example_src) + '</i>' : '') + '</div>' : '') +
      (syn ? '<div>🔗 ' + escHtml(syn) + '</div>' : '') +
      _wdSrc(w) +
      '<div class="wd-acts">' +
        '<button data-w="' + escHtml(w.word) + '" onclick="event.stopPropagation();wdOwnOpen(this.dataset.w)" title="Своими словами">✏️</button>' +
        '<button data-w="' + escHtml(w.word) + '" onclick="event.stopPropagation();wdRefresh(this.dataset.w,this)">🔄 Из словаря</button>' +
        '<button data-t="' + escHtml(w.word + ' — ' + (w.definition || '')) + '" onclick="event.stopPropagation();copyNoteText(this.dataset.t)">⎘</button>' +
        '<button data-w="' + escHtml(w.word) + '" onclick="event.stopPropagation();wdDel(this.dataset.w)">🗑</button>' +
      '</div>' +
    '</div></div>';
}

function _wdRender() {
  var feed = document.getElementById('wd-feed');
  if (!feed) return;
  var q = ((document.getElementById('wd-in') || {}).value || '').trim().toLowerCase();
  var list = q ? _wdItems.filter(function (w) {
    return String(w.word).toLowerCase().indexOf(q) >= 0 || String(w.definition || '').toLowerCase().indexOf(q) >= 0;
  }) : _wdItems;
  var cnt = document.getElementById('wd-cnt');
  if (cnt) cnt.textContent = q ? ('найдено: ' + list.length + ' из ' + _wdItems.length) : ('слов: ' + _wdItems.length);
  _npPatchList(feed, list.length ? list.map(_wdCard).join('')
    : '<div class="empty">' + (q ? 'Нет — Enter добавит' : 'Словарь пуст') + '</div>');
  _wdQuizPaint();
}

window.wdToggle = function (w) {
  _wdOpen = _wdOpen === w ? null : w;
  document.querySelectorAll('#wd-feed .wd-card').forEach(function (el) {
    el.classList.toggle('open', el.dataset.w === _wdOpen);
  });
};

window.wdAdd = async function () {
  var inp = document.getElementById('wd-in');
  var w = (inp && inp.value || '').trim();
  if (!w) { if (inp) inp.focus(); return; }
  var btn = document.getElementById('wd-btn');
  btn.disabled = true; btn.textContent = '⏳';
  try {
    var r = await fetch('/api/words', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({ word: w }) });
    var d = r.status === 403 ? { ok: false, error: 'Только для владельца' } : await r.json();
    if (!d.ok) { toast(d.error || 'Не вышло'); return; }
    inp.value = '';
    if (d.queued) { toast('Сохранено на устройстве · ждёт отправки'); return; }
    _wdOpen = d.item.word;
    toast((d.corrected_from ? '✏️ ' + d.corrected_from + ' → ' + d.item.word + ' · ' : '')
      + (d.exists ? 'Уже есть' : d.item.url ? '📚 Добавлено из словаря' : d.item.ai ? '🤖 В словаре нет — значение от ИИ' : 'Добавлено'));
    await loadWords();
    var el = document.querySelector('#wd-feed .wd-card.open');
    if (el) try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
  } catch (e) { toast('Нет связи'); }
  finally { btn.disabled = false; btn.textContent = '＋'; }
};

window.wdRefresh = async function (w, btn) {
  var it = _wdItems.find(function (x) { return x.word === w; });
  if (it && it.own && !confirm('Заменить своё определение значением из словаря?')) return;
  if (btn) { btn.disabled = true; btn.textContent = '⏳'; }
  try {
    var r = await fetch('/api/words/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                                body: JSON.stringify({ word: w }) });
    var d = await r.json();
    toast(!d.ok ? (d.error || 'Не вышло') : (d.corrected_from ? '✏️ ' + d.corrected_from + ' → ' + d.item.word + ' · ' : '')
      + (d.item.url ? '📚 Из словаря' : '🤖 В словаре нет — от ИИ'));
    _wdOpen = d.ok ? d.item.word : w;
    loadWords();
  } catch (e) { toast('Нет связи'); if (btn) { btn.disabled = false; btn.textContent = '🔄 Из словаря'; } }
};

window.wdSyncAll = async function (btn) {
  var n = _wdItems.filter(function (x) { return !x.own; }).length;
  if (!n) { toast('Нечего сверять — только свои определения'); return; }
  if (!confirm('Обновить значения ' + n + ' слов из Викисловаря? Свои определения (✍️) не трогаю.')) return;
  btn.disabled = true; btn.textContent = '⏳ Сверяю…';
  try {
    var r = await fetch('/api/words/refresh_all', { method: 'POST' });
    var d = await r.json();
    if (!d.ok) { toast(d.error || 'Не вышло'); return; }
    var parts = ['📚 из словаря: ' + d.dict];
    if (d.renamed.length) parts.push('✏️ исправлено: ' + d.renamed.map(function (x) { return x[0] + ' → ' + x[1]; }).join(', '));
    if (d.ai.length) parts.push('🤖 нет в словаре: ' + d.ai.join(', '));
    if (d.failed.length) parts.push('❌ ' + d.failed.map(function (x) { return x[0] + ' (' + x[1] + ')'; }).join(', '));
    alert(parts.join('\n'));
    loadWords();
  } catch (e) { toast('Нет связи'); }
  finally { btn.disabled = false; btn.textContent = '📖 Сверить все'; }
};

window.wdDel = async function (w) {
  if (!confirm('Удалить «' + w + '»?')) return;
  try {
    var r = await fetch('/api/words/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                               body: JSON.stringify({ word: w }) });
    var d = await r.json();
    if (!d.ok) { toast(d.error || 'Не вышло'); return; }
    _wdOpen = null;
    toast('Удалено');
    loadWords();
  } catch (e) { toast('Нет связи'); }
};

window.wdQuiz = function () {
  if (!_wdItems.length) { toast('Словарь пуст'); return; }
  var pool = _wdItems.length > 1 && _wdQuiz ? _wdItems.filter(function (x) { return x.word !== _wdQuiz.word; }) : _wdItems;
  _wdQuiz = { word: pool[Math.floor(Math.random() * pool.length)].word, shown: false };
  _wdQuizPaint();
};
window.wdQuizShow = function () { if (_wdQuiz) { _wdQuiz.shown = true; _wdQuizPaint(); } };
window.wdQuizClose = function () { _wdQuiz = null; _wdQuizPaint(); };
function _wdQuizPaint() {
  var box = document.getElementById('wd-quiz');
  if (!box) return;
  var w = _wdQuiz && _wdItems.find(function (x) { return x.word === _wdQuiz.word; });
  if (!w) { _npPatchList(box, ''); return; }
  _npPatchList(box, '<div class="wd-quiz"><div class="w">' + escHtml(w.word) + '</div>' +
    (_wdQuiz.shown
      ? '<div class="d">' + _wdDefHtml(w) + (w.example ? '<div style="color:var(--hint);margin-top:6px">💬 ' + escHtml(w.example) + '</div>' : '') + '</div>'
      : '<div class="d" style="text-align:center;color:var(--hint)">Вспомни значение</div>') +
    '<div class="row">' + (_wdQuiz.shown ? '' : '<button class="pri" onclick="wdQuizShow()">Показать</button>') +
      '<button onclick="wdQuiz()">Дальше</button><button onclick="wdQuizClose()">✕</button></div></div>');
}


Object.assign(window, {_wdRender});
window.NPLazyModules.register('words', {words:loadWords});
})();

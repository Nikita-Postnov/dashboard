// ─────── SPELLTAB v1: «✍️ Правописание» — проверка слова (мат тоже), ИИ + Яндекс.Спеллер ───────
(function () {
  var HK = 'spell_hist_v1', busy = false;
  function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function hist() { try { return JSON.parse(localStorage.getItem(HK) || '[]'); } catch (e) { return []; } }
  function saveHist(h) { try { localStorage.setItem(HK, JSON.stringify(h.slice(0, 20))); } catch (e) {} }
  function renderHist() {
    var box = document.getElementById('sp-hist-box'); if (!box) return;
    var h = hist();
    box.innerHTML = !h.length ? '' :
      '<div class="sp-hist-h"><span>Недавние</span><button onclick="spellClearHist()">Очистить</button></div>' +
      '<div class="sp-hist">' + h.map(function (x, i) {
        var mark=x.status==='variant'?'≈':x.status==='slang'?'📖':x.status==='correct'?'✅':x.status==='incorrect'?'❌':'↻';
        return '<div class="sp-hist-entry"><button onclick="spellAgain(this)" data-w="' + esc(x.t) + '" title="Проверить снова">' + mark + ' ' + esc(x.t) + '</button>' +
          '<button class="sp-hist-x" title="Удалить" onclick="event.stopPropagation();spellDelHist(' + i + ')">✕</button></div>';
      }).join('') + '</div>';
  }
  window.spellResize = function (el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(200, Math.max(64, el.scrollHeight)) + 'px';
  };
  window.loadSpell = function () {
    var box = document.getElementById('spell-list'); if (!box) return;
    if (!document.getElementById('sp-in')) {
      box.innerHTML =
        '<div class="sp-form"><textarea id="sp-in" rows="2" maxlength="500" placeholder="Слово, фраза или предложение" autocomplete="off" ' +
        'autocapitalize="off" autocorrect="off" spellcheck="false" ' +
        'style="flex:1;min-width:0;min-height:64px;max-height:200px;box-sizing:border-box;resize:none;overflow-y:auto;" ' +
        'oninput="spellResize(this)"></textarea>' +
      '<button id="sp-btn" onclick="spellCheck()">Проверить</button></div>' +
        '<div id="sp-res"></div><div id="sp-hist-box"></div>';
    }
    renderHist();
  };
  window.spellAgain = function (el) { var i = document.getElementById('sp-in'); i.value = el.getAttribute('data-w'); spellResize(i); spellCheck(); };
  window.spellClearHist = function () { saveHist([]); renderHist(); };
  window.spellDelHist = function (i) {         // SPELLHISTDEL v1: удалить одну запись из «Недавних»
    var h = hist(); if (i < 0 || i >= h.length) return;
    h.splice(i, 1); saveHist(h); renderHist();
  };
  window.spellCopy = function (el) {
    var w = el.getAttribute('data-w');
    try { navigator.clipboard.writeText(w).then(function () { toast('Скопировано: ' + w); }, function () { toast(w); }); } catch (e) { toast(w); }
    try { Telegram.WebApp.HapticFeedback.selectionChanged(); } catch (e) {}
  };
  window.spellCheck = async function () {
    var inp = document.getElementById('sp-in'), btn = document.getElementById('sp-btn'), res = document.getElementById('sp-res');
    var t = (inp.value || '').trim().replace(/\s+/g, ' ');
    if (!t || busy) { if (!t) inp.focus(); return; }
    busy = true; btn.disabled = true; btn.textContent = '…';
    res.innerHTML = '<div class="sp-card"><div class="loading" style="padding:4px 0;">Проверяю «' + esc(t) + '»…</div></div>';
    try {
      var r = await fetch('/api/spell', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: t }) });
      var d = await r.json();
      if (!d || !d.ok) { res.innerHTML = '<div class="sp-card"><div class="sp-head">⚠️ ' + esc((d && (d.error || d.detail)) || 'Не получилось') + '</div></div>'; return; }
      var head = d.partial
      ? (d.correct
        ? '⚠️ <span class="w">«' + esc(d.text) + '»</span> — проверка неполная: ошибок не обнаружено'
        : '⚠️ <span class="w">«' + esc(d.text) + '»</span> — проверка неполная: возможны ошибки')
      : d.correct
        ? (d.meanings && d.meanings.length
          ? '⚖️ <span class="w">«' + esc(d.text) + '»</span> — пишется по-разному в зависимости от значения'
          : '✅ <span class="w">«' + esc(d.text) + '»</span> — ошибок не найдено')
        : '❌ <span class="w">«' + esc(d.text) + '»</span> — ' + (d.variants.length || (d.meanings && d.meanings.length) ? 'ошибка' : 'похоже, такого слова нет');
      if(!d.partial && d.status==='variant')head='≈ <span class="w">«'+esc(d.text)+'»</span> — жаргонный вариант';
      else if(!d.partial && d.status==='slang')head='📖 <span class="w">«'+esc(d.text)+'»</span> — основное жаргонное написание';
      if (d.obscene) head += ' <span class="sp-badge">🔞 нецензурное</span>';
      var shownVariants=(d.variants || []).slice();
      if(d.status==='variant' && d.preferred)shownVariants.unshift({word:d.preferred,note:'Основное написание в словарной статье'});
      var vars = shownVariants.map(function (v) {
        return '<div class="sp-var" onclick="spellCopy(this)" data-w="' + esc(v.word) + '"><b>' + esc(v.word) + '</b>' +
          (v.note ? '<span>' + esc(v.note) + '</span>' : '') + '</div>';
      }).join('');
      var means = (d.meanings || []).map(function (m, i, all) {
        var ex = esc(m.example || '');
        if (ex && m.word) {                       // само написание в примере — выделить
          var wq = esc(m.word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          ex = ex.replace(new RegExp('(' + wq + ')', 'i'), '<mark>$1</mark>');
        }
        var gs = i > 0 && m.g != null && m.g !== all[i - 1].g;   // вторая пара — с отступом
        return '<div class="sp-mean' + (gs ? ' gs' : '') + '" onclick="spellCopy(this)" data-w="' + esc(m.word) + '"><b>' + esc(m.word) + '</b>' +
          (m.when ? '<div class="wh">' + esc(m.when) + '</div>' : '') +
          (ex ? '<div class="ex">' + ex + '</div>' : '') + '</div>';
      }).join('');
      var meta = esc(d.source || '');
      if(d.dictionary_url && d.dictionary_url.indexOf('https://ru.wiktionary.org/wiki/')===0)meta += ' · <a href="'+esc(d.dictionary_url)+'" target="_blank" rel="noopener noreferrer">Словарная статья</a>';
      if (d.correct && d.speller && d.speller.length && !d.partial)
        meta += ' · Спеллер не знает этого слова (предлагал: ' + esc(d.speller.slice(0, 3).join(', ')) + ') — для мата и редких слов это нормально';
      res.innerHTML = '<div class="sp-card"><div class="sp-head">' + head + '</div>' +
        (vars ? '<div class="sp-vars">' + vars + '</div>' : '') +
        (means ? '<div class="sp-mean-h">📖 Зависит от значения</div>' + means : '') +
        (d.comment ? '<div class="sp-comment">' + esc(d.comment) + '</div>' : '') +
        '<div class="sp-meta">' + meta + '</div></div>';
      try { Telegram.WebApp.HapticFeedback.notificationOccurred(!d.partial && d.correct && d.status!=='variant' ? 'success' : 'warning'); } catch (e) {}
      try {                                   // SPELLSCROLL v2: ответ ушёл ниже экрана — показать его
        // Сначала убрать клавиатуру и дождаться, пока она закроется: на телефоне экран в это время
        // меняет высоту и сбивает прокрутку, начатую сразу (v1 так и не доезжала до ответа).
        var kb = document.activeElement === inp;
        if (kb) inp.blur();
        var card = res.firstChild, tries = 0;
        var go = function () {
          if (!card.isConnected) return;
          var rc = card.getBoundingClientRect();
          if (rc.top < 0 || rc.top > window.innerHeight * 0.35) {
            window.scrollTo({ top: Math.max(0, window.scrollY + rc.top - 8), behavior: 'smooth' });
            if (++tries < 3) setTimeout(go, 450);   // экран ещё менял высоту — догоняем
          }
        };
        setTimeout(go, kb ? 380 : 0);
      } catch (e) {}
      if (!d.partial) {
        var h = hist().filter(function (x) { return x.t.toLowerCase() !== d.text.toLowerCase(); });
        h.unshift({ t: d.text, ok: !!d.correct, status:d.status || (d.correct?'correct':'incorrect') }); saveHist(h); renderHist();
      }
    } catch (e) {
      res.innerHTML = '<div class="sp-card"><div class="sp-head">⚠️ Нет связи с сервером</div></div>';
    } finally { busy = false; btn.disabled = false; btn.textContent = 'Проверить'; }
  };
})();

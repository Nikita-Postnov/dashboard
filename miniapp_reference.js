/* Optional MiniApp section; loaded only on demand. */
(function () {
let _helpCache = null;

async function loadHelp() {
  const el = document.getElementById('help-list');
  if (!el) return;
  if (_helpCache) { renderHelp(); return; }
  el.innerHTML = '<div class="loading">Загрузка...</div>';
  try {
    const r = await fetch('/api/help');
    const d = await r.json();
    _helpCache = (d && d.pages) ? d.pages : [];
  } catch (e) {
    el.innerHTML = '<div class="empty">Ошибка загрузки справки</div>';
    return;
  }
  renderHelp();
}

function _copyCmd(cmd) {
  const doToast = () => _helpToast('Скопировано: ' + cmd);
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(cmd).then(doToast, () => _copyFallback(cmd, doToast));
    } else {
      _copyFallback(cmd, doToast);
    }
  } catch (e) { _copyFallback(cmd, doToast); }
}

let _helpToastTimer = null;
function _helpToast(msg) {
  let t = document.getElementById('help-toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'help-toast';
    t.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:rgba(30,30,30,0.95);color:#fff;padding:10px 18px;border-radius:10px;font-size:14px;z-index:9999;border:1px solid var(--link);max-width:90%;text-align:center;';
    document.body.appendChild(t);
  }
  t.textContent = msg; t.style.display = 'block';
  if (_helpToastTimer) clearTimeout(_helpToastTimer);
  _helpToastTimer = setTimeout(() => { t.style.display = 'none'; }, 1800);
}

function _parseHelp() {
  // склеить страницы, распарсить на секции {title, lines:[{cmd?, text}]}
  const raw = (_helpCache || []).join('\n');
  const sections = [];
  let cur = { title: 'Общее', lines: [] };
  raw.split('\n').forEach(line => {
    const secM = line.match(/^\u2501+\s*(.+?)\s*\u2501+$/);
    if (secM) {
      if (cur.lines.length) sections.push(cur);
      cur = { title: secM[1], lines: [] };
      return;
    }
    if (!line.trim()) return;
    // команда: строка начинается с "/", есть " — "
    let cmd = null;
    if (line.trim().startsWith('/')) {
      const dash = line.indexOf(' \u2014 ');
      cmd = dash > 0 ? line.slice(0, dash).trim() : line.trim();
    }
    cur.lines.push({ cmd: cmd, text: line });
  });
  if (cur.lines.length) sections.push(cur);
  return sections;
}

function renderHelp() {
  const el = document.getElementById('help-list');
  if (!el) return;
  let box = document.getElementById('help-sections');
  if (!box) {
    el.innerHTML = '<input id="help-search" placeholder="Поиск команды..." oninput="renderHelp()" style="width:100%;padding:9px 12px;border-radius:8px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:14px;margin-bottom:12px;box-sizing:border-box;"><div id="help-sections"></div>';
    box = document.getElementById('help-sections');
  }
  // Separate user-facing connection panel; no owner-only system API is called.
  if (!_monitorOwner() && !document.getElementById('android-connect')) {
    const panel = document.createElement('div');
    panel.innerHTML = _androidConnectHtml(false);
    el.insertBefore(panel, box);
    _androidConnectBind();
  }
  const sections = _parseHelp();
  const q = (document.getElementById('help-search') ? document.getElementById('help-search').value : '').toLowerCase().trim();

  let html = '';

  sections.forEach((sec, si) => {
    const matched = sec.lines.filter(ln =>
      !q || ln.text.toLowerCase().includes(q) || sec.title.toLowerCase().includes(q));
    if (!matched.length) return;
    const open = q ? true : (_helpOpen[si] || false);
    html += '<div class="help-sec">' +
      '<div class="help-sec-hd" onclick="_toggleHelpSec(' + si + ')">' +
      escHtml(sec.title) + ' <span>' + (open ? '\u25b4' : '\u25be') + '</span></div>' +
      '<div class="help-sec-body" style="display:' + (open ? 'block' : 'none') + '">';
    matched.forEach(ln => {
      if (ln.cmd) {
        html += '<div class="help-cmd" data-cmd="' + escHtml(String(ln.cmd || '')) + '" onclick="_copyCmd(this.dataset.cmd)">' +
          '<code>' + escHtml(ln.cmd) + '</code>' +
          '<span class="help-cmd-desc">' + escHtml(ln.text.replace(ln.cmd, '').replace(/^\s*\u2014\s*/, '')) + '</span></div>';
      } else {
        html += '<div class="help-text">' + escHtml(ln.text) + '</div>';
      }
    });
    html += '</div></div>';
  });
  box.innerHTML = html;
}

let _helpOpen = {};
function _toggleHelpSec(si) {
  _helpOpen[si] = !_helpOpen[si];
  renderHelp();
}

const _POS_TOPICS = ["\u041e\u043f\u043b\u0430\u0442\u0430 \u043f\u043e \u0447\u0438\u043f\u0443", "\u041e\u043f\u043b\u0430\u0442\u0430 CTLS", "\u041c\u0430\u0433\u043d\u0438\u0442\u043d\u0430\u044f \u043f\u043e\u043b\u043e\u0441\u0430", "\u0421\u0411\u041f (QR-\u043a\u043e\u0434)", "\u041e\u0442\u043c\u0435\u043d\u0430 \u043e\u043f\u0435\u0440\u0430\u0446\u0438\u0438", "\u0412\u043e\u0437\u0432\u0440\u0430\u0442", "\u041f\u0440\u0435\u0430\u0432\u0442\u043e\u0440\u0438\u0437\u0430\u0446\u0438\u044f", "Reversal", "\u0421\u0432\u0435\u0440\u043a\u0430 \u0438\u0442\u043e\u0433\u043e\u0432", "RRN \u0438 \u043a\u043e\u0434\u044b \u043e\u0442\u0432\u0435\u0442\u0430", "\u0417\u0430\u0433\u0440\u0443\u0437\u043a\u0430 \u043a\u043b\u044e\u0447\u0435\u0439", "\u0421\u0435\u0440\u0442\u0438\u0444\u0438\u043a\u0430\u0442\u044b SE", "TMS \u0438 \u043a\u043e\u043d\u0444\u0438\u0433\u0443\u0440\u0430\u0446\u0438\u044f", "UPT-1000", "UPT-1000F", "Topwise", "Urovo"];
const _QA_TOPICS = ["Виды тестирования", "Уровни тестирования", "Техники тест-дизайна", "Баг-репорт", "Тест-кейсы", "Чек-листы", "Пирамида автоматизации", "API-тестирование", "CI/CD для QA", "Agile/Scrum в QA", "Метрики качества", "SDLC и STLC"];
let _qaCurrentTopic = null;

// Разбор ввода: строки вида "Имя: зн1, зн2, зн3" -> [{name, vals:[...]}]
var _qaToolsPromise;
function _loadQaTools() {
  if (!_qaToolsPromise) _qaToolsPromise = new Promise(function (resolve,reject) {
    var script = document.createElement('script'); script.src = '/miniapp/qa-tools.js';
    function failure() { script.remove(); _qaToolsPromise = null; reject(new Error('Нет связи')); }
    script.onload = function () {
      if (['pwGenerate','bvaGenerate','ecGenerate','tdShow','dtGenerate'].every(function(name){return typeof window[name]==='function';})) resolve();
      else failure();
    }; script.onerror = failure;
    document.head.appendChild(script);
  });
  return _qaToolsPromise;
}
async function loadQA() {
  await _loadQaTools();
  if (document.body.dataset.npView !== 'qa') return;
  const el = document.getElementById('qa-list');
  if (!el) return;
  if (el.dataset.built) { setTimeout(_initCollapsibles, 0); return; }
  let html = '<input id="qa-input" placeholder="Своя тема по QA..." ' +
    'style="width:100%;padding:9px 12px;border-radius:8px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:14px;margin-bottom:6px;box-sizing:border-box;">' +
    '<button onclick="qaAsk(document.getElementById(\'qa-input\').value)" ' +
    'style="width:100%;padding:9px;border-radius:8px;border:none;background:var(--btn);color:var(--btn-text);font-size:14px;cursor:pointer;margin-bottom:14px;">📚 Изучить</button>' +
    '<div class="qa-topics">';
  _QA_TOPICS.forEach(t => {
    html += '<button class="qa-topic" data-t="' + escHtml(String(t || '')) + '" onclick="qaAsk(this.dataset.t)">' + escHtml(t) + '</button>';
  });
  html += '</div>';
  // ── Секция инструментов тест-дизайна ──
  html += '<div class="qa-notes-sec">' +
    '<div class="qa-notes-hd">\ud83d\udee0 \u0418\u043d\u0441\u0442\u0440\u0443\u043c\u0435\u043d\u0442\u044b</div>' +
    '<div class="qa-tools">' +
      '<div class="qa-tool">' +
        '<div class="qa-tool-hd">Pairwise (\u043f\u043e\u043f\u0430\u0440\u043d\u043e\u0435)</div>' +
        '<div class="qa-tool-desc">\u041f\u0430\u0440\u0430\u043c\u0435\u0442\u0440\u044b \u043f\u043e\u0441\u0442\u0440\u043e\u0447\u043d\u043e: \u0438\u043c\u044f: \u0437\u043d1, \u0437\u043d2, \u0437\u043d3</div>' +
        '<textarea id="pw-input" rows="4" placeholder="\u0411\u0440\u0430\u0443\u0437\u0435\u0440: Chrome, Firefox, Safari\n\u041e\u0421: Windows, macOS, Linux\n\u0420\u043e\u043b\u044c: admin, user, guest" ' +
          'style="width:100%;padding:9px 12px;border-radius:8px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:13px;font-family:monospace;box-sizing:border-box;resize:vertical;"></textarea>' +
        '<button onclick="pwGenerate()" ' +
          'style="width:100%;padding:9px;margin-top:6px;border-radius:8px;border:none;background:var(--btn);color:var(--btn-text);font-size:14px;cursor:pointer;">\u26a1 \u0421\u0433\u0435\u043d\u0435\u0440\u0438\u0440\u043e\u0432\u0430\u0442\u044c</button>' +
        '<div id="pw-result" style="margin-top:10px;"></div>' +
      '</div>' +
      '<div class="qa-tool">' +
        '<div class="qa-tool-hd">BVA (\u0433\u0440\u0430\u043d\u0438\u0447\u043d\u044b\u0435 \u0437\u043d\u0430\u0447\u0435\u043d\u0438\u044f)</div>' +
        '<div class="qa-tool-desc">\u0414\u0438\u0430\u043f\u0430\u0437\u043e\u043d\u044b \u043f\u043e\u0441\u0442\u0440\u043e\u0447\u043d\u043e: \u0438\u043c\u044f: min..max</div>' +
        '<textarea id="bva-input" rows="3" placeholder="\u0412\u043e\u0437\u0440\u0430\u0441\u0442: 18..60\n\u0421\u0443\u043c\u043c\u0430: 1..100000" ' +
          'style="width:100%;padding:9px 12px;border-radius:8px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:13px;font-family:monospace;box-sizing:border-box;resize:vertical;"></textarea>' +
        '<button onclick="bvaGenerate()" ' +
          'style="width:100%;padding:9px;margin-top:6px;border-radius:8px;border:none;background:var(--btn);color:var(--btn-text);font-size:14px;cursor:pointer;">\u26a1 \u0421\u0433\u0435\u043d\u0435\u0440\u0438\u0440\u043e\u0432\u0430\u0442\u044c</button>' +
        '<div id="bva-result" style="margin-top:10px;"></div>' +
      '</div>' +
      '<div class="qa-tool">' +
        '<div class="qa-tool-hd">\u041a\u043b\u0430\u0441\u0441\u044b \u044d\u043a\u0432\u0438\u0432\u0430\u043b\u0435\u043d\u0442\u043d\u043e\u0441\u0442\u0438</div>' +
        '<div class="qa-tool-desc">\u0422\u0438\u043f \u043f\u043e\u043b\u044f \u2192 \u0432\u0430\u043b\u0438\u0434\u043d\u044b\u0435/\u043d\u0435\u0432\u0430\u043b\u0438\u0434\u043d\u044b\u0435 \u043a\u043b\u0430\u0441\u0441\u044b</div>' +
        '<select id="ec-type" onchange="ecOnType()" ' +
          'style="width:100%;padding:9px 12px;border-radius:8px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:14px;box-sizing:border-box;margin-bottom:6px;">' +
          '<option value="email">Email</option>' +
          '<option value="phone">\u0422\u0435\u043b\u0435\u0444\u043e\u043d \u0420\u0424</option>' +
          '<option value="number">\u0427\u0438\u0441\u043b\u043e</option>' +
          '<option value="string">\u0421\u0442\u0440\u043e\u043a\u0430</option>' +
          '<option value="date">\u0414\u0430\u0442\u0430</option>' +
        '</select>' +
        '<div id="ec-num-fields" style="display:none;gap:6px;margin-bottom:6px;">' +
          '<input id="ec-min" type="number" placeholder="min" style="width:50%;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:13px;box-sizing:border-box;">' +
          '<input id="ec-max" type="number" placeholder="max" style="width:50%;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:13px;box-sizing:border-box;">' +
        '</div>' +
        '<div id="ec-str-fields" style="display:none;gap:6px;margin-bottom:6px;">' +
          '<input id="ec-minlen" type="number" placeholder="min \u0434\u043b\u0438\u043d\u0430" style="width:50%;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:13px;box-sizing:border-box;">' +
          '<input id="ec-maxlen" type="number" placeholder="max \u0434\u043b\u0438\u043d\u0430" style="width:50%;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:13px;box-sizing:border-box;">' +
        '</div>' +
        '<button onclick="ecGenerate()" ' +
          'style="width:100%;padding:9px;border-radius:8px;border:none;background:var(--btn);color:var(--btn-text);font-size:14px;cursor:pointer;">\u26a1 \u0421\u0433\u0435\u043d\u0435\u0440\u0438\u0440\u043e\u0432\u0430\u0442\u044c</button>' +
        '<div id="ec-result" style="margin-top:10px;"></div>' +
      '</div>' +
      '<div class="qa-tool">' +
        '<div class="qa-tool-hd" style="margin-bottom:8px">Злые значения по категориям</div>' +
        '<select id="td-cat" ' +
          'style="width:100%;padding:9px 12px;border-radius:8px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:14px;box-sizing:border-box;margin-bottom:6px;">' +
          '<option value="attack">\u0421\u0442\u0440\u043e\u043a\u0438-\u0430\u0442\u0430\u043a\u0438</option>' +
          '<option value="number">\u0427\u0438\u0441\u043b\u0430-\u0433\u0440\u0430\u043d\u0438\u0446\u044b</option>' +
          '<option value="email">Email</option>' +
          '<option value="date">\u0414\u0430\u0442\u044b</option>' +
          '<option value="empty">\u041f\u0443\u0441\u0442\u044b\u0448\u043a\u0438</option>' +
        '</select>' +
        '<button onclick="tdShow()" ' +
          'style="width:100%;padding:9px;border-radius:8px;border:none;background:var(--btn);color:var(--btn-text);font-size:14px;cursor:pointer;">\u26a1 \u041f\u043e\u043a\u0430\u0437\u0430\u0442\u044c</button>' +
        '<div id="td-result" style="margin-top:10px;"></div>' +
      '</div>' +
      '<div class="qa-tool">' +
        '<div class="qa-tool-hd">\u0422\u0430\u0431\u043b\u0438\u0446\u0430 \u0440\u0435\u0448\u0435\u043d\u0438\u0439</div>' +
        '<div class="qa-tool-desc">\u0423\u0441\u043b\u043e\u0432\u0438\u044f \u043f\u043e\u0441\u0442\u0440\u043e\u0447\u043d\u043e \u2192 \u0432\u0441\u0435 \u043a\u043e\u043c\u0431\u0438\u043d\u0430\u0446\u0438\u0438 \u0414\u0430/\u041d\u0435\u0442</div>' +
        '<textarea id="dt-input" rows="3" placeholder="\u0410\u0432\u0442\u043e\u0440\u0438\u0437\u043e\u0432\u0430\u043d\n\u0415\u0441\u0442\u044c \u043f\u043e\u0434\u043f\u0438\u0441\u043a\u0430\n\u041e\u043f\u043b\u0430\u0447\u0435\u043d\u043e" ' +
          'style="width:100%;padding:9px 12px;border-radius:8px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:13px;font-family:monospace;box-sizing:border-box;resize:vertical;"></textarea>' +
        '<button onclick="dtGenerate()" ' +
          'style="width:100%;padding:9px;margin-top:6px;border-radius:8px;border:none;background:var(--btn);color:var(--btn-text);font-size:14px;cursor:pointer;">\u26a1 \u041f\u043e\u0441\u0442\u0440\u043e\u0438\u0442\u044c</button>' +
        '<div id="dt-result" style="margin-top:10px;overflow-x:auto;"></div>' +
      '</div>' +
    '</div></div>';
  html += '<div id="qa-article"></div>';
  html += '<div class="qa-notes-sec">' +
    '<div class="qa-notes-hd">📒 Мои заметки по QA</div>' +
    '<div style="display:flex;gap:6px;margin-bottom:8px;">' +
    '<input id="qa-note-search" placeholder="🔍 Поиск..." oninput="renderQANotes()" ' +
    'style="flex:1;padding:8px 11px;border-radius:8px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:14px;box-sizing:border-box;">' +
    '<button onclick="qaNoteAdd()" style="padding:8px 14px;border-radius:8px;border:none;background:var(--btn);color:var(--btn-text);font-size:18px;cursor:pointer;">+</button>' +
    '</div><div id="qa-notes-list"></div></div>';
  el.innerHTML = html;
  el.dataset.built = '1';
  // Последний разобранный конспект переживает закрытие MiniApp.
  try {
    var _last = JSON.parse(_personalLocal.getItem('qa_last_v1') || 'null');
    if (_last && _last.content) {
      _qaCurrentTopic = _last.topic;
      _qaRenderAnswer(_last.topic, _last.mode, _last.detail, _last.content, true, true);
    }
  } catch (e) {}
  loadQANotes();
  setTimeout(_initCollapsibles, 50);
}

async function qaCacheClear() {
  var ok = confirm("\u0421\u0431\u0440\u043e\u0441\u0438\u0442\u044c \u043a\u044d\u0448 \u043e\u0442\u0432\u0435\u0442\u043e\u0432? \u041e\u043d\u0438 \u0441\u0433\u0435\u043d\u0435\u0440\u0438\u0440\u0443\u044e\u0442\u0441\u044f \u0437\u0430\u043d\u043e\u0432\u043e.");
  if (ok !== true) return;
  try {
    var r = await fetch("/api/qa_cache_clear", { method: "POST" });
    var d = await r.json();
    if (d.ok) { alert("\u041a\u044d\u0448 \u043e\u0447\u0438\u0449\u0435\u043d \u2705"); }
    else { alert(d.error || "\u041e\u0448\u0438\u0431\u043a\u0430"); }
  } catch (e) { alert("\u041e\u0448\u0438\u0431\u043a\u0430"); }
}

function _qaRenderAnswer(topic, mode, detail, content, noScroll, cached) {
  var art = document.getElementById('qa-article');
  if (!art) return;
  mode = mode || 'qa';
  var t = escHtml(String(topic || ''));
  var html = '<div class="qa-answer-box">' +
    '<div class="qa-answer-hd" style="display:flex;align-items:center;gap:8px;">' +
      '<span style="flex:1;min-width:0;">\ud83e\udd16 \u041e\u0442\u0432\u0435\u0442 \u2014 ' + t + '</span>' +
      '<button title="Закрыть" onclick="qaClearAnswer()" style="background:none;border:none;color:var(--hint);font-size:16px;cursor:pointer;padding:0 4px;flex-shrink:0;">\u2715</button>' +
    '</div>';
  {      // DEVPOLISH v1: «↻ обновить» всегда — и у свежего ответа (перегенерировать)
    html += '<div style="font-size:11px;color:var(--hint);margin:-4px 0 6px;">' +
      (cached ? '\u2601\ufe0f из кэша \u00b7 ' : '🆕 только что \u00b7 ') +
      '<span style="color:var(--link);cursor:pointer;" data-t="' + t +
      '" data-m="' + escHtml(String(mode)) + '" data-d="' + (detail ? '1' : '') +
      '" onclick="qaAsk(this.dataset.t, !!this.dataset.d, this.dataset.m, true)">' +
      '\u21bb обновить</span></div>';
  }
  html += '<div class="qa-content">' + _qaMarkdown(content) + '</div>';
  html += '<button class="qa-more" onclick="qaSaveNote()">\ud83d\udcbe В заметки</button>';
  if (!detail) {
    html += '<button class="qa-more" data-t="' + t +
      '" data-m="' + escHtml(String(mode || '')) +
      '" onclick="qaAsk(this.dataset.t, true, this.dataset.m)">\ud83d\udcd6 Подробнее</button>';
  }
  if (mode !== 'int') {
    html += '<button class="qa-more" data-t="' + t +
      '" onclick="qaAsk(this.dataset.t, false, \'int\')">\ud83d\udcbc Вопросы с собеседований</button>';
  }
  art.innerHTML = html + '</div>';
  if (!noScroll) art.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
window.qaClearAnswer = function () {
  var art = document.getElementById('qa-article');
  if (art) art.innerHTML = '';
  try { _personalLocal.removeItem('qa_last_v1'); } catch (e) {}
};
window.qaSaveNote = async function () {
  var last = null;
  try { last = JSON.parse(_personalLocal.getItem('qa_last_v1') || 'null'); } catch (e) {}
  if (!last || !last.content) { toast('Нечего сохранять'); return; }
  var body = { text: '## ' + last.topic + '\n\n' + last.content, tags: ['QA', last.topic] };
  try {
    var r = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    var d = await r.json();
    if (d.ok) { toast('Сохранено в заметки'); loadQANotes(); }
    else toast('Ошибка сохранения');
  } catch (e) { toast('Ошибка сохранения'); }
};
async function qaAsk(topic, detail, mode, fresh) {
  topic = (topic || '').trim();
  if (!topic) return;
  mode = mode || 'qa';
  _qaCurrentTopic = topic;
  const art = document.getElementById('qa-article');
  art.innerHTML = '<div class="loading">⏳ Генерирую конспект...</div>';
  try {
    const r = await fetch('/api/qa_learn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: topic, detail: !!detail, mode: mode, fresh: !!fresh })
    });
    const d = await r.json();
    if (d.error) { art.innerHTML = '<div class="empty">' + escHtml(d.content || '\u041e\u0448\u0438\u0431\u043a\u0430 \u0433\u0435\u043d\u0435\u0440\u0430\u0446\u0438\u0438 Groq') + '</div>'; return; }
    _qaRenderAnswer(topic, mode, detail, d.content, false, !!d.cached);
    try {
      _personalLocal.setItem('qa_last_v1', JSON.stringify({
        topic: topic, mode: mode, detail: !!detail, content: d.content }));
    } catch (e) {}
    art.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    art.innerHTML = '<div class="empty">Ошибка генерации</div>';
  }
}

let _qaNotesCache = [];

async function loadQANotes() {
  try {
    const r = await fetch('/api/notes');
    const all = await r.json();
    _qaNotesCache = (Array.isArray(all) ? all : []).filter(n =>
      (n.tags || []).some(t => String(t).toLowerCase() === 'qa'));
  } catch (e) { _qaNotesCache = []; }
  renderQANotes();
}

function renderQANotes() {
  const box = document.getElementById('qa-notes-list');
  if (!box) return;
  const q = (document.getElementById('qa-note-search') ? document.getElementById('qa-note-search').value : '').toLowerCase().trim();
  const items = _qaNotesCache.filter(n => !q || String(n.text || '').toLowerCase().includes(q));
  if (!items.length) {
    box.innerHTML = '<div class="qa-notes-empty">Пока нет заметок с тегом QA</div>';
    return;
  }
  box.innerHTML = items.map(n =>
    '<div class="qa-note" onclick="toggleQANote(this)">' +
    '<div class="qa-note-text">' + escHtml(_mdPlain(n.text)) + '</div>' +
    (n.created_at ? '<span class="qa-note-date">' + escHtml(n.created_at) + '</span>' : '') +
    '<div class="qa-note-actions">' +
    '<button class="qa-note-btn qa-note-copy" onclick="event.stopPropagation();copyQANote(this)">\u041a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c</button>' +
    '<button class="qa-note-btn qa-note-del" onclick="event.stopPropagation();delQANote(' + n.id + ')">\u0423\u0434\u0430\u043b\u0438\u0442\u044c</button></div>' +
    '</div>').join('');
}

async function qaNoteAdd() {
  const text = prompt('Текст QA-заметки:');
  if (!text || !text.trim()) return;
  try {
    const r = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text.trim(), tags: ['QA'] })
    });
    const d = await r.json();
    if (d.ok) { loadQANotes(); }
    else { alert('Ошибка сохранения'); }
  } catch (e) { alert('Ошибка сохранения'); }
}

let _posNotesCache = [];
async function loadPosNotes() {
  try {
    const r = await fetch('/api/notes');
    const all = await r.json();
    _posNotesCache = (Array.isArray(all) ? all : []).filter(function(n) {
      return (n.tags || []).some(function(t) { return String(t).toLowerCase() === 'pos'; });
    });
  } catch (e) { _posNotesCache = []; }
  renderPosNotes();
}
function renderPosNotes() {
  var box = document.getElementById('pos-notes-list');
  if (!box) return;
  var sInp = document.getElementById('pos-note-search');
  var q = (sInp ? sInp.value : '').toLowerCase().trim();
  var items = _posNotesCache.filter(function(n) { return !q || String(n.text || '').toLowerCase().includes(q); });
  if (!items.length) {
    box.innerHTML = '<div class="qa-notes-empty">\u041f\u043e\u043a\u0430 \u043d\u0435\u0442 \u0437\u0430\u043c\u0435\u0442\u043e\u043a \u0441 \u0442\u0435\u0433\u043e\u043c POS</div>';
    return;
  }
  box.innerHTML = items.map(function(n) {
    return '<div class="qa-note" onclick="toggleQANote(this)">' +
      '<div class="qa-note-text">' + escHtml(_mdPlain(n.text)) + '</div>' +
      (n.created_at ? '<span class="qa-note-date">' + escHtml(n.created_at) + '</span>' : '') +
      '<div class="qa-note-actions">' +
      '<button class="qa-note-btn qa-note-copy" onclick="event.stopPropagation();copyQANote(this)">\u041a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c</button>' +
      '<button class="qa-note-btn qa-note-del" onclick="event.stopPropagation();delPosNote(' + n.id + ')">\u0423\u0434\u0430\u043b\u0438\u0442\u044c</button></div>' +
      '</div>';
  }).join('');
}
async function posNoteAdd() {
  var text = prompt('\u0422\u0435\u043a\u0441\u0442 \u0437\u0430\u043c\u0435\u0442\u043a\u0438 \u043f\u043e \u0442\u0435\u0440\u043c\u0438\u043d\u0430\u043b\u0430\u043c:');
  if (!text || !text.trim()) return;
  try {
    var r = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text.trim(), tags: ['POS'] })
    });
    var d = await r.json();
    if (d.ok) { loadPosNotes(); }
    else { alert('\u041e\u0448\u0438\u0431\u043a\u0430 \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u0438\u044f'); }
  } catch (e) { alert('\u041e\u0448\u0438\u0431\u043a\u0430 \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u0438\u044f'); }
}
async function delPosNote(id) {
  if (!confirm('\u0423\u0434\u0430\u043b\u0438\u0442\u044c \u0437\u0430\u043c\u0435\u0442\u043a\u0443?')) return;
  try {
    var r = await fetch('/api/notes/' + id, { method: 'DELETE' });
    var d = await r.json();
    if (d.ok) { loadPosNotes(); }
    else { alert(d.error || '\u041e\u0448\u0438\u0431\u043a\u0430'); }
  } catch (e) { alert('\u041e\u0448\u0438\u0431\u043a\u0430 \u0443\u0434\u0430\u043b\u0435\u043d\u0438\u044f'); }
}

function copyQANote(btn) {
  var card = btn.closest('.qa-note');
  var text = card ? card.querySelector('.qa-note-text').innerText : '';
  if (!text) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function() { _qaCopyToast(btn); }).catch(function() { _qaCopyFb(text, btn); });
  } else { _qaCopyFb(text, btn); }
}
function _qaCopyFb(text, btn) {
  var ta = document.createElement('textarea'); ta.value = text;
  ta.style.cssText = 'position:fixed;left:-9999px'; document.body.appendChild(ta);
  ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
  _qaCopyToast(btn);
}
function _qaCopyToast(btn) {
  var old = btn.textContent; btn.textContent = '\u2705'; setTimeout(function() { btn.textContent = old; }, 1200);
}

function _secKey(hd) {
  return 'sec_' + (hd.textContent || '').replace(/[^\wа-яА-ЯёЁ]/g, '').slice(0, 40);
}

function _secApply(hd, collapsed) {
  var sec = hd.parentNode;
  var kids = sec.children;
  for (var i = 0; i < kids.length; i++) {
    if (kids[i] === hd) continue;
    kids[i].style.display = collapsed ? 'none' : '';
  }
  hd.classList.toggle('sec-collapsed', collapsed);
  var mark = hd.querySelector('.sec-mark');
  if (mark) mark.textContent = collapsed ? '\u25b8' : '\u25be';
}

function toggleNotesSec(hd) {
  var collapsed = !hd.classList.contains('sec-collapsed');
  _secApply(hd, collapsed);
  try { localStorage.setItem(_secKey(hd), collapsed ? '1' : '0'); } catch (e) {}
}

function _initCollapsibles() {
  // Все заголовки секций делаем сворачиваемыми, состояние помним
  var hds = document.querySelectorAll('.qa-notes-hd, .pos-hd');
  for (var i = 0; i < hds.length; i++) {
    var hd = hds[i];
    if (hd.dataset.collapsible) continue;
    hd.dataset.collapsible = '1';
    hd.style.cursor = 'pointer';
    if (!hd.querySelector('.sec-mark')) {
      var m = document.createElement('span');
      m.className = 'sec-mark';
      m.textContent = '\u25be';
      hd.insertBefore(m, hd.firstChild);
    }
    hd.addEventListener('click', function (e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
      toggleNotesSec(this);
    });
    var saved = null;
    try { saved = localStorage.getItem(_secKey(hd)); } catch (e) {}
    if (saved === '1') _secApply(hd, true);
  }
}

function toggleQANote(el) {
  // Меняем стиль напрямую: в Telegram WebView -webkit-line-clamp: unset
  // из CSS-класса срабатывает не всегда.
  var open = el.classList.toggle('expanded');
  var t = el.querySelector('.qa-note-text');
  var a = el.querySelector('.qa-note-actions');
  if (t) {
    if (open) {
      t.style.display = 'block';
      t.style.webkitLineClamp = 'unset';
      t.style.overflow = 'visible';
    } else {
      t.style.display = '-webkit-box';
      t.style.webkitLineClamp = '3';
      t.style.overflow = 'hidden';
    }
  }
  if (a) a.style.display = open ? 'flex' : 'none';
}

async function delQANote(id) {
  if (!confirm('\u0423\u0434\u0430\u043b\u0438\u0442\u044c \u0437\u0430\u043c\u0435\u0442\u043a\u0443?')) return;
  try {
    const r = await fetch('/api/notes/' + id, { method: 'DELETE' });
    const d = await r.json();
    if (d.ok) { loadQANotes(); }
    else { alert(d.error || 'Ошибка'); }
  } catch (e) { alert('Ошибка удаления'); }
}


Object.assign(window, {renderHelp,_copyCmd,_toggleHelpSec,qaAsk,qaCacheClear,renderQANotes,qaNoteAdd,toggleQANote,copyQANote,delQANote,loadPosNotes,renderPosNotes,posNoteAdd,delPosNote});
window.NPLazyModules.register('reference', {help:loadHelp,qa:loadQA});
})();

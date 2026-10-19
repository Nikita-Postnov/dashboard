// ─────── DEVTAB v1: «🛠 Разработка» — 🚀 выкатки и git, 🧰 инструменты, 📚 конспекты ───────
(function () {
  var SEC_KEY = 'dev_sec_v1', LAST_KEY = 'dev_last_v1';
  var timer = null, lastStatus = null, opsHtml = null, opsRequest = 0;
  function $(id) { return document.getElementById(id); }
  function esc(t) { return escHtml(String(t == null ? '' : t)); }
  function copy(t) { if (typeof copyNoteText === 'function') copyNoteText(String(t)); }
  window._devCopy = function (el) { copy(el.getAttribute('data-c') != null ? el.getAttribute('data-c') : el.textContent); };
  function ago(ts, now) {
    if (!ts) return '—';
    now = now || Date.now() / 1000;
    var s = Math.max(0, Math.round(now - ts));
    if (s < 60) return 'только что';
    if (s < 3600) return Math.floor(s / 60) + ' мин назад';
    var d = new Date(ts * 1000), t = new Date(now * 1000);
    var hm = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    if (d.toDateString() === t.toDateString()) return 'сегодня ' + hm;
    var y = new Date(t); y.setDate(t.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return 'вчера ' + hm;
    return ('0' + d.getDate()).slice(-2) + '.' + ('0' + (d.getMonth() + 1)).slice(-2) + ' ' + hm;
  }

  window.loadDev = function () {
    var box = $('dev-list'); if (!box) return;
    if (!box.dataset.built) {
      box.innerHTML = '<div class="dev-secs">'
        + '<button data-s="ops" onclick="devSec(\'ops\')">🚀 Выкатки и git</button>'
        + '<button data-s="tools" onclick="devSec(\'tools\')">🧰 Инструменты</button>'
        + '<button data-s="learn" onclick="devSec(\'learn\')">📚 Конспекты</button></div>'
        + '<div id="dev-ops"></div><div id="dev-tools" style="display:none"></div><div id="dev-learn" style="display:none"></div>';
      box.dataset.built = '1';
    }
    var s = 'ops'; try { s = localStorage.getItem(SEC_KEY) || 'ops'; } catch (e) {}
    devSec(s);
  };
  window.devSec = function (s) {
    if (['ops', 'tools', 'learn'].indexOf(s) < 0) s = 'ops';
    try { localStorage.setItem(SEC_KEY, s); } catch (e) {}
    document.querySelectorAll('.dev-secs button').forEach(function (b) { b.classList.toggle('on', b.dataset.s === s); });
    ['ops', 'tools', 'learn'].forEach(function (k) { var e = $('dev-' + k); if (e) e.style.display = k === s ? '' : 'none'; });
    if (s === 'ops') devLoadOps();
    else if (s === 'tools') _devBuildTools();
    else _devBuildLearn();
  };

  // ── 🚀 Выкатки, git, тесты ──
  var ST = { ok: ['✅', 'выкачено и запушено', 'ok'], warn: ['⚠️', 'выкачено, но gitpush что-то пропустил', 'warn'],
             rollback: ['↩️', 'откат — ничего не изменилось', 'bad'], blocked: ['⛔', 'файлы правились вручную — не ставилось', 'bad'],
             fail: ['❌', 'gitpush с ошибкой', 'bad'], checked: ['✅', 'проверено, без пуша', 'ok'],
             running: ['⏳', 'идёт сейчас', 'run'], waiting: ['🕓', 'ждёт, пока закончится другой деплой', 'run'],
             empty: ['…', 'лог пустой', ''], unknown: ['❔', 'не закончился (оборвался?)', 'warn'] };
  window.devLoadOps = async function (quiet) {
    var el = $('dev-ops'); if (!el) return;
    var ticket = ++opsRequest;
    if (!quiet && !lastStatus) el.innerHTML = '<div class="loading">Загрузка…</div>';
    try {
      var r = await fetch('/api/dev/status'); var d = await r.json();
      if (ticket !== opsRequest || !el.isConnected) return;
      if (!d || !d.ok) throw new Error('bad');
      lastStatus = d;
      var nextHtml = _devOpsHtml(d);
      if (nextHtml !== opsHtml || !el.querySelector('.sys-sec')) {
        //НП: Сохраняем развёрнутые репозитории при живом обновлении статуса.
        var expanded = new Set(Array.from(el.querySelectorAll('details.dev-repo[open]'), function (node) { return node.dataset.repo; }));
        el.innerHTML = nextHtml;
        el.querySelectorAll('details.dev-repo').forEach(function (node) { if (expanded.has(node.dataset.repo)) node.open = true; });
        opsHtml = nextHtml;
      }
    } catch (e) { if (ticket !== opsRequest) return; if (!lastStatus) el.innerHTML = '<div class="empty">Не загрузилось</div>'; }
    clearTimeout(timer);
    var busy = lastStatus && (lastStatus.deploys.some(function (x) { return x.status === 'running' || x.status === 'waiting'; })
      || lastStatus.tests.some(function (t) { return t.running; }));
    if (busy) timer = setTimeout(function () {
      if (typeof currentTab !== 'undefined' && currentTab === 'dev' && $('dev-ops').style.display !== 'none' && !document.hidden) devLoadOps(true);
    }, 8000);
  };
  function _devOpsHtml(d) {
    var h = '', now = d.now;
    var act = d.deploys.filter(function (x) { return x.status === 'running' || x.status === 'waiting'; });
    if (act.length) {      // DEVBANNER v1: по-человечески — что идёт, что ждёт, что делать
      var nm = function (x) { return '«' + esc(x.name.replace(/^deploy_/, '')) + '»'; };
      var run = act.filter(function (x) { return x.status === 'running'; }), wait = act.filter(function (x) { return x.status === 'waiting'; });
      h += '<div class="dev-banner">'
        + (run.length ? '⏳ ' + (run.length > 1 ? 'Идут выкатки ' : 'Идёт выкатка ') + run.map(nm).join(', ') : '')
        + (wait.length ? (run.length ? ', 🕓 в очереди ' : '🕓 В очереди ') + wait.map(nm).join(', ') : '')
        + '</div>';      // DEVBANNER v3: только что идёт — без указаний
    }
    // выкатки
    var done = d.deploys.filter(function (x) { return x.status !== 'running' && x.status !== 'waiting'; }).length;
    h += '<div class="sys-sec"><div class="sys-hd">🚀 Выкатки <span class="dev-hint">логи /tmp/deploy_*.log</span>'
      + (done > 1 ? '<button class="sys-btn dev-fetch" onclick="devForget(null,this)">🧹 Убрать завершённые</button>' : '') + '</div>';
    if (!d.deploys.length) h += '<div class="dev-empty">Логов выкаток нет (они в /tmp — после перезагрузки сервера пропадают).</div>';
    d.deploys.forEach(function (x) {
      var s = ST[x.status] || ST.unknown;
      h += '<div class="dev-dep ' + s[2] + '" onclick="devLog(\'' + esc(x.name) + '\')">'
        + '<div class="dev-dep-top"><span class="dev-dep-ic">' + s[0] + '</span><b>' + esc(x.name.replace(/^deploy_/, '')) + '</b>'
        + (x.total ? '<span class="dev-pill">' + esc(x.total) + '</span>' : '')
        + '<span class="dev-time">' + esc(ago(x.mtime, now)) + '</span>'
        + (x.status === 'running' || x.status === 'waiting' ? ''
           : '<button class="dev-x" title="Убрать из списка" data-n="' + esc(x.name) + '" onclick="event.stopPropagation();devForget(this.dataset.n,this)">✕</button>')
        + '</div>'
        + '<div class="dev-dep-sub">' + esc(s[1]) + '</div>'
        + (x.failed_steps.length ? '<div class="dev-dep-err">❌ ' + x.failed_steps.map(esc).join('<br>❌ ') + '</div>' : '')
        + (x.skipped.length ? '<div class="dev-dep-err">' + x.skipped.map(esc).join('<br>') + '</div>' : '')
        + '</div>';
    });
    h += '</div>';
    // тесты
    var TN = { telegram_bot: '🤖 Бот (Telegram)', dashboard: '🖥 MiniApp', vk_bot: '🟦 VK-бот' };
    h += '<div class="sys-sec"><div class="sys-hd">🧪 Тесты</div>';
    d.tests.forEach(function (t) {
      var res = t.running ? '<span class="dev-run">⏳ идут…</span>'
        : t.summary ? '<span class="' + (t.rc === 0 ? 'dev-ok' : 'dev-bad') + '">' + (t.rc === 0 ? '✅ ' : '❌ ') + esc(t.summary) + '</span>'
        : (t.ts ? '<span class="dev-bad">оборвались — смотри лог</span>' : '<span class="dev-hint">ещё не запускались</span>');
      h += '<div class="dev-test"><div class="dev-test-top"><b>' + esc(TN[t.key] || t.key) + '</b>'
        + (t.ts ? '<span class="dev-time">' + esc(ago(t.ts, now)) + '</span>' : '') + '</div>'
        + '<div class="dev-test-res">' + res
        + (t.running && t.progress ? ' · ' + esc(t.progress) : '')
        + '</div>'
        + (t.failed.length && !t.running ? '<div class="dev-dep-err">' + t.failed.slice(0, 8).map(esc).join('<br>') + (t.failed.length > 8 ? '<br>… ещё ' + (t.failed.length - 8) : '') + '</div>' : '')
        + '<div class="dev-row-btns"><button class="sys-btn" ' + (t.running ? 'disabled' : '') + ' onclick="devTests(\'' + t.key + '\')">▶ Прогнать</button>'
        + (t.key === 'dashboard' ? '<button class="sys-btn" ' + (t.running ? 'disabled' : '') + ' onclick="devTests(\'dashboard\',\'fast\')">⚡ Быстрая</button>' : '')
        + (t.ts ? '<button class="sys-btn" onclick="devLog(\'dev_tests_' + t.key + '\')">📄 Лог</button>' : '') + '</div></div>';
    });
    h += '</div>';
    // репозитории
    h += '<div class="sys-sec"><div class="sys-hd">🌿 Репозитории <button class="sys-btn dev-fetch" onclick="devFetch(this)">⟳ Сверить с GitHub</button></div>';
    d.repos.forEach(function (r) {
      if (!r.ok) { h += '<div class="dev-repo"><b>' + esc(r.name) + '</b> <span class="dev-hint">нет на сервере</span></div>'; return; }
      var flags = [];
      if (r.dirty_count) flags.push('<span class="dev-pill warn">✎ ' + r.dirty_count + ' не в git</span>');
      if (r.ahead) flags.push('<span class="dev-pill warn">↑ ' + r.ahead + ' не запушено</span>');
      if (r.behind) flags.push('<span class="dev-pill warn">↓ ' + r.behind + ' на GitHub новее</span>');
      if (!flags.length) flags.push('<span class="dev-pill ok">✓ как на GitHub</span>');
      var c0 = r.commits[0];
      h += '<details class="dev-repo" data-repo="' + esc(r.name) + '"><summary><b>' + esc(r.name) + '</b>'
        + (r.branch && r.branch !== 'master' ? ' <span class="dev-pill warn">ветка ' + esc(r.branch) + '</span>' : '')
        + ' ' + flags.join(' ')
        + (c0 ? '<div class="dev-last">' + esc(c0.subject) + ' · ' + esc(ago(c0.ts, now)) + '</div>' : '') + '</summary>'
        + '<div class="dev-commits">' + r.commits.map(function (c) {
            return '<div class="dev-commit"><code data-c="' + esc(c.hash) + '" onclick="_devCopy(this)">' + esc(c.hash) + '</code> '
              + esc(c.subject) + ' <span class="dev-time">' + esc(ago(c.ts, now)) + '</span></div>';
          }).join('')
        + (r.dirty.length ? '<div class="dev-dirty"><div class="dev-hint">Изменено на сервере, не в git:</div>' + r.dirty.map(function (f) { return '<code>' + esc(f) + '</code>'; }).join(' ')
          + (r.dirty_count > r.dirty.length ? ' …' : '') + '</div>' : '')
        + '<div class="dev-hint">С GitHub сверялось: ' + esc(r.fetched ? ago(r.fetched, now) : 'никогда') + '</div></div></details>';
    });
    h += '</div>';
    h += '<div class="dev-row-btns" style="margin:4px 0 14px;"><button class="sys-btn" onclick="devLoadOps()">↻ Обновить</button></div>';
    return h;
  }
  // DEVLIVE v1: лог дописывается вживую, пока выкатка/тесты идут; к концу прокручивает, только если ты внизу
  window.devLog = function (name) {
    var ov = document.createElement('div');
    ov.className = 'dev-log-ov';
    ov.innerHTML = '<div class="dev-log"><div class="dev-log-hd"><b>' + esc(name) + '</b><span class="dev-live"></span>'
      + '<button onclick="_devCopy(this.parentNode.parentNode.querySelector(\'pre\'))">⎘</button>'
      + '<button onclick="this.closest(\'.dev-log-ov\').remove()">✕</button></div><pre>Загрузка…</pre></div>';
    ov.addEventListener('click', function (e) { if (e.target === ov) ov.remove(); });
    document.body.appendChild(ov);
    var pre = ov.querySelector('pre'), live = ov.querySelector('.dev-live'), size = -1, first = true, wasLive = false;
    async function tick() {
      if (!document.body.contains(ov)) return;                       // окно закрыли — больше не спрашиваем
      var atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 40;
      try {
        var r = await fetch('/api/dev/log?name=' + encodeURIComponent(name) + '&after=' + size); var d = await r.json();
        if (!d.ok) { if (first) pre.textContent = d.error || 'Ошибка'; return; }
        if (d.reset) pre.textContent = (d.cut ? '… (начало обрезано)\n' : '') + d.text;
        else if (d.text) pre.textContent += d.text;
        size = d.size;
        if ((first || atEnd) && (d.reset || d.text)) pre.scrollTop = pre.scrollHeight;
        first = false;
        if (d.running) { wasLive = true; live.textContent = '● идёт'; live.className = 'dev-live on'; setTimeout(tick, 1500); }
        else { live.textContent = wasLive ? '✓ закончилась' : ''; live.className = 'dev-live'; if (wasLive) devLoadOps(true); }
      } catch (e) {
        if (first) pre.textContent = 'Не загрузилось';
        setTimeout(tick, 4000);                                       // связь мигнула (рестарт MiniApp) — пробуем ещё
      }
    }
    tick();
  };
  // DEVHIDE v1: убрать выкатку из списка (лог удаляется); null — все завершённые
  window.devForget = async function (name, btn) {
    if (!confirm(name ? 'Убрать «' + name.replace(/^deploy_/, '') + '» из списка? Её лог удалится.'
                      : 'Убрать из списка все завершённые выкатки? Их логи удалятся.')) return;
    if (btn) btn.disabled = true;
    try {
      var r = await fetch('/api/dev/forget', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(name ? { name: name } : { all: true }) });
      var d = await r.json();
      toast(d.ok ? (name ? 'Убрано' : 'Убрано: ' + d.removed.length) : (d.error || 'Не вышло'));
    } catch (e) { toast('Нет связи'); }
    devLoadOps(true);
  };
  window.devTests = async function (key, mode) {
    try {
      var r = await fetch('/api/dev/tests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repo: key, mode: mode || 'full' }) });
      var d = await r.json();
      toast(d.ok ? '▶ Проверка запущена. Прогресс — в журнале' : (d.error || 'Ошибка'));
    } catch (e) { toast('Ошибка'); }
    setTimeout(function () { devLoadOps(true); }, 1500);
  };
  window.devFetch = async function (btn) {
    btn.disabled = true; btn.textContent = '⟳ Сверяю…';
    try {
      var r = await fetch('/api/dev/fetch', { method: 'POST' }); var d = await r.json();
      var bad = Object.keys(d.result || {}).filter(function (k) { return d.result[k] !== 'ok' && d.result[k] !== 'skip'; });
      toast(bad.length ? 'Не сверилось: ' + bad.map(function (k) { return k + ' (' + d.result[k] + ')'; }).join(', ') : '✅ Сверено с GitHub');
    } catch (e) { toast('Ошибка'); }
    devLoadOps(true);
  };

  // ── 🧰 Инструменты (всё считается на телефоне, на сервер ничего не уходит) ──
  var TOOLS = [
    ['json', '{ } JSON', 'Красиво / в строку / проверить — с местом ошибки'],
    ['re', '.* Regex', 'Совпадения и группы прямо в тексте'],
    ['enc', '⇄ Base64 / URL', 'Кодировать и раскодировать (кириллица тоже)'],
    ['jwt', '🔑 JWT', 'Что внутри токена, когда истекает'],
    ['ts', '🕒 Unix-время', 'Число ↔ дата, по Москве и UTC'],
    ['hash', '# Хеши', 'MD5, SHA-1, SHA-256, SHA-512'],
    ['cron', '⏰ Cron', 'Что значит строка и ближайшие запуски'],
    ['uuid', '🎲 UUID и токены', 'UUID v4, случайный hex']
  ];
  // DEVPOLISH v1: что это и зачем — внутри каждого инструмента, плюс пример одной кнопкой
  var ABOUT = {
    json: '<b>JSON</b> — текстовый формат данных: так отвечают API и хранятся настройки. Вставить JSON — сделаю его читаемым с отступами, сожму в одну строку или покажу, где ошибка (строка, символ и что не так).',
    re: '<b>Регулярное выражение</b> — шаблон для поиска в тексте: даты, телефоны, email, номера заказов. Вверху шаблон, справа флаги, ниже текст — совпадения подсветятся, а то, что в скобках, покажется отдельно ($1, $2 или по имени).<br>Флаги: <code>g</code> — все совпадения, <code>i</code> — без учёта регистра, <code>m</code> — ^ и $ на каждой строке.',
    enc: '<b>Base64</b> — запись любых данных латиницей и цифрами: вложения в письмах, картинки в <code>data:</code>, части токенов. <b>URL-кодирование</b> — как кириллица, пробелы и спецсимволы выглядят в адресе (<code>%D0%9F…</code>).<br>«→ Base64» и «→ URL» кодируют, «Base64 →» и «URL →» раскодируют.',
    jwt: '<b>JWT</b> — токен входа в API: три части через точку — заголовок, данные (кто, роли, когда выдан и до какого истекает) и подпись. Вставить токен — покажу, что внутри и сколько ему осталось жить. Подпись не проверяется — для этого нужен секрет сервера.',
    ts: '<b>Unix-время</b> — число секунд с 1 января 1970 года (UTC); так время хранят базы, логи и API. 13 цифр — это миллисекунды (так считает JavaScript). Вставить число — покажу дату по Москве и UTC; или выбрать дату ниже — получишь число.',
    hash: '<b>Хеш</b> — короткий «отпечаток» текста: тот же текст всегда даёт тот же хеш, а по хешу текст не восстановить. Нужен, чтобы сверить файлы и строки (контрольные суммы), найти дубли. MD5 и SHA-1 устарели для паролей и подписей — там берут SHA-256 и выше.',
    cron: '<b>Cron</b> — расписание запуска задач на сервере: 5 полей через пробел — <code>минута час день_месяца месяц день_недели</code>.<br><code>*</code> — любое, <code>*/15</code> — каждые 15, <code>1-5</code> — диапазон (пн–пт), <code>9,18</code> — список; воскресенье — 0 или 7. Покажу словами, когда сработает, и 5 ближайших запусков.',
    uuid: '<b>UUID</b> — уникальный идентификатор из 36 символов: его можно создать где угодно, не проверяя, что такой уже есть, — для id записей, файлов, запросов. <b>Случайный hex</b> — для токенов, ключей и секретов (32 байта = 256 бит).'
  };
  window.devExample = function (k) {
    var set = function (id, v) { var e = $(id); if (e) e.value = v; };
    if (k === 'json') { set('dj-in', '{"user":{"id":7,"name":"Никита","roles":["admin","qa"]},"active":true,"limits":null}'); devJson(2); }
    else if (k === 're') { set('dr-p', '(?<год>\\d{4})-(\\d{2})-(\\d{2})'); set('dr-f', 'g'); set('dr-t', 'Релиз 2026-10-07, хотфикс 2026-10-09; «в 2026-м» — не дата.'); devRe(); }
    else if (k === 'enc') { set('de-in', 'Привет, мир! https://ya.ru/?q=тест'); devEnc('b64e'); }
    else if (k === 'jwt') {
      var now = Math.floor(Date.now() / 1000), part = function (o) { return _devB64.e(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'); };
      set('dw-in', part({ alg: 'HS256', typ: 'JWT' }) + '.' + part({ sub: '507121583', name: 'Никита', role: 'admin', iat: now - 600, exp: now + 3000 }) + '.пример-подписи');
      devJwt();
    }
    else if (k === 'ts') { set('dt-in', '1700000000'); devTs(); }
    else if (k === 'hash') { set('dh-in', 'пароль123'); devHash(); }
    else if (k === 'cron') { set('dc-in', '*/15 9-18 * * 1-5'); devCron(); }
    else if (k === 'uuid') { devUuid(3); }
  };
  function inp(id, ph, extra) { return '<input id="' + id + '" class="dev-in" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="' + esc(ph) + '"' + (extra || '') + '>'; }
  function ta(id, ph, rows) { return '<textarea id="' + id + '" class="dev-in dev-ta" rows="' + (rows || 4) + '" autocapitalize="off" spellcheck="false" placeholder="' + esc(ph) + '"></textarea>'; }
  function btn(t, fn) { return '<button class="sys-btn" onclick="' + fn + '">' + t + '</button>'; }
  function _devBuildTools() {
    var el = $('dev-tools'); if (!el || el.dataset.built) return;
    var B = {
      json: ta('dj-in', '{"a": 1, "b": [1, 2]}', 5) + '<div class="dev-row-btns">' + btn('✨ Красиво', 'devJson(2)') + btn('→ В строку', 'devJson(0)') + btn('✓ Проверить', 'devJson(-1)') + '</div><div id="dj-out"></div>',
      re: '<div class="dev-row">' + inp('dr-p', '\\d+', ' oninput="devRe()"') + inp('dr-f', 'gi', ' value="g" style="width:60px;flex:none" oninput="devRe()"') + '</div>'
        + ta('dr-t', 'Текст для проверки', 4).replace('<textarea', '<textarea oninput="devRe()"') + '<div id="dr-out"></div>',
      enc: ta('de-in', 'Текст или закодированная строка', 3) + '<div class="dev-row-btns">' + btn('→ Base64', "devEnc('b64e')") + btn('Base64 →', "devEnc('b64d')")
        + btn('→ URL', "devEnc('urle')") + btn('URL →', "devEnc('urld')") + '</div><div id="de-out"></div>',
      jwt: ta('dw-in', 'eyJhbGciOi…', 3).replace('<textarea', '<textarea oninput="devJwt()"') + '<div id="dw-out"></div>',
      ts: '<div class="dev-row">' + inp('dt-in', '1700000000 или 1700000000000', ' inputmode="numeric" oninput="devTs()"') + btn('Сейчас', 'devTsNow()') + '</div><div id="dt-out"></div>'
        + '<div class="dev-hint" style="margin-top:8px">Дата → число:</div><div class="dev-row"><input id="dt-dt" type="datetime-local" class="dev-in" oninput="devTsBack()"></div><div id="dt-back"></div>',
      hash: ta('dh-in', 'Текст', 3).replace('<textarea', '<textarea oninput="devHash()"') + '<div id="dh-out"></div>',
      cron: '<div class="dev-row">' + inp('dc-in', '*/15 9-18 * * 1-5', ' oninput="devCron()"') + '</div>'
        + '<div class="dev-chips">' + ['0 9 * * *', '*/5 * * * *', '0 9 * * 1-5', '30 3 1 * *', '0 0 * * 0'].map(function (c) { return '<button onclick="$dcSet(this)">' + c + '</button>'; }).join('') + '</div><div id="dc-out"></div>',
      uuid: '<div class="dev-row-btns">' + btn('UUID ×1', 'devUuid(1)') + btn('UUID ×5', 'devUuid(5)') + btn('hex 16 байт', 'devHex(16)') + btn('hex 32 байта', 'devHex(32)') + '</div><div id="du-out"></div>'
    };
    var h = '<div class="dev-hint" style="margin:2px 2px 8px">Всё считается на телефоне — на сервер ничего не уходит. Тап по результату — скопировать.</div>';
    TOOLS.forEach(function (t) {
      h += '<details class="dev-tool" data-t="' + t[0] + '"><summary><b>' + esc(t[1]) + '</b><span class="dev-hint">' + esc(t[2]) + '</span></summary><div class="dev-tool-body">'
        + '<div class="dev-about">' + ABOUT[t[0]] + '</div>'
        + '<button class="dev-ex" onclick="devExample(\'' + t[0] + '\')">📋 Показать на примере</button>'
        + B[t[0]] + '</div></details>';
    });
    el.innerHTML = h;
    el.dataset.built = '1';
    try {
      var open = JSON.parse(localStorage.getItem('dev_tools_open_v1') || '[]');
      el.querySelectorAll('.dev-tool').forEach(function (d) { if (open.indexOf(d.dataset.t) >= 0) d.open = true; });
    } catch (e) {}
    el.querySelectorAll('.dev-tool').forEach(function (d) {
      d.addEventListener('toggle', function () {
        try { localStorage.setItem('dev_tools_open_v1', JSON.stringify(Array.prototype.filter.call(el.querySelectorAll('.dev-tool'), function (x) { return x.open; }).map(function (x) { return x.dataset.t; }))); } catch (e) {}
      });
    });
  }
  function out(id, html) { var e = $(id); if (e) e.innerHTML = html; }
  function res(text, label) {
    return '<div class="dev-res" onclick="_devCopy(this.querySelector(\'.dev-res-v\'))">' + (label ? '<div class="dev-res-l">' + esc(label) + '</div>' : '')
      + '<pre class="dev-res-v">' + esc(text) + '</pre></div>';
  }
  function errBox(t) { return '<div class="dev-err">' + esc(t) + '</div>'; }
  window._devRes = res;

  // JSON
  // свой разбор только ради места ошибки: новые браузеры позицию в сообщении не пишут
  window._devJsonLocate = function (src) {
    var i = 0, n = src.length;
    function fail(msg) { throw { pos: i, msg: msg }; }
    function ws() { while (i < n && ' \t\n\r'.indexOf(src[i]) >= 0) i++; }
    function str() {
      i++;
      while (i < n) {
        var c = src[i];
        if (c === '"') { i++; return; }
        if (c === '\\') { i++; if (i < n && 'bfnrt"\\/'.indexOf(src[i]) >= 0) { i++; continue; }
          if (src[i] === 'u' && /^[0-9a-fA-F]{4}$/.test(src.substr(i + 1, 4))) { i += 5; continue; } fail('неверная escape-последовательность'); }
        if (c < ' ') fail(c === '\n' ? 'строка не закрыта кавычкой' : 'управляющий символ в строке');
        i++;
      }
      fail('строка не закрыта кавычкой');
    }
    function val() {
      ws();
      if (i >= n) fail('ожидалось значение, а текст кончился');
      var c = src[i], m;
      if (c === '{') {
        i++; ws(); if (src[i] === '}') { i++; return; }
        for (;;) {
          ws(); if (src[i] === '}') fail('лишняя запятая перед }');
          if (src[i] !== '"') fail(src[i] === "'" ? 'ключ в одинарных кавычках — нужны двойные' : 'ожидался ключ в "кавычках"');
          str(); ws(); if (src[i] !== ':') fail('ожидалось : после ключа'); i++; val(); ws();
          if (src[i] === ',') { i++; continue; } if (src[i] === '}') { i++; return; } fail('ожидалась , или }');
        }
      }
      if (c === '[') {
        i++; ws(); if (src[i] === ']') { i++; return; }
        for (;;) {
          ws(); if (src[i] === ']') fail('лишняя запятая перед ]');
          val(); ws(); if (src[i] === ',') { i++; continue; } if (src[i] === ']') { i++; return; } fail('ожидалась , или ]');
        }
      }
      if (c === '"') return str();
      if (c === "'") fail('одинарные кавычки — в JSON нужны двойные');
      if ((m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(src.slice(i))) && m[0] && m[0] !== '-') { i += m[0].length; return; }
      if ((m = /^(true|false|null)\b/.exec(src.slice(i)))) { i += m[0].length; return; }
      fail('неожиданный символ «' + c + '»');
    }
    try { val(); ws(); if (i < n) fail('лишний текст после JSON'); } catch (e) { if (e && e.pos != null) return e; throw e; }
    return null;
  };
  window._devJsonErr = function (src, e) {
    var m = String(e && e.message || e), pos = null, mm, loc = null;
    try { loc = _devJsonLocate(src); } catch (x) {}
    if (loc) { pos = loc.pos; m = loc.msg; }
    else if ((mm = m.match(/line (\d+) column (\d+)/))) return { msg: m, line: +mm[1], col: +mm[2] };
    else if ((mm = m.match(/position (\d+)/))) pos = +mm[1];
    if (pos == null) return { msg: m };
    var before = src.slice(0, pos), line = before.split('\n').length, col = pos - before.lastIndexOf('\n');
    return { msg: m, line: line, col: col };
  };
  window.devJson = function (indent) {
    var s = $('dj-in').value;
    if (!s.trim()) { out('dj-out', ''); return; }
    try {
      var v = JSON.parse(s);
      if (indent < 0) { out('dj-out', '<div class="dev-ok" style="margin-top:8px">✅ Корректный JSON · ' + (Array.isArray(v) ? 'массив, элементов: ' + v.length : v && typeof v === 'object' ? 'объект, ключей: ' + Object.keys(v).length : typeof v) + '</div>'); return; }
      out('dj-out', res(indent ? JSON.stringify(v, null, indent) : JSON.stringify(v)));
    } catch (e) {
      var er = _devJsonErr(s, e), line = er.line ? s.split('\n')[er.line - 1] : '';
      out('dj-out', errBox('❌ Ошибка' + (er.line ? ' в строке ' + er.line + ', символ ' + er.col : '') + ': ' + er.msg)
        + (er.line ? '<pre class="dev-res-v dev-errline">' + esc(line) + '\n' + ' '.repeat(Math.max(0, er.col - 1)) + '^</pre>' : ''));
    }
  };
  // Regex
  window.devRe = function () {
    var p = $('dr-p').value, f = $('dr-f').value.replace(/[^dgimsuy]/g, ''), t = $('dr-t').value.slice(0, 20000);
    if (!p) { out('dr-out', ''); return; }
    var rx;
    try { rx = new RegExp(p, f.indexOf('g') < 0 ? f + 'g' : f); } catch (e) { out('dr-out', errBox('❌ ' + e.message)); return; }
    var ms = [], m, guard = 0;
    while ((m = rx.exec(t)) && guard++ < 500) { ms.push(m); if (m[0] === '') rx.lastIndex++; if (f.indexOf('g') < 0) break; }
    if (!t) { out('dr-out', '<div class="dev-ok" style="margin-top:8px">✅ Выражение корректное</div>'); return; }
    var hl = '', last = 0;
    ms.forEach(function (x) { hl += esc(t.slice(last, x.index)) + '<mark>' + esc(x[0]) + '</mark>'; last = x.index + x[0].length; });
    hl += esc(t.slice(last));
    var list = ms.slice(0, 50).map(function (x, i) {
      var g = x.slice(1).map(function (v, j) { return '<span class="dev-hint">$' + (j + 1) + '</span>=' + (v === undefined ? '<i>—</i>' : '<code>' + esc(v) + '</code>'); });
      if (x.groups) Object.keys(x.groups).forEach(function (k) { g.push('<span class="dev-hint">' + esc(k) + '</span>=<code>' + esc(x.groups[k] == null ? '—' : x.groups[k]) + '</code>'); });
      return '<div class="dev-commit">' + (i + 1) + '. <code data-c="' + esc(x[0]) + '" onclick="_devCopy(this)">' + esc(x[0]) + '</code> <span class="dev-hint">@' + x.index + '</span> ' + g.join(' ') + '</div>';
    }).join('');
    out('dr-out', '<div class="' + (ms.length ? 'dev-ok' : 'dev-hint') + '" style="margin-top:8px">' + (ms.length ? 'Совпадений: ' + ms.length + (guard > 500 ? '+' : '') : 'Совпадений нет') + '</div>'
      + (ms.length ? '<pre class="dev-res-v dev-hl">' + hl + '</pre>' + list : ''));
  };
  // Base64 / URL
  function b64e(s) { var b = new TextEncoder().encode(s), x = ''; for (var i = 0; i < b.length; i++) x += String.fromCharCode(b[i]); return btoa(x); }
  function b64d(s) {
    s = s.trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var x = atob(s), b = new Uint8Array(x.length);
    for (var i = 0; i < x.length; i++) b[i] = x.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: false }).decode(b);
  }
  window._devB64 = { e: b64e, d: b64d };
  window.devEnc = function (m) {
    var s = $('de-in').value;
    try {
      var r = m === 'b64e' ? b64e(s) : m === 'b64d' ? b64d(s) : m === 'urle' ? encodeURIComponent(s) : decodeURIComponent(s.replace(/\+/g, ' '));
      out('de-out', res(r));
    } catch (e) { out('de-out', errBox('❌ Не получилось: ' + (m === 'b64d' ? 'это не Base64' : m === 'urld' ? 'битая %-последовательность' : e.message))); }
  };
  // JWT
  window.devJwt = function () {
    var s = $('dw-in').value.trim().replace(/^Bearer\s+/i, '');
    if (!s) { out('dw-out', ''); return; }
    var p = s.split('.');
    if (p.length < 2) { out('dw-out', errBox('❌ В JWT три части через точку')); return; }
    try {
      var hd = JSON.parse(b64d(p[0])), pl = JSON.parse(b64d(p[1])), now = Date.now() / 1000, h = '';
      ['exp', 'iat', 'nbf'].forEach(function (k) {
        if (typeof pl[k] !== 'number') return;
        var lbl = { exp: 'Истекает', iat: 'Выдан', nbf: 'Действует с' }[k], d = new Date(pl[k] * 1000);
        var rel = k === 'exp' ? (pl[k] < now ? '<span class="dev-bad">истёк ' + _devRel(now - pl[k]) + ' назад</span>' : '<span class="dev-ok">ещё ' + _devRel(pl[k] - now) + '</span>') : '';
        h += '<div class="dev-commit"><b>' + lbl + ':</b> ' + esc(_devFmt(d, false)) + ' ' + rel + '</div>';
      });
      out('dw-out', h + res(JSON.stringify(hd, null, 2), 'Заголовок') + res(JSON.stringify(pl, null, 2), 'Данные')
        + '<div class="dev-hint">Подпись не проверяется — для этого нужен секрет.</div>');
    } catch (e) { out('dw-out', errBox('❌ Не JWT: части не раскодировались в JSON')); }
  };
  // время
  function pad(n) { return ('0' + n).slice(-2); }
  window._devFmt = function (d, utc) {
    if (utc) return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()) + ' UTC';
    try {
      return d.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' МСК';
    } catch (e) { return d.toString(); }
  };
  window._devRel = function (s) {
    s = Math.abs(Math.round(s));
    if (s < 60) return s + ' с';
    if (s < 3600) return Math.floor(s / 60) + ' мин';
    if (s < 86400) return Math.floor(s / 3600) + ' ч ' + Math.floor(s % 3600 / 60) + ' мин';
    var d = Math.floor(s / 86400);
    return d < 365 ? d + ' дн' : (d / 365).toFixed(1) + ' г';
  };
  window.devTs = function () {
    var v = $('dt-in').value.trim();
    if (!/^-?\d{1,16}(\.\d+)?$/.test(v)) { out('dt-out', v ? errBox('❌ Нужно число') : ''); return; }
    var n = +v, ms = Math.abs(n) >= 1e11 ? n : n * 1000, d = new Date(ms), now = Date.now();
    out('dt-out', '<div class="dev-hint" style="margin-top:6px">' + (Math.abs(n) >= 1e11 ? 'миллисекунды' : 'секунды') + '</div>'
      + res(_devFmt(d, false)) + res(_devFmt(d, true)) + res(d.toISOString())
      + '<div class="dev-hint">' + (ms < now ? _devRel((now - ms) / 1000) + ' назад' : 'через ' + _devRel((ms - now) / 1000)) + '</div>');
  };
  window.devTsNow = function () { $('dt-in').value = Math.floor(Date.now() / 1000); devTs(); };
  window.devTsBack = function () {
    var v = $('dt-dt').value; if (!v) { out('dt-back', ''); return; }
    var d = new Date(v);
    out('dt-back', res(String(Math.floor(d.getTime() / 1000)), 'секунды (время телефона)') + res(String(d.getTime()), 'миллисекунды'));
  };
  // хеши
  window._devMd5 = function (str) {
    var b = new TextEncoder().encode(str), n = b.length, words = new Array(((n + 8) >> 6) + 1 << 4).fill(0), i;
    for (i = 0; i < n; i++) words[i >> 2] |= b[i] << (i % 4 * 8);
    words[n >> 2] |= 0x80 << (n % 4 * 8); words[words.length - 2] = n * 8;
    var a = 1732584193, bb = -271733879, c = -1732584194, d = 271733878;
    var S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21], K = [];
    for (i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
    function rol(x, c) { return (x << c) | (x >>> (32 - c)); }
    for (var o = 0; o < words.length; o += 16) {
      var A = a, B = bb, C = c, D = d;
      for (i = 0; i < 64; i++) {
        var F, g, r = i >> 4;
        if (r === 0) { F = (B & C) | (~B & D); g = i; }
        else if (r === 1) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (r === 2) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        var t = D; D = C; C = B;
        B = (B + rol((A + F + K[i] + words[o + g]) | 0, S[r * 4 + i % 4])) | 0; A = t;
      }
      a = (a + A) | 0; bb = (bb + B) | 0; c = (c + C) | 0; d = (d + D) | 0;
    }
    return [a, bb, c, d].map(function (x) { var s = ''; for (var j = 0; j < 4; j++) s += ('0' + ((x >>> (j * 8)) & 255).toString(16)).slice(-2); return s; }).join('');
  };
  window.devHash = async function () {
    var s = $('dh-in').value, h = res(_devMd5(s), 'MD5');
    if (window.crypto && crypto.subtle) {
      for (var alg of ['SHA-1', 'SHA-256', 'SHA-512']) {
        var buf = await crypto.subtle.digest(alg, new TextEncoder().encode(s));
        h += res(Array.prototype.map.call(new Uint8Array(buf), function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''), alg);
      }
    }
    if ($('dh-in').value === s) out('dh-out', h);
  };
  // cron
  var DOW = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'], MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  var NAMES = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  function field(s, lo, hi, nm) {
    var set = {}, any = s === '*' || s === '?';
    s.split(',').forEach(function (part) {
      var m = part.match(/^(\*|[a-z0-9]+(?:-[a-z0-9]+)?)(?:\/(\d+))?$/i);
      if (!m) throw new Error('не понял «' + part + '»');
      var step = m[2] ? +m[2] : 1, a, b;
      if (step < 1) throw new Error('шаг должен быть ≥ 1');
      function num(x) { x = x.toLowerCase(); if (nm && x in NAMES) return NAMES[x]; if (!/^\d+$/.test(x)) throw new Error('не понял «' + x + '»'); return +x; }
      if (m[1] === '*') { a = lo; b = hi; } else if (m[1].indexOf('-') > 0) { var ab = m[1].split('-'); a = num(ab[0]); b = num(ab[1]); } else { a = num(m[1]); b = m[2] ? hi : a; }
      if (a < lo || b > hi || a > b) throw new Error('значение вне ' + lo + '–' + hi + ': «' + part + '»');
      for (var v = a; v <= b; v += step) set[v] = 1;
    });
    return { any: any, vals: Object.keys(set).map(Number).sort(function (x, y) { return x - y; }) };
  }
  window._devCron = function (expr) {
    var p = String(expr || '').trim().split(/\s+/);
    var alias = { '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *', '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *' };
    if (p.length === 1 && alias[p[0]]) p = alias[p[0]].split(' ');
    if (p.length !== 5) throw new Error('нужно 5 полей: минута час день месяц день_недели');
    var f = { mi: field(p[0], 0, 59), h: field(p[1], 0, 23), dom: field(p[2], 1, 31), mon: field(p[3], 1, 12, 'mon'), dow: field(p[4], 0, 7, 'dow') };
    if (f.dow.vals.indexOf(7) >= 0) { f.dow.vals = f.dow.vals.filter(function (x) { return x !== 7; }); if (f.dow.vals.indexOf(0) < 0) f.dow.vals.unshift(0); }
    return f;
  };
  function cronMatch(f, d) {
    if (f.mi.vals.indexOf(d.getMinutes()) < 0 || f.h.vals.indexOf(d.getHours()) < 0 || f.mon.vals.indexOf(d.getMonth() + 1) < 0) return false;
    var dm = f.dom.vals.indexOf(d.getDate()) >= 0, dw = f.dow.vals.indexOf(d.getDay()) >= 0;
    if (!f.dom.any && !f.dow.any) return dm || dw;          // оба заданы — как в cron: любое из двух
    return dm && dw;
  }
  window._devCronNext = function (f, from, n) {
    var d = new Date(from.getTime()); d.setSeconds(0, 0); d.setMinutes(d.getMinutes() + 1);
    var outv = [], guard = 0;
    while (outv.length < n && guard++ < 600000) {
      if (f.mon.vals.indexOf(d.getMonth() + 1) < 0) { d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); continue; }
      var dm = f.dom.vals.indexOf(d.getDate()) >= 0, dw = f.dow.vals.indexOf(d.getDay()) >= 0;
      var dayOk = (!f.dom.any && !f.dow.any) ? (dm || dw) : (dm && dw);
      if (!dayOk) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue; }
      if (f.h.vals.indexOf(d.getHours()) < 0) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
      if (cronMatch(f, d)) outv.push(new Date(d.getTime()));
      d.setMinutes(d.getMinutes() + 1);
    }
    return outv;
  };
  function listTxt(vals, fmt, all) { return vals.length === all ? null : vals.map(fmt).join(', '); }
  window._devCronText = function (f) {
    var parts = [];
    var times = f.mi.vals.length * f.h.vals.length;
    if (f.mi.vals.length === 60 && f.h.vals.length === 24) parts.push('каждую минуту');
    else if (f.h.vals.length === 24 && f.mi.vals.length === 1) parts.push('каждый час в ' + pad(f.mi.vals[0]) + ' мин');
    else if (times <= 6) parts.push('в ' + f.h.vals.map(function (h) { return f.mi.vals.map(function (m) { return pad(h) + ':' + pad(m); }).join(', '); }).join(', '));
    else {
      var st = f.mi.vals.length > 1 ? f.mi.vals[1] - f.mi.vals[0] : 0, even = f.mi.vals[0] === 0 && f.mi.vals.every(function (v, i) { return v === i * st; }) && 60 % st === 0;
      parts.push(even && st ? 'каждые ' + st + ' мин' : 'в минуты ' + f.mi.vals.join(', '));
      if (f.h.vals.length < 24) {
        var hv = f.h.vals, cont = hv[hv.length - 1] - hv[0] === hv.length - 1;
        parts.push(cont ? 'с ' + pad(hv[0]) + ':00 до ' + pad(hv[hv.length - 1]) + ':59' : 'в часы ' + hv.join(', '));
      }
    }
    var dow = listTxt(f.dow.vals, function (x) { return DOW[x]; }, 7), dom = listTxt(f.dom.vals, String, 31), mon = listTxt(f.mon.vals, function (x) { return MON[x - 1]; }, 12);
    if (dow === 'пн, вт, ср, чт, пт') dow = 'по будням';
    else if (dow === 'вс, сб') dow = 'по выходным';
    else if (dow) dow = 'по ' + dow;
    if (dom && dow) parts.push(dom + '-го числа или ' + dow);
    else if (dom) parts.push(dom + '-го числа');
    else if (dow) parts.push(dow);
    if (mon) parts.push('в ' + mon);
    return parts.join(', ');
  };
  window.$dcSet = function (b) { $('dc-in').value = b.textContent; devCron(); };
  window.devCron = function () {
    var v = $('dc-in').value;
    if (!v.trim()) { out('dc-out', ''); return; }
    try {
      var f = _devCron(v), nx = _devCronNext(f, new Date(), 5);
      out('dc-out', '<div class="dev-ok" style="margin-top:8px">🗓 ' + esc(_devCronText(f)) + '</div>'
        + '<div class="dev-hint" style="margin-top:6px">Ближайшие (время телефона):</div>'
        + nx.map(function (d) { return '<div class="dev-commit">' + esc(d.toLocaleString('ru-RU', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })) + '</div>'; }).join('')
        + (nx.length ? '' : '<div class="dev-hint">Не сработает ни разу (например, 31 февраля)</div>'));
    } catch (e) { out('dc-out', errBox('❌ ' + e.message)); }
  };
  // UUID
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  window.devUuid = function (n) { var a = []; for (var i = 0; i < n; i++) a.push(uuid()); out('du-out', a.map(function (x) { return res(x); }).join('')); };
  window.devHex = function (n) { var b = crypto.getRandomValues(new Uint8Array(n)); out('du-out', res(Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''))); };

  // ── 📚 Конспекты по разработке ──
  var TOPICS = ['Типы данных Python', 'ООП в Python', 'asyncio', 'Декораторы и генераторы', 'Контекстные менеджеры', 'FastAPI', 'pytest',
    'SQL: JOIN и индексы', 'Транзакции и изоляция', 'Git: ветки, rebase, merge', 'Linux и systemd', 'HTTP и REST', 'Docker',
    'Алгоритмы и O-большое', 'Паттерны проектирования', 'SOLID', '1С: объекты конфигурации', '1С: язык запросов', '1С: управляемые формы', '1С: регистры'];
  function _devBuildLearn() {
    var el = $('dev-learn'); if (!el || el.dataset.built) { _devNotesLoad(); return; }
    el.innerHTML = '<div class="dev-row">' + inp('dl-in', 'Своя тема: например, «GIL в Python»', ' onkeydown="if(event.key===\'Enter\')devAsk(this.value)"')
      + '<button class="sys-btn" onclick="devAsk(document.getElementById(\'dl-in\').value)">📚 Изучить</button></div>'
      + '<div class="qa-topics" style="margin-top:8px">' + TOPICS.map(function (t) { return '<button class="qa-topic" data-t="' + esc(t) + '" onclick="devAsk(this.dataset.t)">' + esc(t) + '</button>'; }).join('') + '</div>'
      + '<div id="dl-art"></div>'
      + '<div class="qa-notes-sec"><div class="qa-notes-hd">📒 Мои заметки по разработке</div><div class="dev-row">'
      + inp('dl-ns', '🔍 Поиск…', ' oninput="_devNotesRender()"') + '<button class="sys-btn" onclick="devNoteAdd()">＋</button></div><div id="dl-notes"></div></div>';
    el.dataset.built = '1';
    try { var l = JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); if (l && l.content) _devRender(l.topic, l.mode, l.detail, l.content, true, true); } catch (e) {}
    _devNotesLoad();
  }
  window.devAsk = async function (topic, detail, mode, fresh) {
    topic = String(topic || '').trim(); if (!topic) return;
    mode = mode || 'dev';
    var art = $('dl-art'); art.innerHTML = '<div class="loading">⏳ Генерирую конспект…</div>';
    try {
      var r = await fetch('/api/qa_learn', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: topic, detail: !!detail, mode: mode, fresh: !!fresh }) });
      var d = await r.json();
      if (d.error) { art.innerHTML = '<div class="empty">' + esc(d.content || 'Ошибка генерации') + '</div>'; return; }
      _devRender(topic, mode, !!detail, d.content, false, !!d.cached);
      try { localStorage.setItem(LAST_KEY, JSON.stringify({ topic: topic, mode: mode, detail: !!detail, content: d.content })); } catch (e) {}
    } catch (e) { art.innerHTML = '<div class="empty">Ошибка генерации</div>'; }
  };
  function _devRender(topic, mode, detail, content, noScroll, cached) {
    var art = $('dl-art'); if (!art) return;
    var t = esc(topic), m = esc(mode);
    var h = '<div class="qa-answer-box"><div class="qa-answer-hd" style="display:flex;align-items:center;gap:8px;"><span style="flex:1;min-width:0;">'
      + (mode === 'devint' ? '💼 Вопросы — ' : '🤖 Ответ — ') + t + (detail ? ' · подробно' : '') + '</span>'
      + '<button title="Закрыть" onclick="devClear()" style="background:none;border:none;color:var(--hint);font-size:16px;cursor:pointer;padding:0 4px;">✕</button></div>';
    h += '<div style="font-size:11px;color:var(--hint);margin:-4px 0 6px;">' + (cached ? '☁️ из кэша · ' : '🆕 только что · ') + '<span style="color:var(--link);cursor:pointer;" data-t="' + t + '" data-m="' + m
      + '" data-d="' + (detail ? '1' : '') + '" onclick="devAsk(this.dataset.t, !!this.dataset.d, this.dataset.m, true)">↻ обновить</span></div>';
    var body = String(content || '').replace(/^\s*#{1,3}\s*(.+)\n/, function (all, hd) {   // модель повторяет тему заголовком
      return hd.trim().toLowerCase() === String(topic).trim().toLowerCase() ? '' : all; });
    h += '<div class="qa-content">' + _qaMarkdown(body) + '</div>'
      + '<button class="qa-more" onclick="devSaveNote()">💾 В заметки</button>';
    if (!detail) h += '<button class="qa-more" data-t="' + t + '" data-m="' + m + '" onclick="devAsk(this.dataset.t, true, this.dataset.m)">📖 Подробнее</button>';
    if (mode !== 'devint') h += '<button class="qa-more" data-t="' + t + '" onclick="devAsk(this.dataset.t, false, \'devint\')">💼 Вопросы с собеседований</button>';
    art.innerHTML = h + '</div>';
    if (!noScroll) art.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  window._devRender = _devRender;
  window.devClear = function () { $('dl-art').innerHTML = ''; try { localStorage.removeItem(LAST_KEY); } catch (e) {} };
  window.devSaveNote = async function () {
    var l = null; try { l = JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); } catch (e) {}
    if (!l || !l.content) { toast('Нечего сохранять'); return; }
    try {
      var r = await fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '## ' + l.topic + '\n\n' + l.content, tags: ['Dev', l.topic] }) });
      var d = await r.json();
      toast(d.ok ? 'Сохранено в заметки' : 'Ошибка сохранения'); if (d.ok) _devNotesLoad();
    } catch (e) { toast('Ошибка сохранения'); }
  };
  var notes = [], notesRequest = 0;
  async function _devNotesLoad() {
    var ticket = ++notesRequest;
    try { var r = await fetch('/api/notes'); var a = await r.json();
      if (ticket !== notesRequest) return;
      notes = (Array.isArray(a) ? a : []).filter(function (n) { return (n.tags || []).some(function (t) { return String(t).toLowerCase() === 'dev'; }); });
    } catch (e) { if (ticket !== notesRequest) return; notes = []; }
    _devNotesRender();
  }
  window._devNotesRender = function () {
    var box = $('dl-notes'); if (!box) return;
    var version = JSON.stringify(notes.map(function (n) { return [n.id, n.text, n.created_at]; }));
    if (box._devNotesVersion !== version) {
      //НП: Создаём карточки только при изменении заметок, сохраняя раскрытое состояние.
      var classes = new Map(Array.from(box.children, function (node) { return [node.dataset.noteId, node.className]; }));
      box.innerHTML = notes.map(function (n) {
        return '<div class="qa-note" data-note-id="' + esc(String(n.id)) + '" onclick="toggleQANote(this)"><div class="qa-note-text">' + esc(_mdPlain(n.text)) + '</div>'
          + (n.created_at ? '<span class="qa-note-date">' + esc(n.created_at) + '</span>' : '')
          + '<div class="qa-note-actions"><button class="qa-note-btn qa-note-copy" onclick="event.stopPropagation();copyQANote(this)">Копировать</button>'
          + '<button class="qa-note-btn qa-note-del" onclick="event.stopPropagation();devNoteDel(' + (+n.id) + ')">Удалить</button></div></div>';
      }).join('');
      Array.from(box.children).forEach(function (node) {
        if (classes.has(node.dataset.noteId)) node.className = classes.get(node.dataset.noteId);
      });
      box._devNotesVersion = version;
    }
    //НП: При посимвольном поиске скрываем карточки локально без пересоздания DOM.
    var q = (($('dl-ns') || {}).value || '').toLowerCase().trim();
    Array.from(box.children).forEach(function (node, index) {
      var hide = !!q && String(notes[index].text || '').toLowerCase().indexOf(q) < 0;
      node.hidden = hide;
      node.style.display = hide ? 'none' : '';
    });
  };
  window.devNoteAdd = async function () {
    var t = prompt('Заметка по разработке:'); if (!t || !t.trim()) return;
    try { var r = await fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: t.trim(), tags: ['Dev'] }) });
      var d = await r.json(); if (d.ok) _devNotesLoad(); else toast('Ошибка сохранения'); } catch (e) { toast('Ошибка сохранения'); }
  };
  window.devNoteDel = async function (id) {
    if (!confirm('Удалить заметку?')) return;
    try { var r = await fetch('/api/notes/' + id, { method: 'DELETE' }); var d = await r.json(); if (d.ok) _devNotesLoad(); else toast(d.error || 'Ошибка'); } catch (e) { toast('Ошибка удаления'); }
  };
})();


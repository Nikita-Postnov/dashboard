/* Compact Today priorities, existing quick actions, and read-only delivery evidence. */
(function () {
  'use strict';

  var api = window.NPMiniappOverview = {};
  var lastDelivery = 0, pendingDelivery = null, deliveryHost = null, focusHost = null;
  var deliveryOwner = null;

  function ownerId() {
    var user = window.Telegram && window.Telegram.WebApp &&
      window.Telegram.WebApp.initDataUnsafe &&
      window.Telegram.WebApp.initDataUnsafe.user;
    return user && user.id != null ? String(user.id) : '';
  }

  function todayPayload() {
    if (String(window._npcoreTodayOwner == null ? '' :
               window._npcoreTodayOwner) !== ownerId()) return null;
    return window._npcoreTodayPayload || null;
  }

  function create(tag, cls, label) {
    var element = document.createElement(tag);
    if (cls) element.className = cls;
    if (label != null) element.textContent = label;
    return element;
  }

  function dateKey(value) {
    var key = String(value || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : '';
  }

  function timeKey(value) {
    var key = String(value || '').replace(' ', 'T').slice(0, 16);
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(key) ? key : '';
  }

  function moscowNow(now) {
    try {
      return new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit',
        day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
      }).format(new Date(now)).replace(' ', 'T');
    } catch (_) { return ''; }
  }

  function deadlineKey(value) {
    if (typeof value === 'number' && Number.isSafeInteger(value) &&
        value >= 946684800 && value <= 4102444800)
      return moscowNow(value * 1000).slice(0, 10);
    return dateKey(value);
  }

  api.priorities = function (data, now) {
    var today = dateKey(data && data.date);
    var clock = moscowNow(now == null ? Date.now() : now);
    var items = [], id;
    (Array.isArray(data && data.reminders) ? data.reminders : []).forEach(function (r) {
      id = Number(r.id);
      if (!Number.isSafeInteger(id) || id <= 0) return;
      var when = timeKey(r.datetime_local);
      if (!when || !today || when.slice(0, 10) !== today) return;
      items.push({
        id: id, tab: 'reminders', text: String(r.text || '').slice(0, 180),
        detail: when.slice(11, 16) + ' · напоминание',
        score: clock && when <= clock ? 1 : 3,
        stamp: when
      });
    });
    (Array.isArray(data && data.todos) ? data.todos : []).forEach(function (t) {
      id = Number(t.id);
      if (!Number.isSafeInteger(id) || id <= 0) return;
      var deadline = deadlineKey(t.deadline_at);
      var high = t.priority === 'high';
      var score = deadline && today && deadline < today ? 0
        : deadline && today && deadline === today ? 2 : high ? 4 : 10;
      if (score === 10) return;
      var reason = score === 0 ? 'Просроченная задача'
        : score === 2 ? 'Срок сегодня' : 'Высокий приоритет';
      items.push({
        id: id, tab: 'todos', text: String(t.text || '').slice(0, 180),
        detail: reason, score: score, stamp: deadline || '9999-12-31'
      });
    });
    items.sort(function (a, b) {
      return a.score - b.score || a.stamp.localeCompare(b.stamp)
        || a.id - b.id;
    });
    return items.slice(0, 3);
  };

  function renderToday(data) {
    if (!focusHost) return;
    focusHost.replaceChildren();
    var title = create('div', 'np-overview-title', '🧭 В фокусе');
    focusHost.appendChild(title);
    var priorities = api.priorities(data);
    if (!priorities.length) {
      focusHost.appendChild(create('div', 'np-overview-muted',
        'Срочных напоминаний и приоритетных задач нет'));
      return;
    }
    priorities.forEach(function (item) {
      var btn = create('button', 'np-overview-priority');
      btn.type = 'button';
      btn.appendChild(create('span', 'np-overview-priority-text',
        item.text || 'Без названия'));
      btn.appendChild(create('span', 'np-overview-muted', item.detail));
      btn.addEventListener('click', function () {
        if (typeof window.showTab === 'function')
          window.showTab(item.tab, item.id);
      });
      focusHost.appendChild(btn);
    });
  }
  api.updateToday = renderToday;

  api.action = function (type) {
    var menu = document.getElementById('np-actions-menu');
    if (menu) menu.hidden = true;
    if (type === 'voice' || type === 'text') {
      if (typeof window.qaddOpen === 'function')
        window.qaddOpen(type === 'text' ? {autoVoice:false} : undefined);
      return;
    }
    var tabs = {
      reminder:'reminders', todo:'todos', note:'notes',
      shared:'shared', search:'search', calendar:'calendar'
    };
    var tab = tabs[type];
    if (!tab || typeof window.showTab !== 'function') return;
    window.showTab(tab);
    if (type === 'reminder' && typeof window.openCreateModal === 'function')
      window.openCreateModal();
    if ((type === 'todo' || type === 'note') &&
        typeof window.qcOpen === 'function')
      window.qcOpen(type);
  };

  function addQuickCenter(host) {
    if (document.getElementById('np-actions-trigger')) return;
    var trigger = create('button', '', '⚡ Все действия');
    trigger.id = 'np-actions-trigger';
    trigger.type = 'button';
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', 'np-actions-menu');
    trigger.style.gridColumn = '1 / -1';
    var menu = create('div', 'np-overview-actions');
    menu.id = 'np-actions-menu';
    menu.hidden = true;
    [
      ['reminder', '🔔 Напоминание'], ['todo', '✅ Новая задача'],
      ['note', '📝 Новая заметка'], ['shared', '👥 Общие списки'],
      ['search', '🔎 Поиск'], ['calendar', '📅 Календарь']
    ].forEach(function (entry) {
      var button = create('button', 'np-overview-action', entry[1]);
      button.type = 'button';
      button.addEventListener('click', function () {
        api.action(entry[0]);
        trigger.setAttribute('aria-expanded', 'false');
      });
      menu.appendChild(button);
    });
    trigger.addEventListener('click', function () {
      menu.hidden = !menu.hidden;
      trigger.setAttribute('aria-expanded', String(!menu.hidden));
    });
    host.appendChild(trigger);
    host.appendChild(menu);
  }

  var tgLabels = {
    sent: 'Telegram: отправлено через API',
    sending: 'Telegram: отправка начата, результат уточняется',
    failed: 'Telegram: отправка завершилась ошибкой',
    uncertain: 'Telegram: результат отправки неизвестен'
  };
  var vkLabels = {
    recorded: 'VK: есть запись об отправке',
    unknown: 'VK: подтверждение не сохранено (это не означает недоставку)',
    not_configured: 'VK: не настроен для напоминания'
  };
  api.describe = function (item, nowSeconds) {
    var telegram = tgLabels[item.telegram] || tgLabels.uncertain;
    if (item.telegram === 'sending' &&
        Number(nowSeconds) - Number(item.attempted_ts) > 120)
      telegram = 'Telegram: результат прошлой отправки неизвестен';
    return {telegram: telegram,
            vk: vkLabels[item.vk] || vkLabels.unknown};
  };

  function dateTime(ts) {
    if (!Number.isFinite(Number(ts))) return '—';
    return new Date(Number(ts) * 1000).toLocaleString('ru-RU', {
      timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit',
      hour: '2-digit', minute: '2-digit'
    });
  }

  function renderDelivery(data) {
    if (!deliveryHost) return;
    var content = deliveryHost.querySelector('#np-delivery-entries');
    if (!content) return;
    content.replaceChildren();
    if (!data || !Array.isArray(data.items) || data.items.length === 0) {
      content.appendChild(create('p', 'np-overview-muted',
        'Нет сохранённых попыток для существующих напоминаний'));
      return;
    }
    data.items.forEach(function (item) {
      var card = create('div', 'np-overview-delivery-card');
      var name = create('strong', '', '#' + item.id + ' · ' + dateTime(item.attempted_ts));
      var text = create('div', 'np-overview-delivery-text',
        item.text || 'Напоминание без текста');
      var statuses = api.describe(item, Math.floor(Date.now() / 1000));
      card.append(name, text,
        create('div', 'np-overview-muted', statuses.telegram),
        create('div', 'np-overview-muted', statuses.vk));
      if (item.error_type)
        card.appendChild(create('div', 'np-overview-muted',
          'Тип ошибки: ' + item.error_type));
      content.appendChild(card);
    });
    content.appendChild(create('p', 'np-overview-muted',
      '«Отправлено» означает принятие API, а не прочтение. ' +
      'История удалённых напоминаний и очищенных VK-сообщений может отсутствовать.'));
  }

  api.refreshDelivery = async function (force) {
    if (!deliveryHost) return;
    if (pendingDelivery) return pendingDelivery;
    if (!force && lastDelivery && Date.now() - lastDelivery < 45000) return;
    var status = deliveryHost.querySelector('#np-delivery-state');
    if (status) status.textContent = 'Проверяю журнал…';
    var requestedOwner = ownerId();
    pendingDelivery = (async function () {
      try {
        var response = await fetch('/api/delivery/reminders', {
          credentials: 'same-origin', cache: 'no-store'
        });
        if (!response.ok) throw Error('HTTP ' + response.status);
        var data = await response.json();
        if (!data.ok) throw Error('invalid response');
        if (requestedOwner !== ownerId()) return;
        lastDelivery = Date.now();
        renderDelivery(data);
        if (status) status.textContent = 'Последние зарегистрированные попытки';
      } catch (_) {
        if (status)
          status.textContent = 'Не удалось получить журнал. Попробуй обновить.';
      } finally { pendingDelivery = null; }
    })();
    return pendingDelivery;
  };

  api.onTab = function (tab) {
    if (deliveryHost) {
      deliveryHost.style.display = tab === 'reminders' ? '' : 'none';
      if (deliveryOwner !== ownerId()) {
        deliveryOwner = ownerId();
        lastDelivery = 0;
        var entries = deliveryHost.querySelector('#np-delivery-entries');
        if (entries) entries.replaceChildren();
      }
    }
    if (tab === 'reminders') api.refreshDelivery(false);
    if (tab === 'today') {
      var today = todayPayload();
      if (today) renderToday(today);
      else if (focusHost) focusHost.replaceChildren();
    }
  };

  function addDelivery(host) {
    if (!host || document.getElementById('np-delivery-history')) return;
    var outer = create('details', 'np-overview-delivery');
    outer.id = 'np-delivery-history';
    var heading = create('summary', '', '📨 История доставки напоминаний');
    outer.appendChild(heading);
    var state = create('div', 'np-overview-muted', 'Раскрой, чтобы проверить отправки');
    state.id = 'np-delivery-state';
    var refresh = create('button', 'np-overview-refresh', 'Обновить журнал');
    refresh.type = 'button';
    refresh.addEventListener('click', function () { api.refreshDelivery(true); });
    var entries = create('div');
    entries.id = 'np-delivery-entries';
    outer.append(state, refresh, entries);
    outer.addEventListener('toggle', function () {
      if (outer.open) api.refreshDelivery(false);
    });
    host.parentNode.insertBefore(outer, host);
    deliveryHost = outer;
  }

  function boot() {
    var host = document.getElementById('today-quick-entry');
    if (host && !document.getElementById('np-overview-focus')) {
      focusHost = create('section', 'np-overview-focus');
      focusHost.id = 'np-overview-focus';
      focusHost.setAttribute('aria-label', 'Важное на сегодня');
      host.insertBefore(focusHost, host.firstChild);
      addQuickCenter(host);
    }
    addDelivery(document.getElementById('reminders-list'));
    var today = todayPayload();
    if (today) renderToday(today);
    api.onTab(typeof window.currentTab === 'string'
      ? window.currentTab : (document.body.dataset.npView || 'today'));
  }

  var css = create('style');
  css.textContent =
    '#np-overview-focus{grid-column:1/-1;display:grid;gap:6px;background:var(--secondary);' +
    'border:1px solid var(--border);border-radius:12px;padding:10px;min-width:0}' +
    '.np-overview-title{font-weight:700;font-size:14px;margin-bottom:2px}' +
    '.np-overview-muted{font-size:12px;opacity:.78;overflow-wrap:anywhere}' +
    '.np-overview-priority{display:flex;flex-direction:column;gap:3px;text-align:left;' +
    'background:var(--bg);color:var(--text);border:1px solid var(--border);' +
    'border-radius:9px;padding:9px;cursor:pointer;min-width:0;overflow-wrap:anywhere}' +
    '.np-overview-priority-text{font-size:13px;font-weight:600}' +
    '#np-actions-menu[hidden],#np-delivery-history[hidden]{display:none!important}' +
    '#np-actions-menu{grid-column:1/-1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}' +
    '.np-overview-action,.np-overview-refresh{min-height:42px;cursor:pointer;' +
    'border:1px solid var(--border);border-radius:9px;padding:8px;' +
    'background:var(--secondary);color:var(--text);font:inherit;font-size:13px}' +
    '.np-overview-delivery{margin:6px 0 12px;padding:11px;border:1px solid var(--border);' +
    'border-radius:12px;background:var(--secondary)}' +
    '.np-overview-delivery summary{cursor:pointer;font-weight:700;font-size:14px}' +
    '.np-overview-delivery-card{padding:9px 0;border-bottom:1px solid var(--border);' +
    'display:grid;gap:4px;overflow-wrap:anywhere}' +
    '.np-overview-delivery-text{font-size:13px}';
  document.head.appendChild(css);
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', boot, {once:true});
  else boot();
})();

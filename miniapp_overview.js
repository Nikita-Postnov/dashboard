/* Today quick actions and read-only delivery evidence, without duplicate priority cards. */
(function () {
  'use strict';

  var api = window.NPMiniappOverview = {};
  var lastDelivery = 0, pendingDelivery = null, deliveryHost = null;
  var deliveryOwner = null, deliveryReminder = null, lastDeliveryKey = null;

  function ownerId() {
    var user = window.Telegram && window.Telegram.WebApp &&
      window.Telegram.WebApp.initDataUnsafe &&
      window.Telegram.WebApp.initDataUnsafe.user;
    return user && user.id != null ? String(user.id) : '';
  }

  function create(tag, cls, label) {
    var element = document.createElement(tag);
    if (cls) element.className = cls;
    if (label != null) element.textContent = label;
    return element;
  }

  // Все доступные разделы берутся из реальных кнопок навигации, а не из
  // вручную поддерживаемого списка из шести пунктов. Это учитывает порядок,
  // новые вкладки и настройку скрытых вкладок в «Системе».
  var actionTrigger = null, actionMenu = null, actionSearch = null;
  var actionResults = null, actionCount = null;
  var actionUsage = {favorites:[],hits:{}}, actionOwner = null;
  var expandedGroups = Object.create(null);

  var actionGroups = [
    ['create', 'Создать и добавить'],
    ['organize', 'Организация и планы'],
    ['finance', 'Финансы и покупки'],
    ['tools', 'Инструменты'],
    ['personal', 'Личное и общение'],
    ['system', 'Система и настройки']
  ];
  var tabGroups = {
    today:'organize', reminders:'organize', notes:'organize', inbox:'organize',
    todos:'organize', shared:'organize', calendar:'organize',
    search:'tools', shop:'finance', subs:'finance',
    expenses:'finance', meters:'finance', calculator:'tools',
    map:'tools', watch:'tools', words:'tools', spell:'tools',
    translator:'tools', checks:'personal', checks2:'organize',
    birthdays:'personal', colleagues:'personal',
    memes:'personal', gpt:'personal', game:'personal',
    help:'system', qa:'system', dev:'system', system:'system',
    vault:'system', storage:'system'
  };
  var createActions = [
    {id:'voice', title:'🎙 Голосовой ввод', group:'create', handler:'qaddOpen',
      keywords:'диктовка микрофон быстрое добавление'},
    {id:'text', title:'✍️ Текстовый ввод', group:'create', handler:'qaddOpen',
      keywords:'быстро добавить распознать текст'},
    {id:'reminder', title:'🔔 Новое напоминание', group:'create',
      tab:'reminders', handler:'openCreateModal'},
    {id:'todo', title:'✅ Новая задача', group:'create',
      tab:'todos', handler:'qcOpen'},
    {id:'inbox-capture', title:'📥 Записать во входящие', group:'create', tab:'inbox', handler:'loadInbox', keywords:'идея разобрать позже'},
    {id:'note', title:'📝 Новая заметка', group:'create',
      tab:'notes', handler:'qcOpen'},
    {id:'expense', title:'💸 Новый расход', group:'create',
      tab:'expenses', handler:'expEdit', keywords:'трата покупка деньги сумма'}
  ];

  function userActionKey() {
    var id = ownerId();
    return id ? 'npcore-actions-v1:' + id : '';
  }
  function loadActionUsage() {
    var owner = userActionKey();
    if (owner === actionOwner) return;
    actionOwner = owner;
    actionUsage = {favorites:[],hits:{}};
    if (!owner) return;  // Без Telegram-идентичности не смешиваем аккаунты.
    try {
      var parsed = JSON.parse(window.localStorage.getItem(owner) || '{}');
      if (!parsed || typeof parsed !== 'object') return;
      var favorites = Array.isArray(parsed.favorites) ? parsed.favorites : [];
      actionUsage.favorites = favorites.filter(function (v) {
        return typeof v === 'string' && v.length < 80;
      }).slice(0,80);
      if (parsed.hits && typeof parsed.hits === 'object' &&
          !Array.isArray(parsed.hits)) {
        Object.keys(parsed.hits).slice(0,120).forEach(function (key) {
          var value = parsed.hits[key];
          if (key.length < 80 && Number.isSafeInteger(value) && value > 0)
            actionUsage.hits[key] = Math.min(1000, value);
        });
      }
    } catch (_) { /* Private mode, damaged cache or storage denied. */ }
  }
  function saveActionUsage() {
    if (!actionOwner) return;
    try {
      window.localStorage.setItem(actionOwner, JSON.stringify(actionUsage));
    } catch (_) { /* The menu still works without localStorage. */ }
  }
  function visibleTab(element) {
    return !!(element && !element.hidden && !element.disabled &&
      !element.classList.contains('np-tab-hidden') &&
      window.getComputedStyle(element).display !== 'none' &&
      window.getComputedStyle(element).visibility !== 'hidden');
  }
  function navTabs() {
    return Array.from(document.querySelectorAll('.tabs > .tab[data-tab]'));
  }
  function availableActions() {
    var nav = navTabs(), allowed = new Map();
    nav.forEach(function (el) {
      if (visibleTab(el)) allowed.set(el.dataset.tab, el);
    });
    var actions = [];
    createActions.forEach(function (item) {
      if (item.tab && !allowed.has(item.tab)) return;
      if (typeof window[item.handler] !== 'function') return;
      actions.push({
        id:item.id, title:item.title, group:item.group,
        search:item.title + ' ' + (item.keywords || '')
      });
    });
    if (allowed.has('today') && typeof window.qaddOpen === 'function') {
      actions.push({id:'assistant', title:'✨ ИИ-помощник NPCore', group:'assistant',
        search:'ИИ GPT помощник команды план действий массовые операции'});
    }
    if (allowed.has('today') && typeof window.NPProductivity?.open === 'function') {
      actions.push({id:'planning-tools', title:'📅 Планирование и цели', group:'organize', search:'Планирование и цели проекты бюджеты'});
    }
    if (allowed.has('today') && typeof window.NPProductivity?.openAutomations === 'function') {
      actions.push({id:'automations', title:'⚙️ Автоматизации', group:'organize', search:'автоматизация сценарии правила условия расписание сводка журнал'});
    }
    nav.forEach(function (el) {
      var id = el.dataset.tab;
      if (!allowed.has(id)) return;
      if (id === 'game' ? typeof window.openGame !== 'function' :
          typeof window.showTab !== 'function') return;
      var label = el.querySelector('.tab-label');
      if (!label) return;
      var icon = el.querySelector('.tab-icon');
      var title = ((icon ? icon.textContent.trim() + ' ' : '') +
                   label.textContent.trim()).trim();
      actions.push({
        id:'tab:' + id, title:title,
        group:tabGroups[id] || 'tools',
        search:title + ' раздел вкладка ' + id
      });
    });
    return actions;
  }
  function normalizeActionQuery(value) {
    return String(value || '').toLocaleLowerCase('ru-RU')
      .replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
  }
  function actionMatches(item, query) {
    if (!query) return true;
    var group = actionGroups.find(function (entry) {
      return entry[0] === item.group;
    });
    var haystack = normalizeActionQuery(item.search + ' ' + (group ? group[1] : ''));
    return query.split(' ').every(function (token) {
      return haystack.includes(token);
    });
  }
  function sortActions(items) {
    return items.sort(function (a, b) {
      var n = (actionUsage.hits[b.id] || 0) - (actionUsage.hits[a.id] || 0);
      return n || a.order - b.order;
    });
  }
  function closeActions() {
    if (actionMenu) actionMenu.hidden = true;
    if (actionTrigger) actionTrigger.setAttribute('aria-expanded', 'false');
  }
  function rememberAction(id) {
    loadActionUsage();
    actionUsage.hits[id] = Math.min(1000, (actionUsage.hits[id] || 0) + 1);
    saveActionUsage();
  }
  function toggleFavorite(id) {
    loadActionUsage();
    var i = actionUsage.favorites.indexOf(id);
    if (i >= 0) actionUsage.favorites.splice(i, 1);
    else actionUsage.favorites.push(id);
    saveActionUsage();
    renderActions();
  }
  function addActionSection(groupId, title, items) {
    if (!items.length || !actionResults) return;
    var section = create('details', 'np-action-section');
    section.dataset.group = groupId;
    section.open = Object.prototype.hasOwnProperty.call(expandedGroups, groupId)
      ? expandedGroups[groupId] : (groupId === 'create' || groupId === 'favorites');
    var heading = create('summary', 'np-action-heading', title + ' · ' + items.length);
    section.addEventListener('toggle', function () {
      expandedGroups[groupId] = section.open;
    });
    var grid = create('div', 'np-action-grid');
    items.forEach(function (item) {
      var row = create('div', 'np-action-item');
      var button = create('button', 'np-overview-action', item.title);
      button.type = 'button';
      button.dataset.actionId = item.id;
      button.addEventListener('click', function () {
        api.action(item.id);
      });
      var favorite = actionUsage.favorites.includes(item.id);
      var star = create('button', 'np-action-favorite', favorite ? '★' : '☆');
      star.type = 'button';
      star.setAttribute('aria-label',
        (favorite ? 'Убрать из избранного: ' : 'В избранное: ') + item.title);
      star.setAttribute('aria-pressed', String(favorite));
      star.addEventListener('click', function () {
        toggleFavorite(item.id);
      });
      row.append(button, star);
      grid.appendChild(row);
    });
    section.append(heading, grid);
    actionResults.appendChild(section);
  }
  function renderActions() {
    if (!actionResults) return;
    loadActionUsage();
    var matches = availableActions();
    matches.forEach(function (item, index) { item.order = index; });
    actionResults.replaceChildren();
    if (actionCount) actionCount.textContent = 'Доступно: ' + matches.length;
    if (!matches.length) {
      actionResults.appendChild(create('p', 'np-overview-muted',
        'Нет доступных действий. Проверь скрытые вкладки в «Системе».'));
      return;
    }
    // The assistant is always visible above every collapsible group.
    // Even a previously starred assistant remains a single entry.
    var assistant = matches.find(function (item) { return item.id === 'assistant'; });
    if (assistant) {
      var launcher = create('button', 'np-overview-action np-assistant-entry', assistant.title);
      launcher.type = 'button';
      launcher.dataset.actionId = assistant.id;
      launcher.addEventListener('click', function () { api.action(assistant.id); });
      actionResults.appendChild(launcher);
    }
    var pinned = matches.filter(function (item) {
      return item.id !== 'assistant' && actionUsage.favorites.includes(item.id);
    });
    if (pinned.length) addActionSection('favorites','★ Избранное',sortActions(pinned));
    actionGroups.forEach(function (group) {
      var grouped = matches.filter(function (item) {
        return item.group === group[0] && !actionUsage.favorites.includes(item.id);
      });
      addActionSection(group[0],group[1],sortActions(grouped));
    });
  }

  api.action = function (type) {
    // Compatibility with earlier integrations that called the old six-link menu.
    if (type === 'shared' || type === 'search' || type === 'calendar')
      type = 'tab:' + type;
    var actions = availableActions();
    var match = actions.find(function (item) { return item.id === type; });
    // Older direct callers may use the existing action names in standalone views.
    if (!match && navTabs().length) return false;
    var tab = type.startsWith('tab:') ? type.slice(4) : null;
    if (tab === 'game') {
      if (typeof window.openGame !== 'function') return false;
      closeActions();
      window.openGame();
    } else if (tab) {
      if (typeof window.showTab !== 'function') return false;
      closeActions();
      window.showTab(tab);
    } else if (type === 'assistant') {
      if (typeof window.qaddOpen !== 'function') return false;
      closeActions();
      window.qaddOpen({autoVoice:false,assistant:true});
    } else if (type === 'automations') {
      if (typeof window.NPProductivity?.openAutomations !== 'function' || typeof window.showTab !== 'function') return false;
      closeActions();
      window.showTab('today');
      if (!window.NPProductivity.openAutomations()) return false;
    } else if (type === 'planning-tools') {
      if (typeof window.NPProductivity?.open !== 'function' || typeof window.showTab !== 'function') return false;
      closeActions();
      window.showTab('today');
      if (!window.NPProductivity.open()) return false;
    } else if (type === 'inbox-capture') {
      if (typeof window.showTab !== 'function' || typeof window.NPInbox?.focus !== 'function') return false;
      closeActions();window.showTab('inbox');window.NPInbox.focus();
    } else if (type === 'voice' || type === 'text') {
      if (typeof window.qaddOpen !== 'function') return false;
      closeActions();
      window.qaddOpen(type === 'text' ? {autoVoice:false} : undefined);
    } else {
      var create = createActions.find(function (item) { return item.id === type; });
      if (!create) return false;
      if (typeof window.showTab !== 'function') return false;
      if (typeof window[create.handler] !== 'function') return false;
      closeActions();
      window.showTab(create.tab);
      if (type === 'reminder') window.openCreateModal();
      else if (type === 'expense') window.expEdit(null);
      else window.qcOpen(type);
    }
    rememberAction(type);
    return true;
  };
  api.listActions = function () {
    return availableActions().map(function (item) {
      return {id:item.id, title:item.title, category:item.group};
    });
  };

  function addQuickCenter(host) {
    if (document.getElementById('np-actions-trigger')) return;
    actionTrigger = create('button', '', '⚡ Все действия');
    actionTrigger.id = 'np-actions-trigger';
    actionTrigger.type = 'button';
    actionTrigger.setAttribute('aria-expanded', 'false');
    actionTrigger.setAttribute('aria-controls', 'np-actions-menu');
    actionTrigger.style.gridColumn = '1 / -1';
    actionMenu = create('div', 'np-overview-actions');
    actionMenu.id = 'np-actions-menu';
    actionMenu.hidden = true;
    var top = create('div', 'np-action-searchbar');
    actionSearch = create('button', 'np-action-search', '🔎 Найти действие или запись');
    actionSearch.type = 'button';
    actionSearch.setAttribute('aria-label', 'Единый поиск по командам, разделам и записям');
    actionSearch.addEventListener('click', function () {
      if (typeof window.NPMiniappNext?.openSearch !== 'function') {
        if (typeof window.showTab === 'function') {
          closeActions(); window.showTab('search');
        }
        return;
      }
      closeActions();
      window.NPMiniappNext.openSearch();
    });
    actionCount = create('span', 'np-overview-muted');
    top.append(actionSearch, actionCount);
    actionCount.setAttribute('aria-live', 'polite');
    actionResults = create('div', 'np-action-results');
    actionMenu.append(top,actionResults);
    actionTrigger.addEventListener('click', function () {
      if (actionMenu.hidden) {
        renderActions();
        actionMenu.hidden = false;
      } else closeActions();
      actionTrigger.setAttribute('aria-expanded', String(!actionMenu.hidden));
    });
    actionMenu.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeActions();
        actionTrigger.focus();
      }
    });
    document.addEventListener('pointerdown', function (event) {
      if (actionMenu.hidden || actionMenu.contains(event.target) ||
          actionTrigger.contains(event.target)) return;
      closeActions();
    });
    // Скрытие вкладки в системных настройках должно сразу менять меню.
    var nav = document.querySelector('.tabs');
    if (nav && typeof window.MutationObserver === 'function') {
      new window.MutationObserver(function () {
        if (actionMenu && !actionMenu.hidden) renderActions();
      }).observe(nav,{subtree:true,childList:true,
                     attributes:true,attributeFilter:['class','style','hidden','disabled']});
    }
    host.append(actionTrigger,actionMenu);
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
    if (ts == null || !Number.isFinite(Number(ts)) || Number(ts)<=0) return '—';
    return new Date(Number(ts) * 1000).toLocaleString('ru-RU', {
      timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit',
      hour: '2-digit', minute: '2-digit'
    });
  }

  function deliveryTitle(data) {
    if (!deliveryHost) return;
    var heading=deliveryHost.querySelector('summary');
    if (!heading) return;
    var items=Array.isArray(data?.items)?data.items:[], now=Math.floor(Date.now()/1000);
    var failed=items.filter(item=>item.telegram==='failed').length;
    var uncertain=items.filter(item=>item.telegram==='uncertain'||item.telegram==='sending'&&now-Number(item.attempted_ts)>120).length;
    heading.textContent='📨 История доставки'+(deliveryReminder?' #'+deliveryReminder:' напоминаний')+(failed?' · ошибок: '+failed:'')+(uncertain?' · без подтверждения: '+uncertain:'');
  }

  function renderDelivery(data) {
    if (!deliveryHost) return;
    var content = deliveryHost.querySelector('#np-delivery-entries');
    if (!content) return;
    content.replaceChildren();
    deliveryTitle(data);
    if (!data || !Array.isArray(data.items) || data.items.length === 0) {
      content.appendChild(create('p', 'np-overview-muted',
        deliveryReminder?'Нет сохранённых попыток для этого напоминания. Это не означает недоставку.':'Нет сохранённых попыток для существующих напоминаний'));
      return;
    }
    data.items.forEach(function (item) {
      var card = create('div', 'np-overview-delivery-card');
      var name = create('strong', '', '#' + item.id + ' · ' + dateTime(item.attempted_ts));
      var text = create('div', 'np-overview-delivery-text',
        item.text || 'Напоминание без текста');
      var statuses = api.describe(item, Math.floor(Date.now() / 1000));
      card.append(name, text,
        create('div', 'np-overview-muted', 'По расписанию: '+dateTime(item.scheduled_ts)+' МСК · попытка: '+dateTime(item.attempted_ts)+' МСК'),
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
    var requestedOwner=ownerId(), requestedReminder=deliveryReminder;
    var key=requestedOwner+':'+(requestedReminder || '');
    if (pendingDelivery?.key===key) return pendingDelivery.promise;
    if (!force && lastDeliveryKey===key && Date.now()-lastDelivery<45000) return;
    var status=deliveryHost.querySelector('#np-delivery-state');
    if(status)status.textContent='Проверяю журнал…';
    var current=()=>requestedOwner===ownerId() && requestedReminder===deliveryReminder;
    var job={key:key};
    job.promise=(async function(){
      try {
        var path='/api/delivery/reminders'+(requestedReminder?'?reminder_id='+requestedReminder:'');
        var response=await fetch(path,{credentials:'same-origin',cache:'no-store'});
        if(!response.ok)throw Error('HTTP '+response.status);
        var data=await response.json();
        if(!data.ok || !Array.isArray(data.items))throw Error('invalid response');
        if(!current())return;
        if(requestedReminder)data={...data,items:data.items.filter(item=>Number(item.id)===requestedReminder)};
        lastDelivery=Date.now();lastDeliveryKey=key;
        renderDelivery(data);
        if(status)status.textContent='Последние зарегистрированные попытки · '+dateTime(data.checked_at)+' МСК';
      } catch(_) {
        if(current() && status) {
          deliveryTitle(null);deliveryHost.querySelector('summary').textContent+=' · не обновлено';
          status.textContent='Не удалось получить журнал. Показаны только ранее полученные данные (если есть).';
        }
      } finally {if(pendingDelivery===job)pendingDelivery=null;}
    })();
    pendingDelivery=job;
    return job.promise;
  };

  function selectDelivery(id) {
    if (!deliveryHost) return;
    deliveryReminder=id; lastDelivery=0;lastDeliveryKey=null;
    deliveryHost.querySelector('#np-delivery-entries')?.replaceChildren();
    var all=deliveryHost.querySelector('#np-delivery-all');if(all)all.hidden=!id;
    deliveryTitle(null);
  }
  api.openDelivery = function(id) {
    id=Number(id);if(!deliveryHost||!Number.isSafeInteger(id)||id<=0)return;
    selectDelivery(id);deliveryHost.open=true;
    deliveryHost.scrollIntoView?.({block:'start',behavior:'smooth'});
    return api.refreshDelivery(true);
  };
  api.onTab = function (tab) {
    if (tab !== 'today') closeActions();
    else if (actionMenu && !actionMenu.hidden) renderActions();
    if (deliveryHost) {
      deliveryHost.style.display=tab==='reminders'?'':'none';
      if(deliveryOwner!==ownerId()){
        deliveryOwner=ownerId();
        selectDelivery(null);
      }
    }
    if(tab==='reminders')api.refreshDelivery(false);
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
    var all=create('button','np-overview-refresh','Все напоминания');all.type='button';all.id='np-delivery-all';all.hidden=true;
    all.addEventListener('click',function(){selectDelivery(null);api.refreshDelivery(true);});
    var entries = create('div');
    entries.id = 'np-delivery-entries';
    outer.append(state, refresh, all, entries);
    outer.addEventListener('toggle', function () {
      if (outer.open) api.refreshDelivery(false);
    });
    host.parentNode.insertBefore(outer, host);
    deliveryHost = outer;
  }

  function boot() {
    var host = document.getElementById('today-quick-entry');
    if (host) addQuickCenter(host);
    addDelivery(document.getElementById('reminders-list'));
    api.onTab(typeof window.currentTab === 'string'
      ? window.currentTab : (document.body.dataset.npView || 'today'));
  }

  var css = create('style');
  css.textContent =
    '.np-overview-muted{font-size:12px;opacity:.78;overflow-wrap:anywhere}' +
    '#np-actions-menu[hidden],#np-delivery-history[hidden],#np-delivery-all[hidden]{display:none!important}' +
    '#np-actions-menu{grid-column:1/-1;display:block;min-width:0;max-height:min(65vh,560px);' +
    'overflow-y:auto;overscroll-behavior:contain;padding:10px;border:1px solid var(--border);' +
    'border-radius:12px;background:var(--bg)}' +
    '.np-action-searchbar{display:flex;flex-wrap:wrap;align-items:center;gap:7px;' +
    'position:sticky;top:-10px;padding:4px 0 10px;background:var(--bg);z-index:1}' +
    '.np-action-search{flex:1 1 175px;min-width:0;min-height:40px;' +
    'border:1px solid var(--border);border-radius:9px;padding:8px 11px;' +
    'background:var(--secondary);color:var(--text);font:inherit;font-size:13px;' +
    'text-align:left;cursor:pointer}' +
    '.np-action-searchbar .np-overview-muted{white-space:nowrap}' +
    '#np-actions-menu .np-assistant-entry{display:block;width:100%;box-sizing:border-box;' +
    'min-height:44px;margin:0 0 10px;padding:10px 12px;text-align:left;font-weight:700;' +
    'white-space:normal;overflow-wrap:anywhere;border:1px solid var(--border);' +
    'border-radius:9px;background:var(--secondary);color:var(--text)}' +
    '.np-action-section{margin:0 0 8px;border-bottom:1px solid var(--border);padding:0 0 5px}' +
    '.np-action-heading{font-size:13px;font-weight:700;min-height:34px;padding:7px 3px;' +
    'cursor:pointer;color:var(--text);list-style-position:inside}' +
    '.np-action-section:not([open]) .np-action-heading{opacity:.84}' +
    '.np-action-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:5px}' +
    '.np-action-item{display:grid!important;grid-template-columns:minmax(0,1fr) 40px;' +
    'min-height:40px;min-width:0;align-items:stretch;border:1px solid var(--border);' +
    'border-radius:9px;overflow:hidden;background:var(--secondary)}' +
    '.np-action-item .np-overview-action{display:block!important;width:100%;height:auto;' +
    'box-sizing:border-box;min-width:0!important;min-height:40px!important;padding:7px 9px!important;' +
    'text-align:left;border:0!important;border-radius:0!important;font-size:13px!important;' +
    'line-height:1.2;overflow-wrap:anywhere;white-space:normal}' +
    '.np-action-item .np-action-favorite{display:flex!important;align-items:center;' +
    'justify-content:center;min-width:40px;min-height:40px;padding:0!important;' +
    'border:0;border-left:1px solid var(--border);border-radius:0!important;' +
    'background:transparent;color:var(--text);font:inherit;font-size:18px;cursor:pointer}' +
    '.np-action-favorite[aria-pressed=true]{color:var(--link)}' +
    '@media(min-width:580px){.np-action-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}' +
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

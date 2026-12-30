/* Personal drafts and durable foreground outbox. No favorite-tab navigation. */
(function () {
  'use strict';
  const W = window.NPWorkspace = {};
  const BLOCKS = ['reminders','upcoming_plans','week_overview','todos','birthdays','weather','shared','countdown','since','fx','time','qr','ocr','overdue','calendar_events','upcoming_subscriptions','separator1','separator2','separator3','separator4','separator5','separator6','separator7','separator8','separator9','separator10','separator11','separator12','separator13'];
  const LABELS = ['Напоминания','Ближайшие планы','Моя неделя','Задачи','Дни рождения','Погода','Общий список','Отсчёты','С даты прошло','Валюты','Расчёт времени','QR','Текст с изображения','Просроченные задачи','Ближайшие события','Ближайшие платежи','Разделитель 1','Разделитель 2','Разделитель 3','Разделитель 4','Разделитель 5','Разделитель 6','Разделитель 7','Разделитель 8','Разделитель 9','Разделитель 10','Разделитель 11','Разделитель 12','Разделитель 13'];
  const ROOTS = ['shared-quantity-sheet','shared-template-sheet','shared-group-sheet','colleagues-sheet','colleague-import-sheet','qc-overlay','modal-overlay','rec-overlay','bday-overlay','subs-overlay','exp-overlay','mtr-add-overlay','mtr-overlay','shop-edit-overlay','wd-ed-ov','qadd-ov','inbox-list','notes-list','todos-list','shop-list','shared-list','cd-box','watch-list','expenses-list','subs-list','birthdays-list','checks-list','checks2-list','translator-list','gpt-list','recall-list','words-list','qa-list','dev-list'];
  const ROOT_IDS = new Set(ROOTS);
  const ROOT_SELECTOR = ROOTS.map(id => '#' + id).join(',');
  // Dates, currencies and other form defaults are not unfinished records.
  const CONTENT = {
    'shared-quantity-sheet': /^sh-quantity-(value|custom)$/ ,
    'shared-template-sheet': /^shared-template-title$/ ,
    'shared-group-sheet': /^sh-group-name$/ ,
    'colleagues-sheet': /^colleague-(name|position|contact|notes)$/ ,
    'qc-overlay': /^(qc-text|qc-tags|qc-list-custom)$/,
    'modal-overlay': /^(rem-text|rem-geo-coords|rem-geo-name)$/,
    'rec-overlay': /^rec-text$/,
    'bday-overlay': /^bday-(name|day|year|gifts)$/,
    'subs-overlay': /^subs-f-(name|amount)$/,
    'exp-overlay': /^exp-f-(amount|note)$/,
    'mtr-add-overlay': /^mtr-a-(name|tariff|init)$/,
    'mtr-overlay': /^mtr-r-[0-9]+$/,
    'shop-edit-overlay': /^shop-edit-text$/,
    'wd-ed-ov': /^wd-ed-(w|d|e|s)$/,
    'cd-box': /^cd-(title|date)$/,
    'qadd-ov': /^qadd-in$/,
    'inbox-list': /^inbox-text$/,
    'translator-list': /^translator-input$/
  };
  // Static identifiers also classify old drafts before their controls are in the DOM.
  // These controls own their state outside record drafts (the timer moves into the workout list).
  const NON_DRAFT_FIELDS = /^(rest-(minutes|seconds|auto)|bday-search)$/;
  const SETTINGS = /^(ym-playlist|sh-add-(quantity|unit|unit-custom)|sh-quantity-unit|ec-type|td-cat|dr-f|.*-(sort|filter)|todos-autoclean-(on|days)|subs-f-(id|cur|period|day|month|n|next|rb)|wt-(int|kind)|gpt-model|sh-new-kind|remind-(dt|daily)-[0-9]+)$/;
  const DRAFT_TABS = new Set(['today','dayplans','reminders','inbox','notes','todos','shop','shared','colleagues','subs','expenses','birthdays','meters','watch','words','checks','checks2','translator','qa']);
  const CREATE = new Set(['/api/notes','/api/todos','/api/reminders','/api/shop','/api/expenses','/api/subs','/api/birthdays','/api/countdowns','/api/meters','/api/shared','/api/watch','/api/words','/api/reminders/recurring','/api/checks/create','/api/checks/add','/api/checks/sub_add','/api/checks/set_kind']);
  let stopped = false;
  let bootUID, prefix, nativeFetch, dbPromise, writes = 0, flushing = false, restoreTimer, filesTimer, filePending = 0, filesScheduled = false, filesReady = false, filesRestored = false;
  let prefs = {today:{order:[],hidden:[],compact:false}}, prefsBusy = false, prefsDirty = false;
  let revision = '', deferred = false, refreshing = false, refreshSkipped = false;
  let lastQueued = 0, filesChain = Promise.resolve(), pendingPrefs;
  const intents = new Map();
  const sending = new Map();
  const $ = id => document?.getElementById(id);
  function owner() { const n = Number(window.Telegram?.WebApp?.initDataUnsafe?.user?.id); return Number.isSafeInteger(n) && n > 0 ? n : null; }
  function owned() { return !stopped && !!bootUID && owner() === bootUID; }
  function notify(s) { if (typeof window.toast === 'function') window.toast(s); }
  function key() { if (!window.crypto?.getRandomValues) throw Error('Для сохранения открыть Mini App по HTTPS'); const b = new Uint8Array(16); crypto.getRandomValues(b); return Array.from(b, n => n.toString(16).padStart(2,'0')).join(''); }
  function read(name, fallback) { try { return JSON.parse(localStorage.getItem(prefix + name)) ?? fallback; } catch (_) { return fallback; } }
  function write(name, value) { if (!owned()) throw Error('Открыть приложение заново для входа'); try { localStorage.setItem(prefix + name,JSON.stringify(value)); } catch (_) { status('Черновик не сохранён: хранилище недоступно'); throw Error('Хранилище недоступно. Текст остаётся в форме'); } }
  function database() {
    if (!owned()) return Promise.reject(Error('Нет подтверждённого пользователя'));
    if (!dbPromise) dbPromise = new Promise((resolve,reject) => {
      if (!window.indexedDB) { reject(Error('На этом устройстве недоступно сохранение без связи')); return; }
      const request = indexedDB.open('npcore_workspace_v1',1);
      request.onupgradeneeded = () => request.result.createObjectStore('entries',{keyPath:'id'});
      request.onsuccess = () => { const db = request.result; db.onversionchange = () => { db.close(); dbPromise = null; }; resolve(db); };
      request.onerror = () => { dbPromise = null; reject(request.error); };
      request.onblocked = () => reject(Error('Закрыть другие окна приложения и повторить'));
    });
    return dbPromise;
  }
  async function transaction(mode, run, foreground = true) {
    const db = await database();
    // Запись фонового кэша чтения не должна блокировать обновление
    // интерфейса; реальные изменения данных и черновиков учитываются.
    const writing = mode === 'readwrite' && foreground;
    if (writing) writes++;
    try { return await new Promise((resolve,reject) => {
      const tx = db.transaction('entries',mode); let value;
      tx.oncomplete = () => resolve(value); tx.onerror = tx.onabort = () => reject(tx.error || Error('Черновик не сохранён'));
      try { const r = run(tx.objectStore('entries')); if (r) r.onsuccess = () => { value = r.result; }; } catch (e) { tx.abort(); reject(e); }
    }); } finally { if (writing) writes--; }
  }
  const put = entry => transaction('readwrite',s => s.put(entry),
    entry.kind !== 'read-cache');
  const del = id => transaction('readwrite',s => s.delete(id));
  async function operation(id) {
    const op = await transaction('readonly',s => s.get(id));
    return owned() && op?.uid === bootUID && op.kind === 'operation' ? op : null;
  }
  // A late response must never reinsert a request removed by the user.
  async function updateOperation(op) {
    let updated = false;
    await transaction('readwrite',store => {
      const request = store.get(op.id);
      request.onsuccess = () => {
        if (owned() && request.result?.uid === bootUID && request.result.token === op.token) {
          store.put(op); updated = true;
        }
      };
    });
    return updated;
  }
  async function operations() { if (!owned()) return []; const entries = await transaction('readonly',s => s.getAll()); return owned() ? entries.filter(x => x.uid === bootUID && x.kind === 'operation').sort((a,b) => a.created-b.created) : []; }
  W.operations = operations; W.isWriting = () => writes > 0 || flushing || sending.size > 0 || filePending > 0 || filesScheduled;
  function contentEntries(rootID, value) {
    return Object.entries(value || {}).filter(([id,v]) => {
      if (CONTENT[rootID] ? !CONTENT[rootID].test(id) : SETTINGS.test(id) || /^(rem|rec)-link-/.test(id)) return false;
      const el = $(id);
      if (!CONTENT[rootID] && el && (el.tagName === 'SELECT' || ['checkbox','radio'].includes(el.type))) return false;
      return typeof v === 'string' && !!v.trim();
    });
  }
  function hasContent(rootID, id, value) {
    if (rootID === 'bday-overlay' && id.endsWith(':new')) return Boolean(
      String(value['bday-name'] || '').replace(/^\s*др\.?\s*[:–—-]?\s*$/i,'').trim() ||
      String(value['bday-year'] || '').trim() || String(value['bday-gifts'] || '').trim());
    if (rootID === 'shared-group-sheet' && Object.entries(value).some(([key,checked])=>key.startsWith('sh-group-item-') && checked===true)) return true;
    return contentEntries(rootID,value).length > 0 || rootID === 'qc-overlay' && id.startsWith('qc-overlay:todo:') &&
      (Boolean(value['qc-subtasks']?.trim()) || Boolean(value['qc-deadline']) || Boolean(value['qc-priority'] && value['qc-priority'] !== 'normal'));
  }
  function hasDraftFiles(id) {
    if (id.startsWith('qc-overlay:') && id.endsWith(':new')) return !!window._qcDrafts?.[id.split(':')[1]]?.files?.length;
    return id === 'qadd-ov' && (metadata().length > 0 || typeof _qaFiles !== 'undefined' && _qaFiles.length > 0);
  }
  function editContext(id) { return /:(?!new$)[0-9]+$/.test(id) && !id.startsWith('shared-list:') || id.startsWith('wd-ed-ov:') && !id.endsWith(':new'); }
  W.drafts = () => {
    if (!owned()) return {};
    const all = read('drafts',{}), previous = all['translator-list'];
    if (previous) {
      const text = previous.fields?.['translator-input'];
      if (typeof text !== 'string' || !text.trim()) delete all['translator-list'];
      else all['translator-list'] = Object.assign({},previous,{fields:{'translator-input':text},
        baseline:{'translator-input':previous.baseline?.['translator-input'] || ''},title:'Переводчик'});
    }
    let cleaned = previous && JSON.stringify(previous) !== JSON.stringify(all['translator-list']);
    for (const [id,draft] of Object.entries(all)) {
      const rootID = draft.root || id.split(':')[0];
      if (!ROOTS.includes(rootID)) continue;
      // Remove only independently managed controls from old snapshots, preserving real input.
      for (const values of [draft.fields,draft.baseline]) {
        for (const field of Object.keys(values || {})) if (NON_DRAFT_FIELDS.test(field)) { delete values[field]; cleaned = true; }
      }
      if (rootID === 'colleague-import-sheet' && draft.importData?.recognitionJob) continue;
      if (rootID === 'shared-group-sheet' && draft.groupIntent?.uncertain || rootID === 'shared-quantity-sheet' && draft.quantityIntent?.uncertain || rootID === 'colleagues-sheet' && draft.manualCreateIntent?.uncertain) continue;
      if (editContext(id)) {
        const value = draft.fields || {}, baseline = draft.baseline;
        // Preserve deletions and changed companion fields, but not a saved copy of
        // an untouched record or legacy settings with no record content.
        const contentField = Object.keys(value).some(field => CONTENT[rootID] ? CONTENT[rootID].test(field) : !SETTINGS.test(field));
        const changed = baseline && Object.entries(value).some(([field,v]) => v !== baseline[field]);
        const changedKnown = baseline && Object.entries(value).some(([field,v]) =>
          Object.hasOwn(baseline,field) && v !== baseline[field]);
        if ((baseline && !changed || !contentField && !changedKnown) && !draft.items?.length && !hasDraftFiles(id)) {
          delete all[id]; cleaned = true;
        }
        continue;
      }
      // Wait for IndexedDB before deciding whether an old empty text draft has files.
      if ((rootID === 'qc-overlay' || rootID === 'qadd-ov') && !filesRestored) continue;
      if (!hasContent(rootID,id,draft.fields || {}) && !draft.items?.length && !hasDraftFiles(id)) { delete all[id]; cleaned = true; }
    }
    if (cleaned) { try { write('drafts',all); } catch (_) {} }
    return all;
  };
  // The Today shortcut points to an actual unsent draft, not an outbox
  // operation or an import whose result is still being reconciled.
  W.latestResumableDraft = function () {
    if (!owned() || !filesReady) return null;
    let entries;
    try { entries=Object.entries(W.drafts()); } catch (_) { return null; }
    return entries.filter(([id,draft]) => {
      if (!draft || !ROOTS.includes(id.split(':')[0]) || draft.root !== id.split(':')[0]) return false;
      if (draft.importData?.recognitionJob || draft.groupIntent?.uncertain ||
          draft.quantityIntent?.uncertain || draft.manualCreateIntent?.uncertain) return false;
      return Number.isFinite(draft.updated);
    }).sort((a,b) => b[1].updated-a[1].updated)[0]?.[0] || null;
  };
  function context(root) {
    if (root.id === 'shared-quantity-sheet') return root.id + ':' + root.dataset.list + ':' + root.dataset.record;
    if (root.id === 'shared-group-sheet') return root.id + ':' + root.dataset.list + ':' + root.dataset.record;
    if (root.id === 'colleagues-sheet') return root.id + ':' + (root.dataset.record || 'new');
    if (root.id === 'qc-overlay') return root.id + ':' + (window._qcMode || 'note') + ':' + (window._qcEditNoteId || window._qcEditTodoId || 'new');
    if (root.id === 'modal-overlay') return root.id + ':' + (typeof editingRemId !== 'undefined' && editingRemId || 'new');
    if (root.id === 'bday-overlay') return root.id + ':' + (typeof _editingBdayIdx !== 'undefined' && _editingBdayIdx !== null ? _editingBdayIdx : 'new');
    if (root.id === 'shop-edit-overlay') return root.id + ':' + (typeof _shopEditId !== 'undefined' && _shopEditId || 'new');
    if (root.id === 'subs-overlay') return root.id + ':' + ($('subs-f-id')?.value || 'new');
    if (root.id === 'exp-overlay') return root.id + ':' + (typeof _expEditId !== 'undefined' && _expEditId || 'new');
    if (root.id === 'mtr-add-overlay') return root.id + ':' + (typeof _mtrEditId !== 'undefined' && _mtrEditId || 'new');
    if (root.id === 'wd-ed-ov') return root.id + ':' + (typeof _wdEdMode !== 'undefined' && _wdEdMode || 'new');
    if (root.id === 'cd-box') return root.id + ':' + ($('cd-form')?.dataset.open || 'new');
    if (root.id === 'shared-list') return root.id + ':' + (typeof _shOpen !== 'undefined' && _shOpen || 'overview');
    return root.id;
  }
  function visible(root) {
    if (!root || root.style.display === 'none') return false;
    if (root.id === 'shared-group-sheet' || root.id === 'colleagues-sheet' || root.id === 'colleague-import-sheet' || root.id === 'shared-template-sheet' || root.id === 'shared-quantity-sheet') return root.isConnected;
    if (root.id === 'recall-list') return typeof currentTab !== 'undefined' && currentTab === 'search';
    if (root.id.endsWith('-list')) return typeof currentTab !== 'undefined' && root.id === currentTab + '-list';
    if (root.id === 'cd-box') return typeof currentTab !== 'undefined' && currentTab === 'today';
    return root.classList.contains('show') || root.style.display === 'flex';
  }
  // НП: Переобрабатываем лишь изменённые формы вместо полного обхода на
  // НП: каждое обновление карточки, CSS-класса или вспомогательного блока.
  function affectedWorkspaceMutations(changes) {
    const ids = new Set();
    let today = false;
    for (const change of changes) {
      const target = change.target?.nodeType === 1 ? change.target : change.target?.parentElement;
      if (change.type === 'attributes') {
        if (target && ROOT_IDS.has(target.id)) {
          ids.add(target.id);
          if (target.id.endsWith('-list') && change.attributeName === 'style') today = true;
        }
        continue;
      }
      const parentRoot = target?.closest?.(ROOT_SELECTOR);
      if (parentRoot) ids.add(parentRoot.id);
      if (target?.closest?.('[data-today-rates]')) today = true;
      for (const node of [...change.addedNodes, ...change.removedNodes]) {
        if (node.nodeType !== 1) continue;
        if (ROOT_IDS.has(node.id)) ids.add(node.id);
        // Вставка целого редактора вне уже известной формы.
        if (!parentRoot) node.querySelectorAll?.(ROOT_SELECTOR).forEach(el => ids.add(el.id));
        if (!today && (node.matches?.('[data-workspace-block]') ||
                       node.querySelector?.('[data-workspace-block]'))) today = true;
      }
    }
    return {ids,today};
  }
  function fields(root) {
    const result = {};
    root.querySelectorAll('input[id],textarea[id],select[id]').forEach(el => {
      if (NON_DRAFT_FIELDS.test(el.id)) return;
      if (root.id === 'translator-list' && el.id !== 'translator-input') return;
      if (root.id === 'qc-overlay' && ['qc-priority','qc-deadline','qc-subtasks'].includes(el.id) && window._qcMode !== 'todo') return;
      if (['password','file','hidden'].includes(el.type) && !/^(rem|rec)-link-(kind|id|key)$/.test(el.id) || el.readOnly || /^vault|^totp|^vlt|^pg-/i.test(el.id)) return;
      result[el.id] = el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value;
    });
    return result;
  }
  function metadata() {
    return typeof _qaItems !== 'undefined' ? _qaItems.map(it => {
      if (!it.draftCardId && window.crypto?.getRandomValues) it.draftCardId=key();
      return Object.fromEntries(Object.entries(it).filter(([k]) => !['files','targets','err','target_loading'].includes(k)));
    }) : [];
  }
  function apply(root, data) {
    Object.entries(data.fields || {}).forEach(([id,value]) => {
      if (NON_DRAFT_FIELDS.test(id)) return;
      if (root.id === 'translator-list' && id !== 'translator-input') return;
      const el = $(id); if (!el || !root.contains(el)) return;
      if (typeof value === 'boolean') el.checked = value; else el.value = value;
    });
    if (root.id === 'colleagues-sheet') {root._manualCreateIntent=data.manualCreateIntent;root._applyManualIntent?.();}
    if (root.id === 'shared-quantity-sheet') {root._quantityIntent=data.quantityIntent;root._applyQuantityIntent?.();}
    if (root.id === 'shared-list') window.shAddUnit?.();
    if (root.id === 'shared-group-sheet') {root._groupIntent=data.groupIntent;root._applyGroupIntent?.();}
    if (root.id === 'qadd-ov' && data.items && typeof _qaItems !== 'undefined') {
      _qaItems = data.items.map((it,i) => Object.assign({},it,{files:_qaItems[i]?.files || []}));
      window._qaNoAi = data.noAi || false; _qaRender();
    }
    if (root.id === 'qc-overlay') {
      window.NPRecords?.restoreSteps(root,data);
      if ($('qc-list-custom')) $('qc-list-custom').style.display = $('qc-list')?.value === '__custom' ? '' : 'none';
      window._qcCaptureDraft?.();
    }
    if (root.id === 'modal-overlay') { if ($('rem-link-caption')) $('rem-link-caption').textContent = $('rem-link-kind')?.value ? 'Связано: ' + ({note:'Заметка',todo:'Задача'}[$('rem-link-kind').value] || 'Запись') + ' №' + $('rem-link-id').value : ''; if (typeof _syncCalFromInput === 'function') _syncCalFromInput(); if (typeof _updateRemDow === 'function') _updateRemDow(); }
    if (root.id === 'rec-overlay') { if (typeof onRecurringKindChange === 'function') onRecurringKindChange('rec'); const link=window.NPRecords?.reminderLink('rec'); if ($('rec-link-caption')) $('rec-link-caption').textContent=link ? 'Связано: запись №'+link.id : ''; }
    if (root.id === 'translator-list') window.translatorChanged?.();
    if (root.id === 'recall-list' && typeof _rcGrow === 'function' && $('rc-in')) _rcGrow($('rc-in'));
    if (root.id === 'subs-overlay' && typeof subsSyncForm === 'function') subsSyncForm();
  }
  W.snapshot = function (root, typed = false) {
    if (!owned() || !visible(root)) return;
    if (root.id === 'colleague-import-sheet') { root._captureImport?.(); return; }
    if (root.id === 'shared-template-sheet') { root._captureTemplate?.(); return; }
    activate(root);
    if (typed) root._workspaceAcknowledged = false;
    else if (root._workspaceAcknowledged) return;
    const id = root._workspaceContext, value = fields(root), all = W.drafts();
    if (!id || !Object.keys(value).length) return;
    const previous = all[id];
    const hasFiles = hasDraftFiles(id), baseline = previous?.baseline || root._workspaceBaseline;
    // НП: Автоснимок при смене вкладки/фокуса не создаёт черновик открытого ДР без ввода пользователя.
    if (root.id === 'bday-overlay' && editContext(id) && !previous && !typed) return;
    if (!typed && root.querySelector('[data-restore-draft]')) return;
    const unchangedEdit = editContext(id) && JSON.stringify(value) === JSON.stringify(baseline);
    const emptyNew = !editContext(id) && !hasContent(root.id,id,value);
    const pendingGroup = root.id === 'shared-group-sheet' && root._groupIntent?.uncertain || root.id === 'shared-quantity-sheet' && root._quantityIntent?.uncertain || root.id === 'colleagues-sheet' && root._manualCreateIntent?.uncertain;
    if (!hasFiles && !pendingGroup && (unchangedEdit || emptyNew)) {
      if (previous && !((root.id === 'qc-overlay' || root.id === 'qadd-ov') && !filesRestored)) { delete all[id]; try { write('drafts',all); } catch (_) {} badge(); }
      return;
    }
    if (!typed && !previous && !hasFiles && !pendingGroup && JSON.stringify(value) === JSON.stringify(root._workspaceBaseline)) return;
    if (previous && (root.id !== 'colleagues-sheet' || JSON.stringify(previous.manualCreateIntent)===JSON.stringify(root._manualCreateIntent)) && (root.id !== 'shared-quantity-sheet' || JSON.stringify(previous.quantityIntent)===JSON.stringify(root._quantityIntent)) && (root.id !== 'shared-group-sheet' || JSON.stringify(previous.groupIntent) === JSON.stringify(root._groupIntent)) && JSON.stringify(value) === JSON.stringify(previous.fields) && (root.id !== 'qadd-ov' || JSON.stringify(metadata()) === JSON.stringify(previous.items))) return;
    all[id] = {fields:value,baseline:previous?.baseline || root._workspaceBaseline,updated:Date.now(),root:root.id,title:root.querySelector('h2,h3')?.textContent || root.id,items:root.id === 'qadd-ov' ? metadata() : undefined,noAi:window._qaNoAi};
    if(root.id==='qc-overlay' && window._qcMode==='todo'){try{all[id].subtasks=window.NPRecords?.stepsFields();all[id].subtasksBaseline=previous?.subtasksBaseline || root._recordSubtasks;}catch(_) {}}
    if (root.id === 'colleagues-sheet') all[id].manualCreateIntent=root._manualCreateIntent;
    if (root.id === 'shared-quantity-sheet') all[id].quantityIntent=root._quantityIntent;
    if (root.id === 'shared-group-sheet') all[id].groupIntent = root._groupIntent;
    try { write('drafts',all); } catch (_) {} badge();
  };
  W.quickCheckpoint = async function () {
    const root=$('qadd-ov');
    if (!owned() || !visible(root)) throw Error('Открой MiniApp заново');
    // Unlike ordinary autosave, a save checkpoint must surface failures.
    const all=W.drafts();
    if (metadata().length) {
      all['qadd-ov']={fields:fields(root),baseline:root._workspaceBaseline,
        root:root.id,title:'Умный ввод',items:metadata(),noAi:window._qaNoAi,updated:Date.now()};
    } else delete all['qadd-ov'];
    write('drafts',all);
    await W.persistFiles();
  };
  W.formOpened = function (id) { const root = $(id); if (root) { window.hideFabPopover?.(); root.querySelector('[data-restore-draft]')?.remove(); root._workspaceAcknowledged = false; root._workspaceGeneration = (root._workspaceGeneration || 0) + 1; root._workspaceContext = null; root._workspaceField = null; root._workspaceTextEdited = false; activate(root); } };
  W.saveColleagueImport = function (data) {
    const all = W.drafts();
    if (!data.items.length && !data.recognitionJob) {if(all['colleague-import-sheet']?.importData?.recognitionJob){delete all['colleague-import-sheet'];write('drafts',all);badge();}return;}
    all['colleague-import-sheet'] = {root:'colleague-import-sheet',title:'Импорт коллег',fields:{},items:data.items,importData:data,updated:Date.now()};
    write('drafts',all); badge();
  };
  W.saveSharedTemplateDraft = function(data) {const all=W.drafts();all['shared-template-sheet']={root:'shared-template-sheet',title:'Шаблон общего списка',fields:{'shared-template-title':data.title},templateData:data,updated:Date.now()};write('drafts',all);badge();};
  W.captureAll = () => ROOTS.forEach(id => { const root = $(id); if (root) W.snapshot(root); });
  function activate(root) {
    if (!owned() || !visible(root)) return;
    if (root.id === 'colleague-import-sheet' || root.id === 'shared-template-sheet') return;
    const id = context(root), node = root.querySelector('input[id],textarea[id],select[id]');
    if (root._workspaceContext === id && root._workspaceField === node) return;
    // Постнов Никита
    // Сохраняем текущий ввод Android при повторной активации формы черновиков.
    const activeReminder = root.id === 'modal-overlay' && document.activeElement?.id === 'rem-text' && root._workspaceTextEdited;
    root._workspaceAcknowledged = false; root._workspaceContext = id; root._workspaceField = node; root._workspaceBaseline = fields(root);
    if (activeReminder) return;
    const draft = W.drafts()[id]; if (!draft) return;
    const isEdit = editContext(id);
    if (isEdit && !draft.items?.length && !draft.subtasks && !draft.groupIntent && !draft.quantityIntent && !draft.manualCreateIntent && !hasDraftFiles(id) && Object.keys(draft.fields || {}).length &&
        Object.entries(draft.fields).every(([field,value]) => root._workspaceBaseline[field] === value)) {
      // A saved edit left by an older client is identical to the record just opened.
      // Never match a new draft by text: duplicate records can be intentional.
      clearDraft(id).catch(() => {}); return;
    }
    if (isEdit && JSON.stringify(draft.baseline) !== JSON.stringify(root._workspaceBaseline)) {
      if (!root.querySelector('[data-restore-draft]')) {
        const button = document.createElement('button'); button.type = 'button'; button.dataset.restoreDraft = '1'; button.textContent = 'Вернуть мой черновик';
        button.onclick = () => { draft.baseline = root._workspaceBaseline; const all = W.drafts(); all[id] = draft; write('drafts',all); apply(root,draft); button.remove(); };
        (root.querySelector('.modal,.workspace-sheet-box') || root).appendChild(button);
      }
      return;
    }
    apply(root,draft);
  }
  async function clearDraft(id) { ROOTS.forEach(rootID => { const root = $(rootID); if (root?._workspaceContext === id) root._workspaceBaseline = fields(root); }); const all = W.drafts(); if (all[id]) { delete all[id]; write('drafts',all); } await badge(); }
  W.saveCheckpoint = rootID => {
    const root = $(rootID);
    if (!owned() || !visible(root)) return null;
    W.snapshot(root);
    const id = root._workspaceContext;
    return {root, id, fields:JSON.stringify(fields(root)), generation:root._workspaceGeneration,
      draft:JSON.stringify(W.drafts()[id])};
  };
  W.acknowledgeSaved = checkpoint => {
    if (!checkpoint || !owned()) return;
    const {root,id,generation} = checkpoint;
    if (root._workspaceContext === id && root._workspaceGeneration === generation &&
        JSON.stringify(fields(root)) === checkpoint.fields) {
      root.querySelector('[data-restore-draft]')?.remove();
      root._workspaceAcknowledged = true;
      return clearDraft(id).catch(() => {});
    }
    // The form may have been closed while the server was saving. Clear only
    // the exact stored draft submitted, not a newer edit or a reopened form.
    if (!visible(root) && checkpoint.draft && JSON.stringify(W.drafts()[id]) === checkpoint.draft)
      return clearDraft(id).catch(() => {});
  };
  W.fieldCheckpoint = input => {
    const root = input?.closest(ROOT_SELECTOR);
    if (!owned() || !root || !visible(root)) return null;
    W.snapshot(root);
    return {root, id:root._workspaceContext, field:input.id, value:input.value};
  };
  W.acknowledgeField = (checkpoint, remaining = '') => {
    if (!owned() || !checkpoint) return;
    const {root,id,field,value} = checkpoint;
    const all = W.drafts(), draft = all[id];
    // A render can replace the input during the network request. Compare the
    // stored field, rather than clearing the entire form or the new input.
    if (!draft || draft.fields?.[field] !== value) return;
    const input = $(field);
    if (root._workspaceContext === id && root.contains(input) &&
        (input.value === value || input.value === '')) input.value = remaining;
    draft.fields[field] = remaining;
    if (draft.baseline) draft.baseline[field] = '';
    if (!hasContent(root.id,id,draft.fields) && !draft.items?.length && !hasDraftFiles(id)) delete all[id];
    try { write('drafts',all); badge(); } catch (_) {}
  };
  function reconcileBirthdayEdits(rows) {
    if (!owned() || !Array.isArray(rows) || visible($('bday-overlay'))) return;
    const all = W.drafts();
    let changed = false;
    for (const [id,draft] of Object.entries(all)) {
      const match = /^bday-overlay:(\d+)$/.exec(id);
      if (!match || draft.root !== 'bday-overlay' || draft.items?.length) continue;
      const row = rows.find(item => item?.idx === Number(match[1]));
      if (!row) continue;
      const saved = {'bday-name':String(row.name || ''),'bday-day':String(row.day || ''),
        'bday-month':String(row.month || 1),'bday-year':String(row.birth_year || ''),
        'bday-gifts':(Array.isArray(row.gifts) ? row.gifts : []).join('\n')};
      if (Object.keys(draft.fields || {}).length === Object.keys(saved).length &&
          Object.entries(saved).every(([field,value]) => draft.fields[field] === value)) {
        delete all[id]; changed = true;
      }
    }
    if (changed) { try { write('drafts',all); badge(); } catch (_) {} }
  }
  W.clearContext = rootID => { const root = $(rootID); if (rootID === 'colleague-import-sheet' || rootID === 'shared-template-sheet') return clearDraft(rootID); if (root?._workspaceContext) clearDraft(root._workspaceContext).catch(() => {}); };
  function bundleFile(entry) { return {file:entry.file.slice(0,entry.file.size,entry.file.type),name:entry.file.name,type:entry.file.type,modified:entry.file.lastModified}; }
  function unpack(entry) { const file = new File([entry.file],entry.name,{type:entry.type,lastModified:entry.modified}); return {key:typeof _draftFileSequence !== 'undefined' ? ++_draftFileSequence : Date.now(),file,url:entry.type.startsWith('image/') ? URL.createObjectURL(file) : ''}; }
  W.persistFiles = function () {
    if (!owned()) return Promise.resolve();
    if (!filesReady) return W.ready ? W.ready.then(() => W.persistFiles()) : Promise.resolve();
    W.captureAll();
    const qc = Object.fromEntries(Object.entries(window._qcDrafts || {}).map(([mode,d]) => [mode,Object.assign({},d,{files:(d.files || []).map(bundleFile)})]));
    metadata(); // Keep the file snapshot tied to the same draft card IDs.
    const items = typeof _qaItems !== 'undefined' ? _qaItems.map(it => Object.assign({},it,{files:(it.files || []).map(bundleFile),targets:undefined})) : [];
    const files = typeof _qaFiles !== 'undefined' ? _qaFiles.map(bundleFile) : [];
    const value = {id:prefix+'files',uid:bootUID,kind:'draft-files',qc,items,files,quickCards:true};
    filePending++;
    filesChain = filesChain.catch(() => {}).then(() => put(value)).finally(() => { filePending--; });
    return filesChain.catch(e => { status('Файлы черновика не сохранены'); notify(e.message || 'Файлы остаются в форме'); throw e; });
  };
  W.scheduleFiles = () => { clearTimeout(filesTimer); filesScheduled = true; filesTimer = setTimeout(() => { filesScheduled = false; W.persistFiles().catch(() => {}); },0); };
  async function restoreFiles() {
    const saved = await transaction('readonly',s => s.get(prefix+'files')); if (!saved || !owned()) return;
    Object.entries(saved.qc || {}).forEach(([mode,d]) => { const existing = window._qcDrafts[mode]; const restored = Object.assign({},d,{files:(d.files || []).map(unpack)}); if (existing) { existing.files = restored.files.concat(existing.files || []); } else window._qcDrafts[mode] = restored; });
    const quickDraft = read('drafts',{})['qadd-ov'];
    if (typeof _qaItems !== 'undefined') {
      const restored = (saved.items || []).map(it => Object.assign({},it,{files:(it.files || []).map(unpack)}));
      // New-format file snapshots are subordinate to the current card list:
      // a killed WebView may leave an older IndexedDB snapshot after the
      // acknowledged card has already been removed from the local draft.
      if (!_qaItems.length && saved.quickCards && quickDraft?.items) {
        _qaItems = quickDraft.items.map((it,i)=>{
          const matching = it.draftCardId ? restored.find(row=>row.draftCardId===it.draftCardId) : restored[i];
          return {...it,files:matching&&(it.draftCardId||matching.type===it.type&&matching.text===it.text) ? matching.files : []};
        });
      } else if (!_qaItems.length && !saved.quickCards) _qaItems = restored;
      else _qaItems.forEach((it,i) => {
        const matching=it.draftCardId ? restored.find(row=>row.draftCardId===it.draftCardId) : restored[i];
        if(matching&&(it.draftCardId||matching.type===it.type&&matching.text===it.text))it.files=(matching.files||[]).concat(it.files||[]);
      });
    }
    if (typeof _qaFiles !== 'undefined' && (!saved.quickCards||quickDraft)) _qaFiles = (saved.files || []).map(unpack).concat(_qaFiles || []);
  }
  function status(message) { const e = $('workspace-status'); if (e && e.textContent !== message) e.textContent = message; }
  function refreshDraftBar() {
    const bar = $('workspace-bar');
    if (!bar) return;
    const tab = typeof currentTab === 'undefined' ? 'today' : currentTab;
    bar.hidden = bar.dataset.pending !== '1' || !DRAFT_TABS.has(tab);
  }
  W.refreshDraftBar = refreshDraftBar;
  async function badge() {
    if (!owned()) return; let ops; try { ops = await operations(); } catch (_) {
      if (owned()) { const bar = $('workspace-bar'); if (bar) bar.dataset.pending = '1'; refreshDraftBar(); status('Не удалось проверить очередь на устройстве'); }
      return;
    }
    if (!owned()) return;
    const button = $('workspace-drafts'); const n = Object.keys(W.drafts()).length;
    if (button) button.textContent = 'Мои черновики' + (n ? ' · '+n : '') + (ops.length ? ' · очередь '+ops.length : '');
    const bar = $('workspace-bar'); if (bar) bar.dataset.pending = n || ops.length ? '1' : '0';
    refreshDraftBar();
    window.NPMiniappNext?.refreshContinue?.();
    const sheet = $('workspace-sheet');
    if (sheet?.dataset.queue === '1') {
      const heading=sheet.querySelector('[data-queue-heading]'), info=sheet.querySelector('[data-queue-info]');
      if(heading)heading.textContent='Очередь отправки · '+ops.length;
      if(info)info.textContent=ops.length?'Записи ниже ещё не подтверждены сервером.':'Нет ожидающих отправки записей.';
    }
    if (sheet?.dataset.queue === '1') sheet.querySelectorAll('[data-operation-id]').forEach(row => {
      const op = ops.find(x => x.id === row.dataset.operationId);
      if (!op) { row.remove(); return; }
      row.querySelector('[data-operation-summary]').textContent = operationSummary(op);
      row.querySelectorAll('[data-review]').forEach(node => { node.hidden = op.state !== 'review'; });
      const correct = row.querySelector('[data-correct]'); if (correct) correct.hidden = op.state !== 'error';
      const duplicates = row.querySelector('[data-confirm-duplicates]');
      if (duplicates) duplicates.hidden = op.state !== 'error' || !op.duplicateNames?.length;
      const retry = row.querySelector('[data-retry]');
      if (retry) { retry.disabled = sending.has(op.id); retry.textContent = retry.disabled ? 'Отправляю…' : 'Отправить сейчас'; }
    });
    if (ops.length) {
      const counts = {sending:0,waiting:0,review:0,auth:0,error:0};
      for (const op of ops) counts[sending.has(op.id)?'sending':(Object.hasOwn(counts,op.state)?op.state:'waiting')]++;
      status([['Отправляю',counts.sending],['Ждут отправки',counts.waiting],['Проверить результат',counts.review],['Открыть заново',counts.auth],['Исправить',counts.error]].filter(([,n])=>n).map(([label,n])=>label+': '+n).join(' · '));
    }
    else status(navigator.onLine === false ? 'Нет связи · черновики на устройстве' : '');
  }
  W.canQueue = (path,body) => (CREATE.has(path) || /^\/api\/shared\/\d+\/items$/.test(path)) && !(path === '/api/countdowns' && body.id) && !(path === '/api/reminders' && (body.kind && body.kind !== 'once' || Object.keys(body).some(k => k.startsWith('geo_') && body[k] != null)));
  function updatePath(path,method) {
    return method === 'PUT' && /^\/api\/(notes|todos)\/[1-9]\d*$/.test(path) || method === 'PATCH' && /^\/api\/(reminders|shop|shared\/items)\/[1-9]\d*$/.test(path);
  }
  function previewRows(path,value) {
    if (path==='/api/todos' && !Array.isArray(value) && value && typeof value==='object') return Object.values(value).flat().filter(x=>x&&typeof x==='object');
    if (/^\/api\/(notes|todos|reminders|shop)$/.test(path) || /^\/api\/shared\/\d+$/.test(path)) {
      return (Array.isArray(value) ? value : Array.isArray(value?.items) ? value.items : []).filter(item=>item&&typeof item==='object');
    }
    return [];
  }
  async function previewRead(path,data,selectedOperations,confirmedReceipt) {
    const value = structuredClone(data);
    const rows = previewRows(path,value);
    // Older versions accidentally persisted these local overlays in the cache
    // even after receipt confirmation. Only an actual queued operation may mark a record.
    for(const item of rows) {
      delete item.pending_sync; delete item.pending_review;
      if(item.done_by==='Я · ждёт отправки')item.done_by='Я';
    }
    for (const op of selectedOperations || await operations()) {
      if (!op.method || op.method === 'POST' || !['waiting','auth','review'].includes(op.state)) continue;
      const id=Number(op.path.split('/').pop()), kind=op.path.split('/')[2];
      const matches=kind==='shared' ? /^\/api\/shared\/\d+$/.test(path) : path==='/api/'+kind;
      if(!matches)continue;
      const item=rows.find(x=>x.id===id);if(!item)continue;
      for(const field of ['text','tags','list','priority','deadline_at','subtasks','done','quantity','unit','plan_day','plan_time'])if(field in op.body)item[field]=structuredClone(op.body[field]);
      if(kind==='shared') {
        item.version=Number.isInteger(confirmedReceipt?.version)?confirmedReceipt.version:op.base.version+1;
        if('done' in op.body)item.done_by=op.body.done?(confirmedReceipt?'Я':'Я · ждёт отправки'):'';
      }
      if(kind==='reminders' && op.body.datetime){item.datetime_local=op.body.datetime;item.next_run_utc_ts=Math.floor(Date.parse(op.body.datetime+'+03:00')/1000);}
      if(kind==='todos' && op.body.list && !Array.isArray(value) && Array.isArray(value[op.body.list]) && Object.values(value).some(v=>Array.isArray(v)&&v.includes(item))){for(const list of Object.values(value))if(Array.isArray(list)){const index=list.indexOf(item);if(index>=0)list.splice(index,1);}value[op.body.list].push(item);}
      if(!confirmedReceipt) {
        item.pending_sync=true;
        if(op.state==='review') item.pending_review=true;
      }
    }
    return value;
  }
  W.pendingMarkup = item => item?.pending_sync ? '<span class="np-sync-label">'+(item.pending_review?'⚠ Нужно проверить синхронизацию':'⏳ Ждёт отправки')+'</span>' : '';
  async function mutationBase(path) {
    const kind=path.split('/')[2],id=Number(path.split('/').pop());
    const entries=(await transaction('readonly',store=>store.getAll())).filter(e=>e.uid===bootUID&&e.kind==='read-cache').sort((a,b)=>b.updated-a.updated);
    for(const entry of entries){
      const cachedPath=entry.id.slice((prefix+'cache:').length).split('?')[0];
      if(kind==='shared' ? !/^\/api\/shared\/\d+$/.test(cachedPath) : cachedPath!=='/api/'+kind)continue;
      const data=await previewRead(cachedPath,entry.data);
      let rows=Array.isArray(data)?data:data?.items || [];
      if(kind==='todos' && !Array.isArray(data))rows=Object.entries(data || {}).flatMap(([list,items])=>Array.isArray(items)?items.map(x=>({...x,list})):[]);
      const item=rows.find(x=>x.id===id);if(!item)continue;
      if(kind==='shared')return {version:item.version};
      const keys={notes:['text','tags'],todos:['text','list','done','priority','deadline_at','subtasks','plan_day','plan_time'],reminders:['text','next_run_utc_ts','kind'],shop:['text','done']}[kind];
      const defaults={tags:[],subtasks:[],done:false,priority:'normal',deadline_at:null};
      const base={};for(const key of keys)if(key in item || key in defaults)base[key]=item[key] ?? defaults[key];
      if(kind==='reminders' && (base.kind!=='once' || !Number.isSafeInteger(base.next_run_utc_ts)))return null;
      return base;
    }
    return null;
  }
  function cancelledResponse() { return new Response(JSON.stringify({ok:false,cancelled:true,error:'Запрос убран из очереди'}),{status:409,headers:{'Content-Type':'application/json'}}); }
  function transmit(op) {
    const running = sending.get(op.id); if (running) return running.promise;
    const job = {controller:new AbortController()};
    job.promise = sendOperation(op.id,job.controller).finally(async () => {
      if (sending.get(op.id) === job) sending.delete(op.id);
      await badge();
    });
    sending.set(op.id,job); return job.promise;
  }
  async function sendOperation(id,controller) {
    if (!owned()) throw Error('Пользователь изменился');
    const op = await operation(id);
    if (!op || controller.signal.aborted) return cancelledResponse();
    const timeout = setTimeout(() => controller.abort(),20000);
    badge();
    try {
      let path = op.method && op.method !== 'POST' ? '/api/workspace/update' : '/api/workspace/create', body;
      if (op.files) { path = '/api/workspace/attachments'; body = new FormData(); body.append('record',JSON.stringify(op.body)); op.files.forEach(file => body.append('files',file.file,file.name)); }
      else body = JSON.stringify({path:op.path,body:op.body,request_id:op.token,...(op.method && op.method!=='POST' ? {method:op.method,base:op.base} : {})});
      const response = await nativeFetch(path,{method:'POST',headers:op.files ? {} : {'Content-Type':'application/json'},body,signal:controller.signal}).finally(invalidateCoalescedReads);
      const value = await response.clone().json().catch(() => ({}));
      if (!owned()) throw Error('Пользователь изменился');
      if (response.ok && value.ok === true) {
        if(op.method && op.method!=='POST'){
          const cached=(await transaction('readonly',store=>store.getAll())).filter(entry=>entry.uid===bootUID&&entry.kind==='read-cache');
          for(const entry of cached){const path=entry.id.slice((prefix+'cache:').length).split('?')[0];const data=await previewRead(path,entry.data,[{...op,state:'waiting'}],value);if(owned())await put({...entry,data});}
        }
        window.NPRecords?.summaryDrop(); await del(op.id); deferred = true; W.refreshReadCache?.(op.path,op.body.type); return response; }
      op.state = response.status === 401 || response.status === 403 && response.headers.get('X-NPCore-Auth') === 'reopen' ? 'auth' : value.review || response.status === 409 ? 'review' : value.processing || response.status >= 500 || response.ok && value.ok !== false ? 'waiting' : 'error';
      op.error = value.error || value.detail || 'Проверить отправку'; op.attempts = (op.attempts || 0)+1;
      op.duplicateNames = response.status===422 && Array.isArray(value.duplicate_names) &&
        /^\/api\/shared\/\d+\/items$/.test(op.path) ? value.duplicate_names : [];
      return await updateOperation(op) ? response : cancelledResponse();
    } catch (e) {
      if (!owned()) throw e;
      op.state = 'waiting'; op.error = 'Нет ответа сервера. Повторю тот же запрос'; op.attempts = (op.attempts || 0)+1;
      if (!await updateOperation(op)) return cancelledResponse();
      throw e;
    }
    finally { clearTimeout(timeout); }
  }
  function queued(op,state='waiting') { lastQueued = Date.now(); return new Response(JSON.stringify({ok:true,queued:true,queue_state:state,id:null,request_id:op.token,items:[]}),{status:202,headers:{'Content-Type':'application/json'}}); }
  // A background record mutation must not inherit another editor's baseline
  // or acknowledge its draft. Match the exact endpoint and record.
  function matchingEdit(root,path) {
    if (!visible(root)) return false;
    const match=/^\/api\/(notes|todos|reminders)\/([1-9]\d*)$/.exec(path);
    if (!match) return false;
    const [,kind,id]=match;
    if (kind==='reminders') return root.id==='modal-overlay' && String(typeof editingRemId!=='undefined' && editingRemId)===id;
    if (root.id!=='qc-overlay') return false;
    return kind==='notes' ? String(window._qcEditNoteId)===id : String(window._qcEditTodoId)===id;
  }
  async function enqueueOnce(path,body,files,method,base,explicitToken,skipSource=false) {
    if (!owned()) throw Error('Открыть Mini App заново');
    const saveStarted=performance.now();
    W.captureAll();
    const contexts = {'/api/notes':['qadd-ov','qc-overlay','inbox-list','notes-list','qa-list','dev-list'],'/api/todos':['qadd-ov','qc-overlay','todos-list'],'/api/reminders':['qadd-ov','modal-overlay'],'/api/shop':['qadd-ov','shop-list'],'/api/expenses':['qadd-ov','exp-overlay','expenses-list'],'/api/subs':['subs-overlay','subs-list'],'/api/birthdays':['bday-overlay'],'/api/countdowns':['cd-box'],'/api/meters':['mtr-add-overlay'],'/api/watch':['watch-list'],'/api/words':['wd-ed-ov','words-list'],'/api/shared':['shared-list'],'/api/reminders/recurring':['qadd-ov','rec-overlay']};
    const allowed = method && method!=='POST' ? (path.startsWith('/api/shared/') ? ['shared-list'] : path.startsWith('/api/reminders/') ? ['modal-overlay'] : path.startsWith('/api/shop/') ? ['shop-edit-overlay'] : ['qc-overlay']) : path === '/api/records/with-attachments' ? ['qadd-ov','qc-overlay','modal-overlay'] : contexts[path] || (/^\/api\/shared\/\d+\/items$/.test(path) ? ['qadd-ov','shared-list'] : ['checks-list','checks2-list']);
    const source = !skipSource && allowed.map(id => $(id)).find(root => visible(root) && (!(method && method!=='POST' && /^\/api\/(notes|todos|reminders)\//.test(path)) || matchingEdit(root,path)));
    const sourceContext = source?._workspaceContext, sourceFields = source ? JSON.stringify(fields(source)) : '';
    const checkpoint = source && W.saveCheckpoint(source.id);
    await W.persistFiles();
    const token = files ? body.request_id : explicitToken || key();
    if (typeof token !== 'string' || !/^[a-zA-Z0-9-]{16,64}$/.test(token)) throw Error('Неверный идентификатор сохранения');
    const op = {id:prefix+'op:'+token,uid:bootUID,kind:'operation',token,path,body,files,method,base,state:'waiting',created:Date.now()};
    // A resumed Quick Add card uses its original receipt, including when a
    // previous window committed the operation but never received the response.
    const previous = await operation(op.id);
    if (previous && JSON.stringify([previous.path,previous.body,previous.method,previous.base]) !== JSON.stringify([path,body,method,base])) {
      throw Error('Запрос уже отправлялся с другими данными. Проверь очередь.');
    }
    if (!previous) await put(op); // A transaction commit, not request success, is the local acknowledgement.
    let response;
    if (navigator.onLine !== false) { try { response = await transmit(op); } catch (_) {} }
    const result = response && await response.clone().json().catch(() => ({}));
    const current = await operation(op.id);
    // An online duplicate rejection made no writes. Keep the mounted draft,
    // not a second failed operation; offline replays retain the queue entry.
    if (!previous && current?.state==='error' && current.duplicateNames?.length &&
        source?.id==='shared-list' && sourceContext && source._workspaceContext===sourceContext &&
        JSON.stringify(fields(source))===sourceFields) await del(op.id);
    const uncertain = !result?.cancelled && (!response || current?.state !== 'error' && !(response.ok && result?.ok === true));
    if (uncertain) response = queued(op,current?.state || 'waiting');
    const value = await response.clone().json().catch(() => ({}));
    if (value.ok === true) {
      if (sourceContext && source && source.id!=='qadd-ov' && !/^checks2?-list$/.test(source.id)) await W.acknowledgeSaved(checkpoint);
    }
    await badge();
    if(owned())window.NPMiniappPerformance?.saved?.(value.ok===true&&response.ok?(value.queued?'queued':'confirmed'):'failed',performance.now()-saveStarted);
    return response;
  }
  function enqueue(path,body,files,method,base,explicitToken,skipSource=false) {
    const signature = JSON.stringify([path,method,base,body,explicitToken,skipSource,files?.map(f => [f.name,f.type,f.file.size])]);
    const running = intents.get(signature); if (running) return running.then(r => r.clone());
    const request = enqueueOnce(path,body,files,method,base,explicitToken,skipSource); intents.set(signature,request);
    return request.then(r => r.clone()).finally(() => { if (intents.get(signature) === request) intents.delete(signature); });
  }
  // The event sheet owns its own inputs. Its outbox entries must not clear
  // a note, task or reminder draft mounted behind the sheet.
  W.createEventRecord = async function(kind, body, uploads=[]) {
    if (!owned() || !['note','todo','reminder'].includes(kind) ||
        !['calendar_event','todo'].includes(body?.link_to?.type) || !Number.isSafeInteger(body.link_to.id) ||
        typeof body.link_to.key !== 'string') throw Error('Событие недоступно');
    if (!Array.isArray(uploads) || uploads.length>10 ||
        uploads.some(file=>!(file instanceof File)||!file.size||file.size>20*1024*1024) ||
        uploads.reduce((sum,file)=>sum+file.size,0)>50*1024*1024) throw Error('До 10 файлов, до 20 МБ каждый и 50 МБ всего');
    const token=key(),path={note:'/api/notes',todo:'/api/todos',reminder:'/api/reminders'}[kind];
    const response=uploads.length
      ? await enqueue('/api/records/with-attachments',{...body,type:kind,request_id:token},uploads.map(file=>({file:file.slice(0,file.size,file.type),name:file.name,type:file.type})),undefined,undefined,token,true)
      : await enqueue(path,body,undefined,undefined,undefined,token,true);
    const result=await response.json().catch(()=>({}));
    if (!response.ok || result.ok!==true) throw Error(result.error||'Не удалось сохранить запись');
    return result;
  };
  W.flush = async function () {
    if (flushing || !owned() || document.hidden) return;
    flushing = true;
    try { for (const op of await operations()) {
      if (!owned() || document.hidden) break;
      if (op.state !== 'waiting') continue;
      try {
        const response = await transmit(op), result = await response.clone().json().catch(() => ({}));
        if (result.cancelled) continue;
        // A rejected record must not block unrelated creations. A connection or
        // authentication failure stops this pass until the next foreground retry.
        if (response.status === 401 || response.status === 403 && response.headers.get('X-NPCore-Auth') === 'reopen' || response.status >= 500) break;
      } catch (_) { break; }
    } } finally { flushing = false; await badge(); }
  };
  W.retryOperation = async function (id) {
    const op = await operation(id); if (!op) return;
    const response = await transmit(op), result = await response.clone().json().catch(() => ({}));
    if (response.ok && result.ok === true) notify('Запись отправлена');
    else if (!result.cancelled) notify(result.error || result.detail || 'Запись остаётся в очереди');
    return response;
  };
  W.removeOperation = async function (id) {
    if (!owned()) throw Error('Открыть приложение заново');
    await transaction('readwrite',store => {
      const request = store.get(id); request.onsuccess = () => {
        if (owned() && request.result?.uid === bootUID && request.result.kind === 'operation') store.delete(id);
      };
    });
    sending.get(id)?.controller.abort(); await badge();
  };
  function busy() {
    const a = document.activeElement;
    return W.isWriting() || window.NPReceipts?.isBusy() || window._selMode || window.NPRecords?.isMutating() || !!(a && (['INPUT','TEXTAREA','SELECT'].includes(a.tagName) || a.isContentEditable)) || !!document.querySelector('#workspace-sheet,#records-sheet,#shared-template-sheet,#shared-templates-sheet,#colleague-import-sheet,#colleagues-sheet,#shared-group-sheet,#shared-quantity-sheet,#shared-file-sheet,#shared-image-sheet,#shared-image-replace-sheet,#attach-lightbox') || ROOTS.some(id => id.endsWith('-overlay') || id === 'qadd-ov' || id === 'wd-ed-ov' ? visible($(id)) : false) || window._qcSaving || window._voiceBusy || window._qcAttachBusy || window._mediaRec?.state === 'recording' || window._qaRec?.state === 'recording';
  }
  W.isRefreshing = () => refreshing;
  W.refreshFailed = () => { if (refreshing) { deferred = true; refreshSkipped = true; } };
  W.deferRender = function (tab) { if (!refreshing) return false; if (busy() || typeof currentTab !== 'undefined' && currentTab !== tab) { deferred = true; refreshSkipped = true; return true; } return false; };
  const LOADERS = {today:'loadToday',dayplans:'loadDayPlans',inbox:'loadInbox',notes:'loadNotes',todos:'loadTodos',reminders:'loadReminders',shop:'loadShop',birthdays:'loadBirthdays',shared:'loadShared',colleagues:'loadColleagues',subs:'loadSubs',expenses:'loadExpenses',meters:'loadMeters',watch:'loadWatch',words:'loadWords',checks:'loadChecks',checks2:'loadChecks',calendar:'loadCalendar'};
  async function sync() {
    if (!owned() || document.hidden) return;
    await W.flush(); if (!owned()) return;
    try {
      // Постнов Никита
      // Проверяем настройки и изменения данных параллельно.
      const [r] = await Promise.all([
        timedFetch('/api/workspace/revision',{cache:'no-store'}),
        loadPreferences()
      ]);
      if (!owned() || !r.ok) return;
      const data = await r.json();
      if (!data.ok || !data.revision || data.revision === revision && !deferred) return;
      if (busy()) { deferred = true; return; }
      const tab = typeof currentTab !== 'undefined' ? currentTab : 'today', loader = window[LOADERS[tab]];
      if (typeof loader !== 'function') { revision = data.revision; deferred = false; return; }
      W.captureAll(); const y = window.scrollY, oldFields = fields($(tab+'-list') || document.body);
      // A retained input already holds its own live value and cursor. Only
      // restore fields that the renderer actually had to replace.
      const oldNodes = new Map(Object.keys(oldFields).map(id => [id,$(id)]));
      const details = Array.from(document.querySelectorAll('details[id]')).map(e => [e.id,e.open,e]);
      //НП: Учитываем прокрутку пользователя во время запроса, чтобы фоновое обновление не возвращало экран назад.
      let userNavigated = false;
      const markNavigation = () => { userNavigated = true; };
      const scrollInputs = ['wheel','touchmove','pointerdown','keydown'];
      scrollInputs.forEach(type => window.addEventListener(type,markNavigation,{passive:true}));
      refreshing = true; refreshSkipped = false;
      try { await (tab === 'checks2' ? loader('general','checks2-list') : loader()); }
      finally {
        refreshing = false;
        scrollInputs.forEach(type => window.removeEventListener(type,markNavigation));
      }
      if (!refreshSkipped) {
        const root = $(tab+'-list');
        if (root && !userNavigated) {
          const replaced = Object.fromEntries(Object.entries(oldFields).filter(([id]) => $(id) !== oldNodes.get(id)));
          apply(root,{fields:replaced});
        }
        if (!userNavigated) details.forEach(([id,open,old]) => {
          const current = $(id);
          if (current && current !== old && current.open !== open) current.open = open;
        });
        // НП: На тренировке не возвращаем прокрутку принудительно.
        // НП: Остальные вкладки сохраняют прежнее поведение.
        if (!['checks','checks2'].includes(tab) && !userNavigated && Math.abs(window.scrollY-y)>1) window.scrollTo(0,y);
        revision = data.revision; deferred = false; applyToday();
      }
    } catch (_) { /* Existing data and drafts stay visible. */ }
  }
  // Concurrent refresh requests share completion and request one last revision check.
  // Previously callers of an in-flight refresh returned immediately and could
  // observe stale cards or an old scroll position.
  let syncPromise = null, syncQueued = false;
  W.isSyncing = () => syncPromise !== null;
  W.sync = function () {
    // Cancel old foreground restores before the asynchronous revision request.
    window._npActiveScrollCleanup?.();
    if (syncPromise) {
      syncQueued = true;
      return syncPromise;
    }
    const task = (async () => {
      do {
        syncQueued = false;
        await sync();
      } while (syncQueued && owned() && !document.hidden);
    })();
    syncPromise = task.finally(() => { syncPromise = null; });
    return syncPromise;
  };
  W.preferences = () => prefs;
  async function timedFetch(url,options = {}) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(),20000);
    try { return await nativeFetch(url,Object.assign({},options,{signal:controller.signal})); }
    finally { clearTimeout(timer); }
  }
  async function loadPreferences() {
    if (!owned() || prefsBusy || prefsDirty) return;
    try { const response = await timedFetch('/api/workspace/preferences',{cache:'no-store'}); const value = await response.json(); if (response.ok && value.ok && !prefsBusy && !prefsDirty && JSON.stringify(value) !== JSON.stringify(prefs)) { prefs = value; write('preferences',value); applyToday(); } } catch (_) {}
  }
  W.saveToday = async function (today) {
    if (!owned()) throw Error('Открыть приложение заново');
    prefs.today = today; prefsDirty = true; pendingPrefs = today;
    write('preferences',prefs); write('pending-today',today); applyToday();
    return sendPreferences();
  };
  async function sendPreferences() {
    if (prefsBusy || !pendingPrefs || navigator.onLine === false || !owned()) return;
    prefsBusy = true; const submitted = pendingPrefs;
    try {
      if (!prefs.version) { const r = await timedFetch('/api/workspace/preferences'); if (!r.ok) throw Error('Нет связи'); prefs.version = (await r.json()).version; }
      const r = await timedFetch('/api/workspace/preferences',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({today:submitted,version:prefs.version})});
      const d = await r.json();
      if (r.status === 409 && d.current) { prefs = d.current; pendingPrefs = null; prefsDirty = false; write('pending-today',null); write('preferences',prefs); applyToday(); notify('Настройки изменились на другом устройстве. Загружен последний вариант'); }
      else if (r.ok && d.ok) { prefs.version = d.version; if (pendingPrefs === submitted) { prefs = d; pendingPrefs = null; prefsDirty = false; write('pending-today',null); } write('preferences',prefs); }
      else throw Error(d.error || 'Настройки пока на этом устройстве');
    } catch (_) { status('Мой экран сохранён на устройстве · синхронизирую при связи'); }
    finally { prefsBusy = false; if (pendingPrefs && pendingPrefs !== submitted) sendPreferences(); }
  }
  // НП: Разделитель нужен только между двумя видимыми блоками.
  // Группы подряд стоящих разделителей превращаем в одну тонкую линию.
  // Настройки пользователя при этом остаются без изменений.
  function _workspaceHideRedundantSeparators(host) {
    const visible = Array.from(host.querySelectorAll('[data-workspace-block]'))
      .filter(node => !node.hidden)
      .sort((a,b) => Number(a.style.order) - Number(b.style.order));
    let beforeContent = false;
    let separatorShown = false;
    for (let i = 0; i < visible.length; i++) {
      const node = visible[i];
      const isSeparator = /^separator\d+$/.test(node.dataset.workspaceBlock || '');
      if (!isSeparator) {
        beforeContent = true;
        separatorShown = false;
        continue;
      }
      const afterContent = visible.slice(i + 1).some(next =>
        !/^separator\d+$/.test(next.dataset.workspaceBlock || ''));
      if (!beforeContent || !afterContent || separatorShown) {
        node.hidden = true;
      } else {
        separatorShown = true;
      }
    }
  }

  // Keep explicit user ordering. If "countdown" was never in the saved order,
  // "since" belongs to the default tail, not before the user's first block.
  function _workspaceTodayOrder(items) {
    items = items.filter(id => BLOCKS.includes(id));
    // Insert the new optional agenda beside reminders for existing layouts,
    // without changing relative order or overriding an explicit saved position.
    if(BLOCKS.includes('upcoming_plans')&&!items.includes('upcoming_plans')){
      const reminders=items.indexOf('reminders'),todos=items.indexOf('todos');
      if(reminders>=0)items.splice(reminders+1,0,'upcoming_plans');
      else if(todos>=0)items.splice(todos,0,'upcoming_plans');
    }
    if(BLOCKS.includes('week_overview')&&!items.includes('week_overview')){
      const plans=items.indexOf('upcoming_plans');
      if(plans>=0)items.splice(plans+1,0,'week_overview');
    }
    const anchor = items.indexOf('countdown');
    if (anchor < 0) return Array.from(new Set([...items, ...BLOCKS]));
    return Array.from(new Set([
      ...items.slice(0, anchor + 1),
      ...(items.includes('since') ? [] : ['since']),
      ...items.slice(anchor + 1), ...BLOCKS
    ]));
  }

  function applyToday() {
    const today = prefs.today, host = $('workspace-today'); if (!host) return;
    const show = typeof currentTab === 'undefined' || currentTab === 'today';
    if (host.hidden === show) host.hidden = !show;
    host.classList.toggle('workspace-compact',today.compact);
    const order = _workspaceTodayOrder(today.order);
    window.NPWeekOverview?.apply(host,today,show);
    host.querySelectorAll('[data-workspace-block]').forEach(node => {
      const id = node.dataset.workspaceBlock,
        hide = id !== 'pinned_notes' && (today.hidden.includes(id) ||
          (id.startsWith('separator') && !today.order.includes(id)) || node.hasAttribute('data-today-rates-card') && !node.querySelector('[data-today-rates]')?.innerHTML);
      if (node.hidden !== hide) node.hidden = hide;
      const index = String(id === 'pinned_notes' ? -1 : order.indexOf(id)); if (node.style.order !== index) node.style.order = index;
    });
    const list=$('today-list');
    window.NPTodayTasks?.reconcile(list);
    if(window.NPTodayTasks && typeof _todayIdentity === 'function') window.NPTodayTasks.apply(list,_todayIdentity());
    _workspaceHideRedundantSeparators(host);
  }
  W.applyToday = applyToday;
  function sheet(title) {
    $('workspace-sheet')?.remove(); const wrap = document.createElement('div'); wrap.id = 'workspace-sheet'; wrap.className = 'workspace-sheet';
    const box = document.createElement('section'); box.className = 'workspace-sheet-box'; box.setAttribute('role','dialog'); box.setAttribute('aria-modal','true'); box.setAttribute('aria-label',title);
    const header = document.createElement('h2'); header.textContent = title; box.appendChild(header);
    const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Закрыть'; close.onclick = () => { wrap.remove(); $('workspace-drafts')?.focus(); if (deferred) W.sync(); }; box.appendChild(close);
    wrap.appendChild(box); document.body.appendChild(wrap); close.focus(); return box;
  }
  function button(label,fn) { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = fn; return b; }
  W.showToday = function () {
    const box = sheet('Мой экран «Сегодня»'), value = JSON.parse(JSON.stringify(prefs.today));
    // Постнов Никита
    // Новые разделители изначально выключены для существующих пользователей.
    for (const id of ['separator1','separator2','separator3','separator4','separator5','separator6','separator7','separator8','separator9','separator10','separator11','separator12','separator13']) {
      if (!value.order.includes(id) && !value.hidden.includes(id)) value.hidden.push(id);
    }
    value.order = _workspaceTodayOrder(value.order);
    const rows = document.createElement('div'); box.appendChild(rows);
    function draw() { rows.replaceChildren(); value.order.forEach((id,i) => {
      const row = document.createElement('div'); row.className = 'workspace-row'; const label = document.createElement('label'), check = document.createElement('input'); check.type = 'checkbox'; check.checked = !value.hidden.includes(id);
      check.onchange = () => { value.hidden = value.hidden.filter(x => x !== id); if (!check.checked) value.hidden.push(id); };
      label.append(check,document.createTextNode(' '+LABELS[BLOCKS.indexOf(id)])); row.append(label);
      row.append(button('↑',() => { if (i) { [value.order[i-1],value.order[i]] = [id,value.order[i-1]]; draw(); } }),button('↓',() => { if (i < value.order.length-1) { [value.order[i+1],value.order[i]] = [id,value.order[i+1]]; draw(); } })); rows.appendChild(row);
    }); }
    draw();
    const hideExpenses=document.createElement('input');hideExpenses.type='checkbox';hideExpenses.checked=value.hide_week_expenses===true;
    const expenseLabel=document.createElement('label');expenseLabel.className='workspace-week-expenses-toggle';expenseLabel.append(hideExpenses,document.createTextNode(' Скрыть расходы в «Моя неделя»'));box.appendChild(expenseLabel);
    const compact = document.createElement('input'); compact.type = 'checkbox'; compact.checked = value.compact; const label = document.createElement('label'); label.className = 'workspace-compact-toggle'; label.append(compact,document.createTextNode(' Компактный вид')); box.appendChild(label);
    const save = button('Сохранить мой экран',async () => { value.compact = compact.checked; if(hideExpenses.checked)value.hide_week_expenses=true;else delete value.hide_week_expenses; try { await W.saveToday(value); $('workspace-sheet')?.remove(); } catch (e) { notify(e.message); } });
    save.className = 'workspace-today-save'; box.appendChild(save);
  };
  W.openDraft = async function (id) {
    const draft = W.drafts()[id]; if (!draft) return; $('workspace-sheet')?.remove();
    const parts = id.split(':'), rootID = parts[0], record = parts.at(-1), editing = /^[0-9]+$/.test(record);
    try {
      if (rootID === 'shared-quantity-sheet') {showTab('shared');await shOpen(Number(parts[1]));shQuantityEdit(Number(record));}
      else if (rootID === 'shared-template-sheet') {showTab('shared');window.shTemplateResume(draft.templateData);}
      else if (rootID === 'shared-group-sheet') { showTab('shared'); await shOpen(Number(parts[1])); shGroupEdit(editing ? Number(record) : undefined); }
      else if (rootID === 'colleagues-sheet') { showTab('colleagues'); if (editing) await loadColleagues(); colleagueEdit(editing ? Number(record) : undefined); }
      else if (rootID === 'colleague-import-sheet') { showTab('colleagues'); colleagueImport(); }
      else if (rootID === 'qc-overlay') {
        const tab = parts[1] === 'meme' ? 'memes' : parts[1] === 'todo' ? 'todos' : 'notes';
        if (editing) await showTab(tab);
        else showTab(tab);
        if (editing) {
          // Сверяем сохранённую правку с текущей версией сервера.
          // Обычная загрузка может присоединиться к ранее начатому GET и вернуть старую копию.
          const url = parts[1] === 'meme' ? '/api/memes' : parts[1] === 'todo' ? '/api/todos' : '/api/notes';
          if (navigator.onLine === false) throw Error('Для проверки актуальной записи нужна связь. Черновик сохранён');
          const response = await nativeFetch(url, {cache:'no-store'});
          if (!response.ok) throw Error('Не удалось проверить актуальную запись. Черновик сохранён');
          const payload = await response.json();
          const latest = Array.isArray(payload) ? payload
            : parts[1] === 'todo' ? payload?.todos
            : parts[1] === 'meme' ? payload?.items : payload?.notes;
          if (!Array.isArray(latest)) throw Error('Не удалось проверить список записей. Черновик сохранён');
          if (parts[1] === 'todo') window._todosCache = latest;
          else window._notesCache = latest;
          if (!latest.some(x => x.id === Number(record))) throw Error('Запись удалена. Черновик можно скопировать');
          await (parts[1] === 'todo' ? editTodo(Number(record)) : editNote(Number(record)));
        } else await qcOpen(parts[1]);
      }
      else if (rootID === 'qadd-ov') qaddOpen({autoVoice:false,resume:true});
      else if (rootID === 'modal-overlay') { showTab('reminders'); if (editing) { await loadReminders(); const item = (window._remsCache || []).find(x => x.id === Number(record)); if (!item) throw Error('Напоминание удалено. Черновик можно скопировать'); openEditModal(item); } else openCreateModal(); }
      else if (rootID === 'bday-overlay') { showTab('birthdays'); await loadBirthdays(); if (editing) { if (!_bdayCache.some(x => x.idx === Number(record))) throw Error('Запись удалена'); editBirthday(Number(record)); } else openBdayModal(); }
      else if (rootID === 'subs-overlay') { showTab('subs'); if (editing) { const response = await nativeFetch('/api/subs'); const data = await response.json(); if (!response.ok || !data.items?.some(x => x.id === Number(record))) throw Error('Подписка удалена. Черновик можно скопировать'); await subsEdit(Number(record)); } else subsOpenForm(); }
      else if (rootID === 'shop-edit-overlay') { showTab('shop'); await loadShop(); if (!$('shop-'+record)) throw Error('Покупка удалена'); shopEdit(Number(record)); }
      else if (rootID === 'exp-overlay') { showTab('expenses'); await loadExpenses(); if (editing && !(typeof _expData !== 'undefined' && _expData?.days?.some(d => d.items?.some(x => x.id === Number(record))))) throw Error('Трата удалена. Черновик можно скопировать'); expEdit(editing ? Number(record) : null); }
      else if (rootID === 'mtr-add-overlay') { showTab('meters'); await loadMeters(); if (editing && !(typeof _mtrData !== 'undefined' && _mtrData?.meters?.some(x => x.id === Number(record)))) throw Error('Счётчик удалён. Черновик можно скопировать'); mtrAddOpen(editing ? Number(record) : null); }
      else if (rootID === 'rec-overlay') openRecurringModal();
      else if (rootID === 'mtr-overlay') { showTab('meters'); await loadMeters(); mtrEnter(); }
      else if (rootID === 'wd-ed-ov') { await showTab('words'); if (!owned() || currentTab !== 'words') return; const word = parts.slice(1).join(':'); if (word !== 'new' && !(typeof _wdItems !== 'undefined' && _wdItems.some(x => x.word === word))) throw Error('Слово удалено. Черновик можно скопировать'); wdOwnOpen(word === 'new' ? null : word); }
      else if (rootID === 'cd-box') { showTab('today'); await cdLoad(); if (!document.querySelector('.cd-form')) { if (editing && !$('cd-list')?.querySelector('[onclick="cdForm('+Number(record)+')"]')) throw Error('Отсчёт удалён. Черновик можно скопировать'); if ($('cd-form')?.dataset.open !== (editing ? record : 'new')) cdForm(editing ? Number(record) : 0); } }
      else { const tab = rootID === 'cd-box' ? 'today' : rootID.replace('-list',''); if (['watch-list','words-list','qa-list'].includes(rootID)) { await showTab(tab); if (!owned() || currentTab !== tab) return; } else showTab(tab); if (rootID === 'shared-list') { if (editing) shOpen(Number(record)); else shBack(); await loadShared(); } }
      const root = $(rootID); if (root) { root._workspaceContext = null; activate(root); } setTimeout(() => { if ($(rootID)) activate($(rootID)); },100);
    } catch (e) { notify(e.message || 'Черновик сохранён. Скопировать текст из списка черновиков'); }
  };
  W.deleteDraft = async function (id) {
    if (!confirm('Удалить этот черновик с устройства?')) return;
    await clearDraft(id);
    if (id.startsWith('qc-overlay:') && id.endsWith(':new')) { const d = window._qcDrafts?.[id.split(':')[1]]; if (d) { window._draftReleaseFiles?.(d.files); delete window._qcDrafts[id.split(':')[1]]; } }
    if (id === 'qadd-ov') { if (typeof _qaItems !== 'undefined') { _qaItems.forEach(it => _draftReleaseFiles(it.files)); _qaItems = []; } if (typeof _qaFiles !== 'undefined') { _draftReleaseFiles(_qaFiles); _qaFiles = []; } if ($('qadd-in')) $('qadd-in').value = ''; }
    await W.persistFiles(); W.showDrafts();
  };
  W.correctRejected = async function (id,changes) {
    const token = key(); let next, rejected = false;
    await transaction('readwrite',store => {
      const request = store.get(id); request.onsuccess = () => {
        const op = request.result;
        if (!op || op.uid !== bootUID || op.state !== 'error') { rejected = true; store.transaction.abort(); return; }
        const body = Object.assign({},op.body,changes);
        if (changes.datetime !== undefined && changes.datetime !== op.body.datetime) delete body.at_ts;
        if (op.files) body.request_id = token;
        next = Object.assign({},op,{id:prefix+'op:'+token,token,body,state:'waiting',error:'',duplicateNames:[]});
        store.delete(id); store.put(next);
      };
    }).catch(e => { if (rejected) throw Error('Сначала проверить отправку. Нельзя создать второй запрос с неизвестным результатом'); throw e; });
    return next;
  };
  function draftValues(draft) { return draft.root === 'colleague-import-sheet' ? (draft.items?.length ? draft.items.map(item=>item.name) : ['Распознавание списка коллег']) : contentEntries(draft.root,draft.fields).map(([,value])=>value); }
  function operationSummary(op) {
    return (('quantity' in op.body ? 'Количество: '+op.body.quantity+' '+op.body.unit : '') || op.body.text || op.body.name || op.body.title || op.body.note || op.path) + ' · ' +
      (sending.has(op.id) ? 'Отправляю…' : {waiting:'Ждёт отправки',auth:'Открыть приложение заново',review:'Сначала проверить отправку',error:'Исправить запись'}[op.state] || 'Ждёт отправки') + (op.error ? ': '+op.error : '');
  }
  async function serverRecordForReview(op) {
    const [,kind,id] = /^\/api\/(notes|todos|reminders|shop|shared\/items)\/([1-9]\d*)$/.exec(op.path) || [];
    if (!kind || !owned() || readAuthBlocked) throw Error('Открыть приложение заново');
    const read = async path => {
      const response=await timedFetch(path,{cache:'no-store'});
      if (!owned()) throw Error('Пользователь изменился');
      if(response.status===401 || response.status===403) {
        readAuthBlocked=true;await W.clearReadCache().catch(()=>{});
        throw Error('Открыть приложение заново для входа');
      }
      if(response.status===404)throw Error('Запись удалена или недоступна на сервере');
      const data=await response.json();
      if(!response.ok || data?.ok===false)throw Error('Сервер не подтвердил чтение записи');
      return data;
    };
    if(kind==='shop')return (await read('/api/shop')).items?.find(item=>Number(item.id)===Number(id));
    const singular={notes:'note',todos:'todo',reminders:'reminder','shared/items':'shared_item'}[kind];
    const record=(await read('/api/records/'+singular+'/'+id)).record;
    if(kind==='shared/items' && record?.list_id) return (await read('/api/shared/'+Number(record.list_id))).items?.find(item=>Number(item.id)===Number(id));
    return record;
  }
  function reviewText(value,field) {
    if(value===undefined)return 'Нет данных';
    if(value===null || value==='')return 'Не указано';
    if(typeof value==='boolean')return value?'Да':'Нет';
    if(field==='deadline_at' && Number.isFinite(value))return new Date(value*1000).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК';
    if(field==='priority')return {low:'Низкий',normal:'Обычный',high:'Высокий'}[value] || String(value);
    if(Array.isArray(value))return value.map(item=>typeof item==='object'?(item?.text || JSON.stringify(item)):String(item)).join(', ') || 'Нет';
    return String(value);
  }
  async function compareReview(op,row,output) {
    output.textContent='Получаю актуальные данные с сервера…';
    try {
      const current=await serverRecordForReview(op);
      if(!owned() || !row.isConnected || (await operation(op.id))?.state!=='review')return;
      if(!current)throw Error('Запись не найдена на сервере');
      output.replaceChildren();
      const labels={text:'Текст',tags:'Теги',list:'Список',done:'Выполнено',priority:'Приоритет',deadline_at:'Срок',subtasks:'Подзадачи',plan_day:'Дата плана',plan_time:'Время плана',datetime:'Дата и время',quantity:'Количество',unit:'Единица'};
      const comparison=document.createElement('p'); comparison.textContent='Актуальная версия получена с сервера. Моя правка в очереди не изменена.';output.append(comparison);
      Object.entries(labels).filter(([field])=>Object.hasOwn(op.body,field)).forEach(([field,label])=>{
        const block=document.createElement('div'), title=document.createElement('strong'), remote=document.createElement('p'), local=document.createElement('p');
        title.textContent=label;
        remote.textContent='На сервере: '+reviewText(current[field==='datetime'?'datetime_local':field],field);
        local.textContent='Моя правка: '+reviewText(op.body[field],field);
        block.append(title,remote,local);output.append(block);
      });
    } catch(e) { if(owned() && row.isConnected)output.textContent='Не удалось сравнить: '+(e.message || 'нет связи')+'. Правка остаётся в очереди.'; }
  }
  W.showDrafts = async function () {
    W.captureAll(); const box = sheet('Мои черновики и очередь');
    box.parentElement.dataset.queue = '1';
    const drafts = Object.entries(W.drafts()).sort((a,b) => b[1].updated-a[1].updated);
    const draftHeading=document.createElement('h3'); draftHeading.textContent='Черновики · '+drafts.length; box.append(draftHeading);
    if (!drafts.length) { const empty=document.createElement('p'); empty.textContent='Нет незаконченных записей'; box.append(empty); }
    for (const [id,draft] of drafts) {
      const row = document.createElement('div'); row.className = 'workspace-card'; const p = document.createElement('p'); p.textContent = draftValues(draft).filter(x => typeof x === 'string' && x).join(' · ').slice(0,240) || draft.title; row.appendChild(p);
      const removeDraft=button('Удалить',() => W.deleteDraft(id).catch(e => notify(e.message))); removeDraft.className='np-action-danger';
      row.append(button('Продолжить',() => W.openDraft(id)),button('Скопировать',() => window.copyNoteText?.(draftValues(draft).filter(x => typeof x === 'string').join('\n'))),removeDraft); box.appendChild(row);
    }
    let ops; try { ops = await operations(); } catch (e) { notify(e.message); return; }
    if (!box.isConnected || !owned()) return;
    const heading=document.createElement('h3');heading.dataset.queueHeading='1';heading.textContent='Очередь отправки · '+ops.length;box.append(heading);
    const info=document.createElement('p');info.dataset.queueInfo='1';info.textContent=ops.length?'Записи ниже ещё не подтверждены сервером.':'Нет ожидающих отправки записей.';box.append(info);
    for (const op of ops) {
      const row = document.createElement('div'); row.className = 'workspace-card'; row.dataset.operationId = op.id;
      const p = document.createElement('p'); p.dataset.operationSummary = '1'; p.textContent = operationSummary(op); row.appendChild(p);
      const help = document.createElement('p'); help.dataset.review = '1'; help.hidden = op.state !== 'review'; help.textContent = 'Итог отправки пока неизвестен. Сначала проверяю список записей, затем решаю, нужен ли новый запрос.'; row.appendChild(help);
      if(op.method && op.method!=='POST'){
        help.textContent='Правка на устройстве сохранена. Сравни её с актуальной записью перед новым действием.';
        row.append(button('Скопировать мою правку',()=>window.copyNoteText?.(op.body.text || JSON.stringify(op.body))));
        const result=document.createElement('div');result.dataset.review='1';result.dataset.compareResult='1';result.hidden=op.state!=='review';result.setAttribute('role','status');
        const compare=button('Сравнить с сервером',async()=>{
          compare.disabled=true;try{const current=await operation(op.id);if(current?.state==='review')await compareReview(current,row,result);}
          catch(e){if(owned()&&row.isConnected)result.textContent=e.message || 'Нет связи';}
          finally{compare.disabled=false;}
        });compare.dataset.review='1';compare.dataset.compare='1';compare.hidden=op.state!=='review';row.append(compare,result);
      }
      const openList = button('Открыть список',() => { const tabs = {'/api/notes':'notes','/api/todos':'todos','/api/reminders':'reminders','/api/shop':'shop','/api/expenses':'expenses','/api/subs':'subs','/api/birthdays':'birthdays','/api/countdowns':'today','/api/meters':'meters','/api/watch':'watch','/api/words':'words','/api/shared':'shared','/api/reminders/recurring':'reminders'}; const tab = op.method && op.method!=='POST' ? (op.path.startsWith('/api/shared/') ? 'shared' : op.path.split('/')[2]) : op.files ? {note:'notes',todo:'todos',reminder:'reminders'}[op.body.type] : tabs[op.path] || (op.path.startsWith('/api/shared/') ? 'shared' : 'checks'); $('workspace-sheet')?.remove(); showTab(tab); }); openList.dataset.review = '1'; openList.hidden = op.state !== 'review'; row.append(openList);
      const retry = button('Отправить сейчас',async () => {
        retry.disabled = true; retry.textContent = 'Отправляю…';
        try { await W.retryOperation(op.id); }
        catch (e) { notify(e.message || 'Нет ответа сервера. Запись остаётся в очереди'); }
        finally { await badge(); if (retry.isConnected) { retry.disabled = false; retry.textContent = 'Отправить сейчас'; } }
      }); retry.dataset.retry = '1'; retry.disabled = sending.has(op.id); if (retry.disabled) retry.textContent = 'Отправляю…'; row.append(retry);
      if (/^\/api\/shared\/\d+\/items$/.test(op.path)) {
        const confirmDuplicates=button('Всё равно добавить',async()=>{
          try {
            const current=await operation(op.id);
            if (!current || current.state!=='error' || !current.duplicateNames?.length || !owned()) return;
            if (!window.confirm(current.error+'\n\nДобавить отдельные покупки?')) return;
            await W.correctRejected(op.id,{confirmed_duplicates:[...new Set([
              ...(current.body.confirmed_duplicates||[]),...current.duplicateNames])]});
            await W.flush(); await W.showDrafts();
          } catch(e) { notify(e.message || 'Не удалось сохранить подтверждение'); }
        });
        confirmDuplicates.dataset.confirmDuplicates='1';
        confirmDuplicates.hidden=op.state!=='error'||!op.duplicateNames?.length;
        row.append(confirmDuplicates);
      }
      const correct = button('Исправить',async () => {
        try {
        const current = await operation(op.id); if (!current || current.state !== 'error' || !row.isConnected) return;
        Object.assign(op,current);
        const controls = {}, form = document.createElement('div');
        const labels = {text:'Текст',name:'Название',title:'Название',note:'Заметка',amount:'Сумма',datetime:'Дата и время',day:'День',month:'Месяц',birth_year:'Год рождения',next_charge:'Следующее списание',period:'Период',anchor_day:'День оплаты',anchor_month:'Месяц оплаты',remind_before:'За сколько дней напомнить',kind:'Тип'};
        Object.entries(labels).forEach(([field,label]) => {
          if (!Object.hasOwn(op.body,field) || !['string','number'].includes(typeof op.body[field])) return;
          const item = document.createElement('label'); item.style.display = 'block'; item.textContent = label+' ';
          const input = document.createElement(field === 'text' || field === 'note' ? 'textarea' : 'input');
          if (field === 'datetime') input.type = 'datetime-local'; else if (typeof op.body[field] === 'number') input.type = 'number';
          input.value = op.body[field]; controls[field] = input; item.appendChild(input); form.appendChild(item);
        });
        if (op.body.link_to) { const detach=button('Убрать связь с удалённой записью',async()=>{try{await W.correctRejected(op.id,{link_to:null});await W.flush();W.showDrafts();}catch(e){notify(e.message);}}); form.appendChild(detach); }
        if (!Object.keys(controls).length) { notify('Создать запись с исправленными полями и удалить отвергнутый запрос'); return; }
        form.append(button('Сохранить исправление',async () => {
          try { const changes = Object.fromEntries(Object.entries(controls).map(([field,input]) => [field,typeof op.body[field] === 'number' ? Number(input.value) : input.value])); await W.correctRejected(op.id,changes); await W.flush(); W.showDrafts(); }
          catch (e) { notify(e.message || 'Проверить состояние очереди'); }
        })); row.appendChild(form);
        } catch (e) { notify(e.message || 'Не удалось открыть запись из очереди'); }
      }); correct.dataset.correct = '1'; correct.hidden = op.state !== 'error'; row.append(correct);
      const removeQueued=button('Удалить из очереди',() => {
        if (row.querySelector('[data-remove-confirm]')) return;
        const confirmation = document.createElement('div'); confirmation.dataset.removeConfirm = '1';
        const hint = document.createElement('p'); hint.textContent = 'Убрать с устройства? Если запись уже отправлена, она останется в списке.';
        const yes = button('Да, убрать',async () => {
          yes.disabled = true;
          try { await W.removeOperation(op.id); notify('Убрано из очереди'); }
          catch (e) { yes.disabled = false; notify(e.message || 'Не удалось убрать из очереди'); }
        }); yes.className='np-action-danger'; yes.dataset.removeOperation = '1';
        confirmation.append(hint,yes,button('Оставить',() => confirmation.remove())); row.append(confirmation); yes.focus();
      }); removeQueued.className='np-action-danger'; row.append(removeQueued); box.appendChild(row);
    }
  };
  const READ_PATHS = new Set(['/api/shared/templates','/api/notes','/api/todos','/api/todos/lists','/api/reminders','/api/shop','/api/checks','/api/today','/api/counts','/api/inbox','/api/records/candidates','/api/records/link-summary','/api/map/places']);
  let readAuthBlocked = false;
  function cacheable(url) {
    return url.origin === location.origin && (READ_PATHS.has(url.pathname) || /^\/api\/shared(?:\/\d+(?:\/history)?)?$/.test(url.pathname) || /^\/api\/calendar\/\d{4}\/\d{1,2}$/.test(url.pathname) || /^\/api\/records\/(note|todo|reminder)\/\d+(?:\/links)?$/.test(url.pathname));
  }
  function cacheKey(url) { const params=new URLSearchParams(url.search);if(/^\/api\/shared\/\d+$/.test(url.pathname))params.delete('rev');params.sort();return url.pathname+(params.size?'?'+params.toString():''); }
  W.clearReadCache = async function () {
    const entries=await transaction('readonly',store=>store.getAll());
    await transaction('readwrite',store=>entries.filter(e=>e.uid===bootUID&&e.kind==='read-cache').forEach(e=>store.delete(e.id)));
  };
  W.clearLegacyMemeCache = async function () {
    const entries=await transaction('readonly',store=>store.getAll());
    await transaction('readwrite',store=>entries.filter(e=>e.uid===bootUID && e.kind==='read-cache' &&
      (e.id.startsWith(prefix+'cache:/api/memes') || e.data?.record?.collection==='memes')).forEach(e=>store.delete(e.id)));
  };
  async function saveRead(url,data,generation) {
    const current=()=>owned()&&!readAuthBlocked&&(generation==null||generation===readGeneration);
    if(!current() || data?.unchanged || data?.record?.collection==='memes' || JSON.stringify(data).length>5000000)return;
    // Recheck inside the transaction: IndexedDB may itself have waited while
    // a mutation committed and detached this older in-flight response.
    const entry={id:prefix+'cache:'+cacheKey(url),uid:bootUID,kind:'read-cache',data,updated:Date.now()};
    await transaction('readwrite',store=>current()?store.put(entry):undefined,false);
    const entries=(await transaction('readonly',store=>store.getAll())).filter(e=>e.uid===bootUID&&e.kind==='read-cache').sort((a,b)=>b.updated-a.updated);
    if(entries.length>80)await transaction('readwrite',store=>entries.slice(80).forEach(e=>store.delete(e.id)));
  }
  async function readJsonOriginal(input, options, onCached, generation) {
    const current=()=>generation==null||generation===readGeneration;
    const url=new URL(input,location.href);
    // A stalled GET must release the in-flight slot and permit offline
    // fallback or a retry. Preserve an explicit caller cancellation signal.
    const controller=options?.signal ? null : new AbortController();
    const timeout=controller ? setTimeout(()=>controller.abort(),12000) : null;
    const init=controller ? Object.assign({},options,{signal:controller.signal}) : options;
    try {
      if(!owned() || !cacheable(url)) { const r=await fetch(input,init);if(!r.ok)throw Error('Данные недоступны');return await r.json(); }
      const response=await window.fetch(input,init);
      if(!owned())throw Error('Пользователь изменился');
      if(response.status===401 || response.status===403) {readAuthBlocked=true;await W.clearReadCache().catch(()=>{});const failure=Error('Открыть приложение заново для входа');failure.noCache=true;failure.status=response.status;throw failure;}
      const data=await response.json();
      if(!response.ok || data?.ok===false){const failure=Error(data?.error || data?.detail || 'Данные недоступны');failure.noCache=response.status<500;failure.status=response.status;throw failure;}
      if(!readAuthBlocked&&current())await saveRead(url,data,generation).catch(()=>{});
      if(current())window._offlineBar?.(null, url.pathname + url.search);return previewRead(url.pathname,data);
    } catch(error) {
      if(error.noCache || !owned() || !cacheable(url) || readAuthBlocked)throw error;
      const cacheStarted=performance.now();
      const saved=await transaction('readonly',store=>store.get(prefix+'cache:'+cacheKey(url))).catch(()=>null);
      if(!owned() || !saved || saved.uid!==bootUID || saved.kind!=='read-cache')throw error;
      if(current()){
        if(window.NPMiniappPerformance?.localRead)window.NPMiniappPerformance.localRead(performance.now()-cacheStarted);
        else window._npcoreEarlyCache=(window._npcoreEarlyCache||0)+1;
      }
      if(current()){window._offlineBar?.(saved.updated, url.pathname + url.search);onCached?.(saved.updated);}return previewRead(url.pathname,saved.data);
    } finally { if(timeout!==null)clearTimeout(timeout); }
  }

  // One bounded long-poll per visible open shared list. Only revisions
  // travel over this channel; existing rendering, access and offline rules
  // remain the source of truth. The legacy 15s refresh is the fallback.
  let sharedLiveJob = null, sharedLiveTimer = null, sharedLiveRetryAt = 0;
  function sharedLiveId() {
    return owned() && !readAuthBlocked && !document.hidden &&
      navigator.onLine !== false && document.body.dataset.npView === 'shared' &&
      Number.isSafeInteger(window._shOpen) && window._shOpen > 0 &&
      Number.isSafeInteger(window._shRev) && window._shRev >= 0 ? window._shOpen : null;
  }
  function stopSharedLive() {
    clearTimeout(sharedLiveTimer); sharedLiveTimer = null;
    const job=sharedLiveJob; sharedLiveJob=null;
    job?.controller.abort();
  }
  W.sharedLive = function () {
    const id=sharedLiveId();
    if (sharedLiveJob && sharedLiveJob.id !== id || !id) stopSharedLive();
    if (!id || sharedLiveJob || sharedLiveTimer) return;
    const delay=Math.max(0,sharedLiveRetryAt-Date.now());
    if (delay) {
      sharedLiveTimer=setTimeout(()=>{sharedLiveTimer=null;W.sharedLive();},delay);
      return;
    }
    const job={id,controller:new AbortController()};
    sharedLiveJob=job;
    const requested=window._shRev;
    const valid=()=>sharedLiveJob===job && sharedLiveId()===id;
    const timeout=setTimeout(()=>job.controller.abort(),25000);
    (async()=>{
      try {
        const response=await window.fetch('/api/shared/'+id+'/changes?rev='+requested,
          {cache:'no-store',signal:job.controller.signal});
        if (!valid()) return;
        if (response.status===403 || response.status===401) {
          await window._shLoadList(true);
          if (valid()) sharedLiveRetryAt=Date.now()+15000;
          return;
        }
        if (!response.ok) throw Error('Live refresh unavailable');
        const result=await response.json();
        if (!valid()) return;
        if (!result.ok || !Number.isSafeInteger(result.rev) || result.rev<0)
          throw Error('Invalid shared revision');
        if (result.rev>window._shRev) {
          await window._shLoadList(false);
          if (!valid()) return;
          // Offline cached results and deferred rendering must not cause
          // an immediate retry loop against an already newer revision.
          sharedLiveRetryAt=Date.now()+(window._shRev<result.rev?5000:250);
        } else {
          sharedLiveRetryAt=Date.now()+250;
        }
      } catch (_) {
        if (valid()) sharedLiveRetryAt=Date.now()+15000;
      } finally {
        clearTimeout(timeout);
        if (sharedLiveJob===job) {
          sharedLiveJob=null;
          W.sharedLive();
        }
      }
    })();
  };

  // Объединяем параллельные запросы только безопасного чтения.
  // Каждый вызов получает собственную копию, а после ответа снова доступна свежая загрузка.
  const COALESCED_READS = new Set([
    '/api/todos', '/api/notes', '/api/reminders', '/api/shop', '/api/map/places',
    '/api/today', '/api/shared'
  ]);
  const pendingReads = new Map();
  let readGeneration=0;
  function invalidateCoalescedReads() {
    // All online reads started before a write's response (or an uncertain
    // network outcome) belong to the previous snapshot, never to its reload.
    readGeneration++; pendingReads.clear();
  }
  W.readJson = async function (input, options, onCached) {
    const url = new URL(input, location.href);
    const eligible=url.origin===location.origin&&!url.search&&
      (COALESCED_READS.has(url.pathname)||/^\/api\/shared\/[1-9]\d*$/.test(url.pathname))&&
      (!options?.method||options.method.toUpperCase()==='GET')&&owned()&&!readAuthBlocked;
    if (!eligible || options != null || refreshing) {
      // A revision-triggered or explicitly fresh refresh must validate fresh
      // server state and never join an older GET. Still protect its cache
      // write/return against a local mutation occurring during that request.
      const generation=eligible?readGeneration:undefined;
      const data=await readJsonOriginal(input, refreshing && options == null
        ? {cache:'no-store'} : options, onCached,generation);
      if(eligible){
        if(!owned()||readAuthBlocked)throw Error('Открыть приложение заново для входа');
        if(generation!==readGeneration)return W.readJson(input,options,onCached);
      }
      return data;
    }
    const name = url.pathname;
    let item = pendingReads.get(name);
    if (!item) {
      const callbacks = new Set(), generation=readGeneration;
      const request = readJsonOriginal(input, options, timestamp => {
        callbacks.forEach(callback => {
          try { callback(timestamp); } catch (_) {}
        });
      },generation);
      item = {request,callbacks,generation};
      pendingReads.set(name,item);
      const active = item;
      request.then(
        () => { if (pendingReads.get(name) === active) pendingReads.delete(name); },
        () => { if (pendingReads.get(name) === active) pendingReads.delete(name); }
      );
    }
    if (typeof onCached === 'function') item.callbacks.add(onCached);
    const data=await item.request;
    if(!owned()||readAuthBlocked)throw Error('Открыть приложение заново для входа');
    // An earlier GET may finish AFTER the new read. Reuse the new flight
    // rather than return its stale result to a renderer or draft consumer.
    if(item.generation!==readGeneration)return W.readJson(input,options,onCached);
    return structuredClone(data);
  };
  // НП: При первом открытии наполняем офлайн-кэш после появления основного
  // НП: экрана, ограничивая фоновые запросы двумя одновременными чтениями.
  const BOOT_READ_CACHE_PATHS = [
    '/api/notes','/api/todos','/api/reminders','/api/shop','/api/checks','/api/todos/lists'
  ];
  let bootReadCacheScheduled = false;
  function scheduleBootReadCache() {
    if (bootReadCacheScheduled || !owned() || navigator.onLine === false) return;
    bootReadCacheScheduled = true;
    const warmCache = () => {
      let next = 0;
      const worker = async () => {
        while (next < BOOT_READ_CACHE_PATHS.length && owned() && navigator.onLine !== false) {
          const path = BOOT_READ_CACHE_PATHS[next++];
          try { await W.readJson(path); } catch (_) {}
        }
      };
      Promise.all([worker(),worker()]).catch(() => {});
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(warmCache,{timeout:1800});
    } else setTimeout(warmCache,800);
  }
  function waitForPrimaryScreen() {
    if (window._npcoreTodaySettled ||
        typeof currentTab !== 'undefined' && currentTab !== 'today') {
      scheduleBootReadCache();
    } else {
      window.addEventListener('npcore-today-settled',scheduleBootReadCache,{once:true});
    }
  }
  W.searchOffline = async function (query,options={}) {
    if(!owned() || readAuthBlocked)throw Error('Открыть приложение заново');
    const result={q:query,notes:[],todos:[],checks:[],reminders:[],offline:true}, map={note:'notes',todo:'todos',reminder:'reminders',check:'checks'};
    let found=false,updated=Infinity;
    const normalize=value=>String(value || '').normalize('NFC').toLocaleLowerCase().replace(/ё/g,'е').trim().replace(/\s+/g,' ');
    const tagPattern=/(?<![\p{L}\p{N}_])#([\p{L}\p{N}_-]+)/gu;
    const tagMatches=value=>Array.from(normalize(value).matchAll(tagPattern),m=>m[1]);
    const tags=tagMatches(query), days=new Set();
    const words=normalize(String(query||'').replace(tagPattern,' ').replace(/(?<!\S)(\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4})(?!\S)/g,value=>{
      const day=value.includes('.')?value.split('.').reverse().join('-'):value;
      const d=new Date(day+'T00:00:00Z');
      if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==day)throw Error('Неверная дата в запросе');
      days.add(day);return ' ';
    }));
    if(days.size>1)throw Error('Для периода используй фильтр по датам');
    const day=[...days][0]||'';
    if(options.after&&options.before&&options.after>options.before)throw Error('Начальная дата позже конечной');
    const msk=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
    for(const type of Object.keys(map)) {
      if(options.kind && options.kind!=='all' && options.kind!==type)continue;
      const path='/api/'+map[type],cached=await transaction('readonly',store=>store.get(prefix+'cache:'+path));
      if(!owned())throw Error('Пользователь изменился');if(!cached)continue;found=true;updated=Math.min(updated,cached.updated);
      let items=Array.isArray(cached.data)?cached.data:cached.data.items || [];
      if(type==='check')items=items.flatMap(list=>(list.items || []).map(item=>({list:list.name,text:item.t,done:!!item.d,subtasks:item.s||[]})));
      result[map[type]]=items.flatMap(item=>{
        const itemTags=Array.isArray(item.tags)?item.tags:String(item.tags||'').split(',');
        const exactTags=new Set([...itemTags.map(t=>normalize(t).replace(/^#/,'')),...tagMatches(item.text)]);
        if(tags.some(tag=>!exactTags.has(tag)))return [];
        const dates=type==='reminder'?[['Напоминание',item.datetime_local]]:[['Создано',item.created_at]];
        if(type==='todo'){
          dates.push(['План',item.plan_day]);
          if(Number.isFinite(item.deadline_at)&&item.deadline_at>0)dates.push(['Срок',msk.format(new Date(item.deadline_at*1000)).replace(' ','T')]);
        }
        const matched=dates.find(([,value])=>{const d=String(value||'').slice(0,10);return /^\d{4}-\d{2}-\d{2}$/.test(d)&&(!options.after||d>=options.after)&&(!options.before||d<=options.before)&&(!day||d===day);});
        if((options.after||options.before||day)&&!matched)return [];
        const hay=normalize([item.text,item.list,...itemTags,...(item.subtasks||[]).map(step=>step.text||step.t),...(item.attachments||[]).map(a=>a.name)].join(' '));
        if(!words.split(' ').every(word=>hay.includes(word))||
          (options.list&&normalize(item.list)!==normalize(options.list))||
          (options.attachments&&options.attachments!=='any'&&(options.attachments==='yes')!==!!item.attachments?.length)||
          (['todo','check'].includes(type)&&options.status&&options.status!=='any'&&(options.status==='done')!==!!item.done))return [];
        return [{rank:words&&hay.includes(words)?100:1,item:matched?{...item,search_date:matched[1],search_date_label:matched[0]}:item}];
      }).sort((a,b)=>b.rank-a.rank).slice(0,50).map(hit=>hit.item);
    }
    if(!found)throw Error('Для просмотра сначала открыть этот раздел при связи');
    window._offlineBar?.(updated);return result;
  };
  const storeBusy = new Set(), storeIntents = new Map();
  W.storeVisitState = detail => {
    const all = detail?.kind==='shop' && Array.isArray(detail.store_visits) ?
      detail.store_visits.filter(v=>Number(v.expires_at)>Date.now()/1000) : [];
    return {all,mine:all.find(v=>v.me)||null};
  };
  W.storeVisitMarkup = function(detail) {
    if (detail.kind!=='shop'||!Array.isArray(detail.store_visits)) return '';
    const {all,mine}=W.storeVisitState(detail), id=Number(detail.id);
    if (!Number.isSafeInteger(id)||id<=0) return '';
    const escape=value=>{const el=document.createElement('span');el.textContent=String(value||'');return el.innerHTML;};
    const names=all.filter(v=>!v.me).map(v=>escape(v.name));
    const status=names.length?'<p role="status">В магазине: '+names.join(', ')+'</p>':'';
    const newCount=mine?(detail.items||[]).filter(i=>!i.done&&Number(i.id)>Number(mine.start_item_id)).length:0;
    return '<section class="np-store-panel">'+status+(mine?
      '<strong>🛒 Ты в магазине · Новых товаров: '+newCount+'</strong><p>Показываем только некупленные товары. Режим выключится через 3 часа.</p>':
      '<p>Сообщи участникам, что можно добавить товары.</p>')+
      '<button class="np-store-action np-action-primary" type="button" onclick="NPWorkspace.changeStoreVisit('+id+')"'+
      (storeBusy.has(id)?' disabled':'')+'>'+(mine?'Завершить покупки':'🛒 Я в магазине')+'</button></section>';
  };
  W.storeNewBadge = (detail,item) => {
    const mine=W.storeVisitState(detail).mine;
    return mine&&!item.done&&Number(item.id)>Number(mine.start_item_id)?
      '<span class="np-store-new-tag">🆕 Добавлено после начала</span>':'';
  };
  W.changeStoreVisit = async function(id) {
    const current=()=>owned()&&document.body.dataset.npView==='shared'&&window._shOpen===id&&window._shCurrentDetail?.id===id;
    if(!current()||storeBusy.has(id))return;
    if(navigator.onLine===false){notify('Для режима магазина нужна связь');return;}
    const before=W.storeVisitState(window._shCurrentDetail).mine;
    if(!before&&!window.confirm('Включить режим магазина и отправить уведомление другим участникам с включёнными уведомлениями?'))return;
    if(!current())return;
    let body;
    try{
      if(before)body={action:'finish',session_id:before.session_id};
      else {let token=storeIntents.get(id);if(!token){token=key();storeIntents.set(id,token);}
        body={action:'start',request_id:token};}
    }catch(error){notify(error.message);return;}
    storeBusy.add(id);
    const button=$('shared-list')?.querySelector('.np-store-action');if(button)button.disabled=true;
    try{
      const response=await timedFetch('/api/shared/'+id+'/store-visit',{method:'POST',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'}).finally(invalidateCoalescedReads);
      const data=await response.json();
      if(!current())return;
      if(!response.ok||!data.ok)throw Error(data.error||data.detail||'Не удалось изменить режим');
      storeIntents.delete(id);
      notify(data.active?(data.changed?'Режим магазина включён'+(data.recipients?' · уведомления подготовлены: '+data.recipients:' · без новой рассылки'):'Режим магазина уже включён'):
        before?'Покупки завершены':'Предыдущее посещение завершено');
    }catch(error){if(current())notify(error.message||'Нет связи; проверь статус и повтори');}
    finally{
      storeBusy.delete(id);
      if(current()){
        if(button)button.disabled=false;
        const live=$('shared-list')?.querySelector('.np-store-action');if(live)live.disabled=false;
        await window._shLoadList?.(true);
      }
    }
  };

  // Warn without merging quantities or deleting anything. Include only explicitly confirmed names.
  W.confirmSharedDuplicates = function(body, listId) {
    const detail = window._shCurrentDetail;
    if (!detail || detail.id !== listId || detail.kind !== 'shop') return true;
    const key = text => String(text).trim().replace(/\s+/g,' ').toLowerCase();
    const seen = new Map(), duplicates = new Map();
    for (const item of detail.items || []) {
      if (item.done) continue;
      const name = key(item.text);
      const caption = item.text + (item.quantity && item.unit ? ' · '+item.quantity+' '+item.unit : '');
      seen.set(name, caption);
    }
    for (const raw of String(body.text).split(/[,\n]/)) {
      const text = raw.trim(), name = key(text);
      if (!name) continue;
      if (seen.has(name)) duplicates.set(name, seen.get(name));
      else seen.set(name,text+' · повтор в новом вводе');
    }
    if (duplicates.size && !window.confirm('Похожие позиции уже есть:\n'+[...duplicates.values()].join('\n')+
        '\n\nДобавить отдельные покупки'+(body.quantity&&body.unit?' · '+body.quantity+' '+body.unit+' на позицию':'')+'?')) return false;
    body.confirmed_duplicates = [...duplicates.keys()];
    return true;
  };

  W.repeatPurchases = async function(listId) {
    const current = () => owned() && document.body.dataset.npView === 'shared' &&
      window._shCurrentDetail?.id === listId && window._shCurrentDetail.kind === 'shop' && window._shOpen === listId;
    if (!current()) return;
    $('records-sheet')?.remove();
    const overlay=document.createElement('div');overlay.id='records-sheet';overlay.className='workspace-sheet';
    const box=document.createElement('div');box.className='workspace-sheet-box';box.setAttribute('role','dialog');
    box.setAttribute('aria-modal','true');box.setAttribute('aria-label','Повторить покупки');
    const heading=document.createElement('h2');heading.textContent='Повторить покупки';
    const status=document.createElement('p');status.setAttribute('role','status');status.textContent='Загружаю…';
    const rows=document.createElement('div'),close=button('Закрыть',()=>overlay.remove());
    box.append(heading,status,rows,close);overlay.append(box);document.body.append(overlay);close.focus();
    overlay.addEventListener('keydown',e=>{if(e.key==='Escape')overlay.remove();});
    const alive=()=>overlay.isConnected&&current();
    const nameKey=text=>String(text||'').trim().replace(/\s+/g,' ').toLocaleLowerCase('ru');
    function choose(item) {
      if(!alive())return;
      const text=$('sh-add-in'),quantity=$('sh-add-quantity'),unit=$('sh-add-unit'),custom=$('sh-add-unit-custom');
      if(!text||!quantity||!unit||!custom)return;
      if(W.isWriting()||$('shared-list')?.querySelector('[data-restore-draft]')||text.value.trim()||quantity.value!=='1'||unit.value!=='шт'||custom.value.trim()||
        window.NPSharedImages?.hasNewPhoto(listId)){
        status.textContent='Сначала сохрани или очисти текущий черновик покупки.';return;
      }
      if(window._shCurrentDetail.items.some(row=>!row.done&&nameKey(row.text)===nameKey(item.text))){
        status.textContent='Этот товар уже есть среди невыполненных покупок.';return;
      }
      text.value=item.text;
      const known=typeof item.quantity==='string'&&typeof item.unit==='string'&&item.quantity&&item.unit;
      quantity.value=known?item.quantity:'';
      unit.value=known&&[...unit.options].some(o=>o.value===item.unit&&o.value!=='custom')?item.unit:known?'custom':'';
      custom.value=unit.value==='custom'?item.unit:'';custom.hidden=unit.value!=='custom';
      W.snapshot($('shared-list'),true);overlay.remove();(known?text:quantity).focus();
      notify(known?'Покупка подготовлена. Проверь количество и нажми +.':'Старое количество не сохранено. Укажи количество и единицу, затем нажми +.');
    }
    try{
      const response=await fetch('/api/shared/'+listId+'/repeat-purchases',{cache:'no-store'});
      const data=await response.json();if(!alive())return;
      if(!response.ok||!data.ok||!Array.isArray(data.items))throw Error(data.error||data.detail||'Не удалось загрузить покупки');
      status.textContent=data.items.length?'Выбери товар, проверь количество и нажми +. Уже открытые покупки скрыты.':'Нет предыдущих покупок для повторения.';
      const frequent=data.items.filter(item=>Number.isSafeInteger(item.purchase_count)&&item.purchase_count>=2)
        .sort((a,b)=>b.purchase_count-a.purchase_count).slice(0,5);
      const recent=data.items.filter(item=>!frequent.includes(item));
      for(const [label,items] of [['⭐ Рекомендуем повторить',frequent],['Недавние покупки',recent]]){
        if(!items.length)continue;
        const section=document.createElement('h3');section.textContent=label;rows.append(section);
        for(const item of items){
          if(typeof item.text!=='string'||!item.text.trim())continue;
          const row=document.createElement('div');row.className='workspace-card';
          const title=document.createElement('p');title.textContent=item.text;
          const caption=document.createElement('small');caption.textContent=item.quantity&&item.unit?
            String(item.quantity).replace('.',',')+' '+item.unit:'Количество ранее не сохранялось';
          if(frequent.includes(item))caption.textContent+=' · покупок в истории: '+item.purchase_count;
          row.append(title,caption,button('Повторить',()=>choose(item)));rows.append(row);
        }
      }
    }catch(error){if(alive())status.textContent=error.message||'Нет связи. Повтори при подключении.';}
  };
  W.showSharedHistory = function(listId) {
    $('records-sheet')?.remove();
    const overlay=document.createElement('div');overlay.id='records-sheet';overlay.className='workspace-sheet';
    const box=document.createElement('div');box.className='workspace-sheet-box';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-label','История списка');
    const heading=document.createElement('h2');heading.textContent='История списка';box.append(heading);
    const rows=document.createElement('div'),message=document.createElement('p');box.append(message,rows);
    let before=0,busy=false;const seen=new Set();
    const labels={group:'изменил группу',ungroup:'удалил группу',create:'создал список',add:'добавил пункт',edit:'изменил пункт',done:'отметил выполненным',undone:'вернул в работу',del:'удалил пункт',clear:'убрал выполненные пункты',rename:'переименовал список',invite:'пригласил участника',join:'присоединился к списку',leave:'вышел из списка',kick:'удалил участника'};
    const more=button('Загрузить ещё',load),close=button('Закрыть',()=>overlay.remove());box.append(more,close);overlay.append(box);document.body.append(overlay);close.focus();
    async function load(){if(busy || !owned())return;busy=true;more.disabled=true;message.textContent='Загружаю историю…';
      try{const data=await W.readJson('/api/shared/'+listId+'/history'+(before?'?before='+before:''));if(!overlay.isConnected || !owned())return;
        for(const event of data.items || []){if(seen.has(event.id))continue;seen.add(event.id);const row=document.createElement('div');row.className='workspace-card';
          const text=document.createElement('p');text.textContent=event.actor+' · '+(labels[event.action] || event.action)+(event.target?' · '+event.target:'')+(event.text?' · '+event.text:'');
          const time=document.createElement('small');time.textContent=new Date(event.ts*1000).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК';row.append(text,time);
          if(data.can_delete===true){
            const remove=button('Удалить',async()=>{
              if(!confirm('Удалить только это событие из истории?'))return;
              remove.disabled=true;
              try {
                const response=await fetch('/api/shared/'+listId+'/history/'+event.id,{method:'DELETE'});
                const result=await response.json();
                if(!response.ok || !result.ok)throw Error(result.error || result.detail || 'Не удалось удалить событие');
                seen.delete(event.id);
                row.remove();
                message.textContent=seen.size?'':'История пока пуста';
              }catch(error){
                message.textContent=error.message;
                remove.disabled=false;
              }
            });
            remove.classList.add('np-action-danger');
            row.append(remove);
          }
          rows.append(row);}
        before=data.next_before;more.hidden=!before;message.textContent=seen.size?'':'История пока пуста';
      }catch(error){if(overlay.isConnected)message.textContent=error.message || 'Не удалось загрузить историю';}
      finally{busy=false;more.disabled=false;}}
    load();
  };
  function init() {
    bootUID = owner(); if (!bootUID) return; prefix = 'npcore_workspace_v1:'+bootUID+':'; nativeFetch = window.fetch.bind(window);
    const cached = read('preferences',prefs);
    function safeToday(value) { return {order:Array.isArray(value?.order) ? Array.from(new Set(value.order.filter(x => BLOCKS.includes(x)))) : [],hidden:Array.isArray(value?.hidden) ? Array.from(new Set(value.hidden.filter(x => BLOCKS.includes(x)))) : [],compact:value?.compact === true,...(value?.hide_week_expenses===true?{hide_week_expenses:true}:{})}; }
    prefs = {today:safeToday(cached?.today),version:typeof cached?.version === 'string' ? cached.version : undefined}; pendingPrefs = read('pending-today',null); if (pendingPrefs) { pendingPrefs = safeToday(pendingPrefs); prefs.today = pendingPrefs; prefsDirty = true; }
    const originalToast = window.toast;
    let explicitNotice=false;
    W.noticeSaved = (result,message) => {
      const queuedMessage = result?.queue_state==='review' ? 'Правка на устройстве · нужно проверить синхронизацию' : result?.queue_state==='auth' ? 'Сохранено на устройстве · открой MiniApp заново' : 'Сохранено на устройстве · ждёт отправки';
      explicitNotice=true; try { return window.toast?.(result?.queued ? queuedMessage : message); } finally { explicitNotice=false; }
    };
    window.toast = function (s) { if (!explicitNotice && Date.now()-lastQueued < 2500 && /Сохранено|Создано|Добавлено/.test(s)) s = 'Сохранено на устройстве · ждёт отправки'; return originalToast?.(s); };
    window.fetch = async function (input,options) {
      const url = new URL(typeof input === 'string' ? input : input.url,location.href), method = (options?.method || (typeof input !== 'string' && input.method) || 'GET').toUpperCase();
      if (url.origin !== location.origin) return nativeFetch(input,options);
      if (!owned()) {
        if (url.pathname.startsWith('/api/') && !['GET','HEAD'].includes(method)) throw Error('Аккаунт изменился. Открой MiniApp заново');
        return nativeFetch(input,options);
      }
      if (method === 'POST' && typeof options?.body === 'string') { let body; try { body = JSON.parse(options.body); } catch (_) {} if (body && W.canQueue(url.pathname,body)) return enqueue(url.pathname,body,undefined,undefined,undefined,options?.npcoreReceipt); }
      if (method === 'POST' && url.pathname === '/api/records/with-attachments' && options?.body instanceof FormData) {
        const body = JSON.parse(options.body.get('record')); const files = options.body.getAll('files').map(file => ({file:file.slice(0,file.size,file.type),name:file.name,type:file.type})); return enqueue(url.pathname,body,files);
      }
      let body, root, editCheckpoint;
      if (['PUT','PATCH'].includes(method) && typeof options?.body === 'string') {
        try { body = JSON.parse(options.body); } catch (_) {}
        if (/^\/api\/(notes|todos)\/\d+$/.test(url.pathname)) root = $('qc-overlay'); else if (/^\/api\/reminders\/\d+$/.test(url.pathname)) root = $('modal-overlay');
        if (!matchingEdit(root,url.pathname)) root=null;
        if (body && root) {
          editCheckpoint=W.saveCheckpoint(root.id);
          const baseline = root._workspaceBaseline || {}, field = root.id === 'qc-overlay' ? 'qc-text' : 'rem-text';
          if (typeof baseline[field] === 'string') body.expected_text = baseline[field];
          if (url.pathname.startsWith('/api/notes/') && typeof baseline['qc-tags'] === 'string') body.expected_tags = baseline['qc-tags'].split(',').map(x => x.trim()).filter(Boolean);
          if (url.pathname.startsWith('/api/todos/')) body.expected_list = baseline['qc-list'] === '__custom' ? baseline['qc-list-custom'] : baseline['qc-list'];
          if (url.pathname.startsWith('/api/todos/') && root._recordPlanning) body.expected_planning = root._recordPlanning;
          if (url.pathname.startsWith('/api/todos/') && Array.isArray(root._recordSubtasks)) body.expected_subtasks = root._recordSubtasks;
          options = Object.assign({},options,{body:JSON.stringify(body)});
        }
      }
      // НП: Изменения геонапоминаний обрабатывает штатный API.
      // НП: Офлайн-очередь не поддерживает геопараметры.
      const reminderGeoEdit =
        method === 'PATCH' &&
        /^\/api\/reminders\/[1-9]\d*$/.test(url.pathname) &&
        body &&
        Object.keys(body).some(
          key=>key.startsWith('geo_') && body[key] != null
        );

      if(reminderGeoEdit) {
        const response = await nativeFetch(input,options).finally(invalidateCoalescedReads);
        if(response.ok &&
           (await response.clone().json().catch(()=>({}))).ok===true) {
          window.NPRecords?.summaryDrop();
          W.refreshReadCache(url.pathname);
          if(editCheckpoint) await W.acknowledgeSaved(editCheckpoint);
        }
        return response;
      }

      if(body && updatePath(url.pathname,method)) {
        const base=await mutationBase(url.pathname);
        if(base){
          if(/^\/api\/shared\/items\//.test(url.pathname) && Number.isInteger(body.version))base.version=body.version;
          if(typeof body.expected_text==='string')base.text=body.expected_text;
          if(Number.isSafeInteger(body.expected_next_run_utc_ts) && url.pathname.startsWith('/api/reminders/'))base.next_run_utc_ts=body.expected_next_run_utc_ts;
          if(Array.isArray(body.expected_tags))base.tags=body.expected_tags;
          if(typeof body.expected_list==='string')base.list=body.expected_list;
          if(typeof body.expected_done==='boolean')base.done=body.expected_done;
          if(body.expected_plan){base.plan_day=body.expected_plan.plan_day;base.plan_time=body.expected_plan.plan_time;}
          if(body.expected_planning){base.priority=body.expected_planning.priority;base.deadline_at=body.expected_planning.deadline_at;}
          if(Array.isArray(body.expected_subtasks))base.subtasks=body.expected_subtasks;
          // Existing editor guards stay attached; the durable envelope carries the original snapshot too.
          // НП: Пустые геополя не нужны офлайн-очереди обычных напоминаний.
          const queuedBody = /^\/api\/reminders\/[1-9]\d*$/.test(url.pathname)
            ? Object.fromEntries(Object.entries(body).filter(
                ([key,value])=>!key.startsWith('geo_') || value != null
              ))
            : body;
          const result=await enqueue(url.pathname,queuedBody,undefined,method,base);
          return result;
        }
        if(navigator.onLine===false)throw Error('Для правки без связи сначала открыть запись при интернете');
      }
      const request=nativeFetch(input,options);
      const response=await (method==='GET'||method==='HEAD'?request:request.finally(invalidateCoalescedReads));
      if (editCheckpoint && response.ok && (await response.clone().json().catch(() => ({}))).ok === true) await W.acknowledgeSaved(editCheckpoint);
      if (method === 'GET' && url.pathname === '/api/birthdays' && response.ok && owned())
        reconcileBirthdayEdits(await response.clone().json().catch(() => null));
      if (method !== 'GET') window.NPRecords?.summaryDrop();
      if (method !== 'GET' && response.ok && (await response.clone().json().catch(() => ({}))).ok === true) W.refreshReadCache(url.pathname);
      return response;
    };
    const bar = document.createElement('div'); bar.id = 'workspace-bar'; bar.hidden = true;
    const drafts = button('Мои черновики',W.showDrafts); drafts.id = 'workspace-drafts'; const state = document.createElement('span'); state.id = 'workspace-status'; state.setAttribute('role','status'); bar.append(drafts,state);
    const tabs = document.querySelector('.tabs'); if (tabs) tabs.after(bar); else document.body.prepend(bar);
    const host = document.createElement('section'); host.id = 'workspace-today'; const today = $('today-list');
    if (today) { today.before(host); const settings = button('⚙ Мой экран',W.showToday); settings.id = 'workspace-today-settings'; host.append(settings); host.append(today); ['shared-widget','cd-box','since-box','fx-box','time-calc-box','today-qr','today-ocr'].forEach((id,i) => { const node = $(id); if (node) { node.dataset.workspaceBlock = ['shared','countdown','since','fx','time','qr','ocr'][i]; host.appendChild(node); } });
      ['separator1','separator2','separator3','separator4','separator5','separator6','separator7','separator8','separator9','separator10','separator11','separator12','separator13'].forEach(id => {
        const line = document.createElement('div');
        line.dataset.workspaceBlock = id;
        line.className = 'workspace-today-separator';
        line.setAttribute('role','separator');
        line.setAttribute('aria-label', 'Разделитель');
        host.appendChild(line);
      });
    }
    // Постнов Никита
    // Нейтральная горизонтальная линия для визуального разделения блоков.
    const separatorStyle = document.createElement('style');
    separatorStyle.textContent = '#workspace-today .workspace-today-separator{display:block;height:0;min-height:0;border:0;border-top:1px solid var(--border);margin:7px 4px;opacity:.55;pointer-events:none}#workspace-today .workspace-today-separator[hidden]{display:none!important}';
    separatorStyle.textContent += '#workspace-today #today-ocr{border-color:var(--overlay-strong)!important;background:var(--card)}';
    document.head.appendChild(separatorStyle);
    const style = document.createElement('style'); style.textContent = '#workspace-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:6px 0 12px;font-size:12px;color:var(--hint)}#workspace-bar button,#workspace-today-settings,.workspace-sheet button{padding:8px 12px;border-radius:9px;border:1px solid var(--border);background:var(--secondary);color:var(--text);cursor:pointer}#workspace-today{display:flex;flex-direction:column}#workspace-today[hidden],[data-workspace-block][hidden]{display:none!important}#workspace-today #today-list:not([style*="display: none"]){display:contents}#workspace-today-settings{align-self:flex-end;margin-bottom:8px;order:-2}#workspace-today .today-head,#workspace-today .today-sum,#workspace-today .today-empty{order:-1}.workspace-compact .today-item{padding:7px 9px}.workspace-compact .today-sec{margin-bottom:6px}.workspace-sheet{position:fixed;inset:0;z-index:99990;background:#0009;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box}.workspace-sheet-box{font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:540px;width:100%;max-height:85dvh;overflow:auto;background:var(--bg);color:var(--text);border-radius:16px;padding:18px;box-sizing:border-box}.workspace-sheet-box h2{font-size:18px}.workspace-sheet-box p{overflow-wrap:anywhere}.workspace-sheet-box button{font:inherit;min-height:44px;margin:4px}.workspace-sheet-box button:disabled{opacity:.6;cursor:wait}.workspace-sheet-box [data-remove-confirm]{margin-top:8px;padding:10px;border:1px solid var(--border);border-radius:10px}.workspace-sheet-box textarea{width:95%;min-height:90px}.workspace-card{padding:10px 0;border-bottom:1px solid var(--border)}.workspace-row{display:flex;align-items:center;gap:4px}.workspace-row label{flex:1}.workspace-row input{width:auto}'; document.head.appendChild(style);
    style.textContent += '.np-store-panel{padding:10px 12px;border:1px solid var(--border);border-radius:12px;margin:10px 0;background:var(--secondary);overflow-wrap:anywhere}.np-store-panel p{margin:5px 0;font-size:13px}.np-store-action{min-height:44px;width:100%;margin-top:5px;border-radius:10px;padding:8px 12px}.np-store-new-tag{display:block;color:var(--link);font-size:12px;font-weight:650;margin-top:3px}';
    style.textContent += '#npcore-miniapp body #shared-list.np-store-mode .shop-item{display:grid!important;grid-template-columns:48px minmax(0,1fr)!important;gap:8px 10px;align-items:center}#npcore-miniapp body #shared-list.np-store-mode .shop-check{grid-area:1/1;width:44px!important;height:44px!important;box-sizing:border-box}#npcore-miniapp body #shared-list.np-store-mode .shop-text{grid-area:1/2;min-height:44px;display:flex;flex-direction:column;justify-content:center}#npcore-miniapp body #shared-list.np-store-mode :is(.shop-item>.icon-btn,.sh-item-order,.sh-tools,.sh-group-head>.icon-btn){display:none!important}#npcore-miniapp body #shared-list.np-store-mode .sh-quantity-controls>button{min-height:44px!important}';
    style.textContent += '#workspace-bar[hidden]{display:none!important}.np-sync-label{display:block;color:var(--link);font-size:12px;line-height:1.4;margin:4px 0;overflow-wrap:anywhere}';
    style.textContent += '.workspace-sheet-box .workspace-compact-toggle,.workspace-sheet-box .workspace-week-expenses-toggle{display:flex;align-items:center;gap:8px;margin-top:12px}.workspace-compact-toggle input,.workspace-week-expenses-toggle input{width:auto;margin:0;flex-shrink:0}.workspace-sheet-box button.workspace-today-save{display:block;width:100%;box-sizing:border-box;margin:14px 0 0;background:var(--btn);color:var(--btn-text);border-color:var(--btn)}';
    document.addEventListener('input',event => { const root = event.target.closest(ROOT_SELECTOR); if (root) { if (root.id === 'modal-overlay' && event.target.id === 'rem-text') root._workspaceTextEdited = true; W.snapshot(root,true); if (root.id === 'qadd-ov') W.scheduleFiles(); } });
    document.addEventListener('change',event => { const root = event.target.closest(ROOT_SELECTOR); if (root) { W.snapshot(root,true); W.scheduleFiles(); } });
    // НП: Несвязанные изменения DOM больше не запускают обработку всех форм.
    const pendingRoots = new Set();
    let pendingToday = false;
    new MutationObserver(changes => {
      const affected = affectedWorkspaceMutations(changes);
      affected.ids.forEach(id => pendingRoots.add(id));
      if (affected.today) pendingToday = true;
      if (!pendingRoots.size && !pendingToday || restoreTimer) return;
      restoreTimer = setTimeout(() => {
        restoreTimer = null;
        const ids = [...pendingRoots];
        pendingRoots.clear();
        const updateToday = pendingToday;
        pendingToday = false;
        ids.forEach(id => {
          const root = $(id);
          if (!root) return;
          if (visible(root)) activate(root);
          else { root._workspaceContext = null; root._workspaceField = null; }
        });
        if (updateToday) applyToday();
      }, 0);
    }).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style']});
    window.addEventListener('pagehide',() => { W.captureAll(); stopped = true; stopSharedLive(); }); window.addEventListener('pageshow',() => { stopped = false; W.sync(); W.sharedLive(); }); document.addEventListener('visibilitychange',() => { W.captureAll(); W.scheduleFiles(); if (!document.hidden) { sendPreferences(); W.sync(); sharedLiveRetryAt=0; } W.sharedLive(); });
    const resume = () => { sendPreferences(); W.sync(); }; window.addEventListener('online',()=>{resume();sharedLiveRetryAt=0;W.sharedLive();}); window.addEventListener('offline',stopSharedLive); window.addEventListener('focus',resume);
    document.addEventListener('focusout',() => { if (deferred) setTimeout(W.sync,150); }); document.addEventListener('keydown',e => { const modal = $('workspace-sheet'); if (!modal || !modal.contains(e.target)) return; if (e.key === 'Escape') { modal.remove(); $('workspace-drafts')?.focus(); if (deferred) W.sync(); } if (e.key === 'Tab') { const nodes = Array.from(modal.querySelectorAll('button,input,textarea,select')).filter(node => !node.disabled && !node.hidden); const index = nodes.indexOf(document.activeElement); if (nodes.length && (e.shiftKey && index <= 0 || !e.shiftKey && index === nodes.length-1)) { e.preventDefault(); nodes[e.shiftKey ? nodes.length-1 : 0].focus(); } } });
    try { Telegram.WebApp.onEvent('activated',resume); } catch (_) {}
    W.refreshReadCache = function (path,type) {
      if(!owned() || readAuthBlocked || navigator.onLine===false)return;
      const target=type ? {note:'/api/notes',todo:'/api/todos',reminder:'/api/reminders'}[type] : /(?:todos|todo_done|todo\/)/.test(path)?'/api/todos':/notes|note\//.test(path)?'/api/notes':/reminders/.test(path)?'/api/reminders':/shop/.test(path)?'/api/shop':null;
      if(path.startsWith('/api/shared/')){Promise.all([W.readJson('/api/shared'),...(/^\/api\/shared\/\d+\/items$/.test(path)?[W.readJson(path.replace('/items',''))]:[])]).catch(()=>{});if(typeof window.loadShared==='function')window.loadShared();}
      if(target) Promise.all([W.readJson(target),W.readJson('/api/today')]).catch(()=>{});
      if(target==='/api/todos'||path.startsWith('/api/expenses')||path.startsWith('/api/checks'))window.NPWeekOverview?.invalidate();
    };
    W.ready = restoreFiles().then(() => { filesRestored = true; }).catch(() => status('Файлы черновиков недоступны')).finally(async () => {
      filesReady = true;
      await W.clearLegacyMemeCache().catch(()=>{});
      try { for (const op of await operations()) if (op.state === 'auth') { op.state = 'waiting'; await updateOperation(op); } } catch (_) {}
      ROOTS.forEach(id => { if ($(id)) activate($(id)); }); applyToday(); badge(); resume();
      waitForPrimaryScreen();
    });
    setInterval(resume,20000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',init); else init();
})();


// Calendar-recurring QuickAdd drafts use the same validated creation API as
// the standalone recurring reminder form, including durable offline receipts.
window.NPQuickRecurring = (() => {
  const kinds = {monthly:'Ежемесячно',daily:'Ежедневно',weekly:'Еженедельно',weekdays:'По будням',yearly:'Ежегодно'};
  const weekdays = ['Понедельник','Вторник','Среда','Четверг','Пятница','Суббота','Воскресенье'];
  const months = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
  const validTime = v => typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
  const number = (v,lo,hi) => Number.isInteger(v) && v>=lo && v<=hi;
  function complete(item) {
    const r=item.recurrence;
    return !!r && Object.prototype.hasOwnProperty.call(kinds,r.kind) && validTime(r.hhmm) &&
      (!(r.kind==='monthly'||r.kind==='yearly') || number(r.day,1,31)) &&
      (r.kind!=='weekly'||number(r.weekday,0,6)) &&
      (r.kind!=='yearly'||number(r.month,1,12) && r.day<=new Date(2024,r.month,0).getDate());
  }
  function set(i,key,value) {
    const item=_qaItems[i];
    if (!item || !item.recurrence || item.type!=='reminder') return;
    if (key==='kind') {
      if (value==='once') { _qaSet(i,'recurrence',null); return; }
      if (!Object.prototype.hasOwnProperty.call(kinds,value)) return;
      _qaSet(i,'recurrence',{kind:value,hhmm:item.recurrence.hhmm||null});
    } else {
      const updated={...item.recurrence,[key]:key==='hhmm'?value||null:value===''?null:Number(value)};
      _qaSet(i,'recurrence',updated);
    }
  }
  function markup(item,i,disabled) {
    const r=item.recurrence;
    const field=(key,label,options,lo,hi) => {
      const id='qa-rec-'+key+'-'+i, action=' onchange="NPQuickRecurring.set('+i+',\''+key+'\',this.value)"';
      if (options) return '<label for="'+id+'">'+label+'</label><select id="'+id+'"'+disabled+action+'><option value="">Выбрать</option>'+
        options.map(([v,t])=>'<option value="'+v+'"'+(r[key]===v?' selected':'')+'>'+t+'</option>').join('')+'</select>';
      const val=key==='hhmm'?(validTime(r[key])?r[key]:''):(number(r[key],lo,hi)?String(r[key]):'');
      return '<label for="'+id+'">'+label+'</label><input id="'+id+'" type="'+(key==='hhmm'?'time':'number')+'" value="'+val+'"'+
        (key==='hhmm'?'':' min="'+lo+'" max="'+hi+'" inputmode="numeric"')+disabled+action+'>';
    };
    return '<div class="qadd-destination"><label for="qa-rec-kind-'+i+'">🔁 Повторение</label><select id="qa-rec-kind-'+i+'"'+disabled+
      ' onchange="NPQuickRecurring.set('+i+',\'kind\',this.value)"><option value="once">Однократно</option>'+
      Object.entries(kinds).map(([v,label])=>'<option value="'+v+'"'+(r.kind===v?' selected':'')+'>'+label+'</option>').join('')+'</select>'+
      (r.kind==='monthly'||r.kind==='yearly'?field('day','Число месяца (1–31)',null,1,31):'')+
      (r.kind==='yearly'?field('month','Месяц',months.map((t,j)=>[j+1,t])):'')+
      (r.kind==='weekly'?field('weekday','День недели',weekdays.map((t,j)=>[j,t])):'')+
      field('hhmm','Время (МСК)',null)+
      (!complete(item)?'<div class="qadd-note" role="status">Укажи расписание перед сохранением</div>':'')+
      (r.kind==='monthly'&&r.day>28?'<div class="qadd-note">В коротком месяце — последний день</div>':'')+'</div>';
  }
  async function save(item,text) {
    if (!complete(item)) throw Error('Укажи день и время повторения');
    if ((item.files||[]).length||item.attachment_request_id) throw Error('Повторяющееся напоминание пока без вложений. Удали вложения или сохрани их отдельно.');
    const r=item.recurrence, body={text,kind:r.kind,hhmm:r.hhmm,quick_recurrence:true};
    if (r.kind==='daily') { body.kind='multi_weekly';body.weekdays=[0,1,2,3,4,5,6]; }
    if (r.kind==='monthly'||r.kind==='yearly') body.day=r.day;
    if (r.kind==='yearly') body.month=r.month;
    if (r.kind==='weekly') body.weekday=r.weekday;
    return _qaPost('/api/reminders/recurring',body,item);
  }
  return {markup,set,save,complete};
})();

// Week overview is independent of the primary Today request.
window.NPWeekOverview=(()=>{
  let card, body, title, nav, selected=null, payload=null, owner='', hiddenExpenses=false;
  let active=false, timer, request=null, lastRead=0, failed=false, installed=false;
  const identity=()=>JSON.stringify([window.Telegram?.WebApp?.initDataUnsafe?.user?.id||0,window.NPCoreAndroidUid||0]);
  const el=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
  const button=(label,action)=>{const n=el('button',label);n.type='button';n.onclick=action;return n;};
  const dateLabel=iso=>new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(iso+'T12:00:00Z'));
  const earlier=iso=>{const d=new Date(iso+'T12:00:00Z');d.setUTCDate(d.getUTCDate()-7);return d.toISOString().slice(0,10);};
  function workouts(start,end,who){
    // Confirmed reports live on this device. Drafts are deliberately excluded.
    try{
      const prefix='npw2:'+who+':history:';let count=0;
      for(let i=0;i<localStorage.length;i++){
        const key=localStorage.key(i);if(!key?.startsWith(prefix))continue;
        const rows=JSON.parse(localStorage.getItem(key));
        if(!Array.isArray(rows))return null;
        for(const row of rows)if(Number.isFinite(row?.time)&&row.time>=start&&row.time<end)count++;
      }
      return count;
    }catch(_){return null;}
  }
  function navigate(tab){
    if(!active||owner!==identity()||!payload)return;
    if(tab==='dayplans'&&typeof window.openTodayPlanDay==='function')window.openTodayPlanDay(payload.start);
    else if(typeof window.showTab==='function')window.showTab(tab);
  }
  function render(){
    if(!card)return;
    const data=payload;
    title.textContent='📊 Моя неделя'+(data?' · '+dateLabel(data.start)+' – '+dateLabel(data.end):'');
    body.replaceChildren();nav.replaceChildren();
    const previous=button('‹',()=>choose(earlier(data.start)));previous.setAttribute('aria-label','Предыдущая неделя');
    const next=button('›',()=>{const d=new Date(data.start+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+7);const iso=d.toISOString().slice(0,10);choose(iso===data.current_start?null:iso);});next.setAttribute('aria-label','Следующая неделя');
    previous.disabled=!data||data.start<'2000-01-10';next.disabled=!data||data.start>=data.current_start;
    const refresh=button('↻',()=>{lastRead=0;schedule(true);});refresh.setAttribute('aria-label','Обновить неделю');
    nav.append(previous,next,refresh);
    const grid=el('div');grid.className='np-week-grid';body.append(grid);
    const pair=v=>v&&Number.isSafeInteger(v.done)&&Number.isSafeInteger(v.total)&&v.done>=0&&v.total>=v.done?v.done+' из '+v.total:'—';
    const tile=(label,value,tab,detail)=>{
      const b=button('',()=>navigate(tab));b.disabled=!data;
      b.append(el('span',label),el('strong',value));if(detail)b.append(el('small',detail));grid.append(b);
    };
    tile('✅ Задачи',pair(data?.tasks),'todos');
    tile('🗓 Планы',pair(data?.plans),'dayplans');
    const training=data?workouts(data.start_ms,data.end_ms,owner):null;
    tile('🏋️ Тренировки',training===null?'—':String(training),'checks','На этом устройстве');
    if(!hiddenExpenses){
      const amount=data?.expenses;
      tile('💰 Расходы',typeof amount==='number'&&Number.isFinite(amount)?new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',maximumFractionDigits:2}).format(amount):'—','expenses');
    }
    const note=el('small',failed?'Не удалось обновить. Нажми ↻.':data?'Задачи: созданные, со сроком или завершённые за неделю. Планы — по дате. Только сохранившиеся записи. — нет данных.':'Статистика загрузится после основных данных.');
    note.className='np-week-note';body.append(note);
  }
  function choose(week){
    if(!active||owner!==identity())return;
    selected=week;payload=null;failed=false;lastRead=0;
    request?.abort();request=null;render();schedule(true);
  }
  async function load(){
    timer=null;
    if(!active||!card?.open||owner!==identity()||document.hidden||!window._npcoreTodaySettled||request)return;
    const who=owner,week=selected,hide=hiddenExpenses,controller=new AbortController();
    request=controller;lastRead=Date.now();
    const timeout=setTimeout(()=>controller.abort(),10000);
    try{
      const query=new URLSearchParams({expenses:!hide?'true':'false'});if(week)query.set('monday',week);
      const response=await fetch('/api/workspace/week?'+query,{cache:'no-store',signal:controller.signal});
      if(!response.ok)throw Error('week request');
      const data=await response.json();
      const iso=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x);
      if(!data.ok||!iso(data.start)||!iso(data.end)||!iso(data.current_start)||!Number.isFinite(data.start_ms)||!Number.isFinite(data.end_ms)||data.end_ms<=data.start_ms||week&&data.start!==week)throw Error('week response');
      if(request!==controller||who!==identity()||who!==owner||!active||hide!==hiddenExpenses||week!==selected)return;
      payload=data;failed=false;render();
    }catch(_){
      if(request===controller&&who===identity()&&active){failed=true;payload=null;render();}
    }finally{clearTimeout(timeout);if(request===controller)request=null;}
  }
  function schedule(force=false){
    if(!active||!card?.open||!window._npcoreTodaySettled||document.hidden||request||timer)return;
    if(!force&&Date.now()-lastRead<30000)return;
    timer=setTimeout(load,force?0:450);
  }
  function apply(host,prefs,show){
    if(!installed){
      installed=true;
      window.addEventListener('npcore-today-settled',()=>schedule());
      window.addEventListener('online',()=>{lastRead=0;schedule();});
      document.addEventListener('visibilitychange',()=>{if(!document.hidden){lastRead=0;schedule();}});
      setInterval(()=>schedule(),60000);
    }
    const who=identity(),hide=prefs.hide_week_expenses===true;
    const allowed=show&&!prefs.hidden.includes('week_overview')&&Boolean(window.Telegram?.WebApp?.initDataUnsafe?.user?.id);
    const newOwner=who!==owner,changed=newOwner||hide!==hiddenExpenses;
    if(changed){request?.abort();request=null;clearTimeout(timer);timer=null;lastRead=0;payload=null;failed=false;if(who!==owner)selected=null;owner=who;hiddenExpenses=hide;}
    if(!card||card.parentElement!==host){
      card=el('details');card.className='today-sec np-week';card.dataset.workspaceBlock='week_overview';card.open=true;
      card.addEventListener('toggle',()=>{if(owner!==identity())return;try{localStorage.setItem('np-week-open:'+owner,card.open?'1':'0');}catch(_){}if(card.open){schedule();}else{request?.abort();request=null;clearTimeout(timer);timer=null;lastRead=0;}});
      title=el('summary');nav=el('div');nav.className='np-week-nav';body=el('div');card.append(title,nav,body);host.append(card);
      if(!document.getElementById('np-week-style')){
        const style=el('style');style.id='np-week-style';style.textContent='#workspace-today .np-week{padding:10px;border:1px solid var(--border);border-radius:11px;min-width:0;box-sizing:border-box}#workspace-today .np-week summary{cursor:pointer;min-height:44px;line-height:1.4;overflow-wrap:anywhere;align-content:center}#workspace-today .np-week-nav{display:flex;gap:6px;justify-content:space-between;margin:5px 0}#workspace-today .np-week button{font:inherit;min-height:44px;color:var(--text);background:var(--secondary);border:1px solid var(--border);border-radius:9px;padding:8px;max-width:100%;overflow-wrap:anywhere}#workspace-today .np-week-nav button{min-width:44px}#workspace-today .np-week-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}#workspace-today .np-week-grid button{display:flex;align-items:flex-start;flex-direction:column;gap:4px;text-align:left;min-width:0}#workspace-today .np-week small{display:block;color:var(--hint);line-height:1.4;font-size:.8em}#workspace-today .np-week-note{margin-top:7px}';
        document.head.append(style);
      }
      render();
    }else if(changed)render();
    if(newOwner){try{card.open=localStorage.getItem('np-week-open:'+owner)!=='0';}catch(_){card.open=true;}}
    if(!active&&allowed)lastRead=0;
    active=allowed;
    if(!active){request?.abort();request=null;clearTimeout(timer);timer=null;return;}
    schedule();
  }
  function invalidate(){lastRead=0;request?.abort();request=null;schedule();}
  return {apply,workouts,invalidate};
})();

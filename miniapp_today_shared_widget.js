/* NPCore: несколько общих списков на вкладке «Сегодня».
   Настройки отображения локальны для Telegram-пользователя; сами списки
   и их участники изменяются только на вкладке «Общие списки». */
(function () {
  'use strict';

  var key = '', pinned = [], configured = false, overview = [], sequence = 0;
  var details = new Map(), pending = new Set(), busy = false, timer = null;
  var choice = null, lastStatus = '';
  var MAX_PINNED = 50;

  function el(name) { return document.getElementById('shared-widget-' + name); }
  function userId() {
    var app = window.Telegram && window.Telegram.WebApp;
    var user = app && app.initDataUnsafe && app.initDataUnsafe.user;
    return user && /^\d+$/.test(String(user.id)) ? String(user.id) : 'local';
  }
  function settingsKey() { return 'shared_widget_v2:' + userId(); }
  function choiceKey() { return 'shared_widget_choice_v1:' + userId(); }
  function validId(value) {
    if (!/^[1-9]\d*$/.test(String(value))) return null;
    var n = Number(value);
    return Number.isSafeInteger(n) ? n : null;
  }
  function normalizeIds(values) {
    if (!Array.isArray(values)) return [];
    return Array.from(new Set(values.map(validId).filter(Boolean))).slice(0, MAX_PINNED);
  }
  function hydrate() {
    var next = settingsKey();
    if (key === next) return;
    key = next; pinned = []; configured = false; choice = null;
    overview = []; details.clear(); pending.clear(); ++sequence; busy = false;
    try {
      var stored = localStorage.getItem(key);
      if (stored !== null) {
        var parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          pinned = normalizeIds(parsed); configured = true;
        }
      }
      if (!configured) {
        var previous = localStorage.getItem('shared_widget_v1:' + userId());
        var id = validId(previous);
        if (id) {
          pinned = [id];
          // Профиль v1 переносится в v2 после проверки доступа через API.
          // При недоступном старом списке можно выбрать первый актуальный.
          configured = false;
        }
      }
    } catch (_) {}
    try { choice = validId(localStorage.getItem(choiceKey())); } catch (_) {}
    if (choice === null && pinned.length) choice = pinned[0];
    render();
  }
  function saveChoice() {
    try { localStorage.setItem(choiceKey(), choice === null ? '' : String(choice)); } catch (_) {}
  }
  function save() {
    configured = true;
    try { localStorage.setItem(key, JSON.stringify(pinned)); } catch (_) {}
  }
  function visible() {
    return typeof currentTab !== 'undefined' && currentTab === 'today' && !document.hidden;
  }
  function setStatus(message) {
    lastStatus = message;
    var node = el('status');
    if (node && node.textContent !== message) node.textContent = message;
  }
  function membersText(data) {
    var names = ((data && data.members) || []).filter(function (member) {
      return !member.me && member.status === 'active';
    }).map(function (member) { return String(member.name || ''); }).filter(Boolean);
    return names.length ? names.join(', ') : 'Только я';
  }
  function listMeta(id) {
    return overview.find(function (entry) { return validId(entry.id) === id; }) || {};
  }
  function listData(id) {
    var info = details.get(id);
    return info || null;
  }
  function listTitle(id) {
    var meta = listMeta(id), entry = listData(id);
    return String(meta.title || (entry && entry.title) || 'Общий список');
  }
  function listItems(id) {
    var data = listData(id);
    if (!data) return '<div class="empty">Загрузка…</div>';
    var items = data.items || [], groups = Object.fromEntries(
      (data.groups || []).map(function (group) { return [group.id, group.title]; })
    );
    var ordered = items.filter(function (item) { return !item.done; })
      .concat(items.filter(function (item) { return item.done; }));
    return ordered.map(function (item) {
      var qty = data.kind === 'shop' &&
        (String(item.quantity || 1) !== '1' || (item.unit || 'шт') !== 'шт') ?
        ' — ' + String(item.quantity || 1).replace('.', ',') + ' ' + (item.unit || 'шт') : '';
      return '<label class="shop-item' + (item.done ? ' done' : '') + '">' +
        '<input type="checkbox" style="width:18px;height:18px;flex-shrink:0;accent-color:var(--btn);"' +
        (item.done ? ' checked' : '') + (pending.has(id) ? ' disabled' : '') +
        ' onchange="shWidgetDone(' + Number(item.id) + ',this.checked,' + id + ')" ' +
        'aria-label="Отметить пункт">' +
        '<span class="shop-text">' + escHtml(String(item.text || '') + qty) +
        (groups[item.group_id] ? '<span class="sh-by">📁 ' +
          escHtml(groups[item.group_id]) + '</span>' : '') + '</span></label>';
    }).join('') || '<div class="empty">Список пуст</div>';
  }
  function countText(id) {
    var data = listData(id);
    if (!data) return 'Ожидание загрузки';
    var items = data.items || [];
    return 'Осталось: ' + items.filter(function (item) { return !item.done; }).length +
      ' из ' + items.length;
  }
  function patchItems(node, html) {
    if (node && node._markup !== html) { node.innerHTML = html; node._markup = html; }
  }
  function pickerRender() {
    var picker = el('select'), add = el('add');
    if (!picker) return;
    if (picker.setAttribute) picker.setAttribute('aria-label',
      'Выбрать общий список для просмотра и добавления');
    var available = overview.filter(function (item) { return validId(item.id); });
    if (available.length && !available.some(function (item) { return validId(item.id) === choice; })) {
      var preferred = pinned.find(function (id) {
        return available.some(function (item) { return validId(item.id) === id; });
      });
      choice = preferred || validId(available[0].id);
      saveChoice();
    }
    var markup = available.map(function (item) {
      return '<option value="' + Number(item.id) + '">' +
        escHtml(String(item.title || 'Общий список') + ' · ' + membersText(item)) +
        '</option>';
    }).join('') || '<option value="">Нет доступных общих списков</option>';
    if (picker._options !== markup) { picker.innerHTML = markup; picker._options = markup; }
    picker.value = available.length && choice !== null ? String(choice) : '';
    picker.disabled = !available.length;
    if (add) add.disabled = !choice || pinned.includes(choice) ||
      pinned.length >= MAX_PINNED;
  }
  function render() {
    pickerRender();
    var primary = choice;
    var preview = !!primary && !pinned.includes(primary);
    var first = el('primary'), title = el('title'), members = el('members');
    var box = el('items'), open = el('open'), remove = el('remove');
    if (first) first.hidden = !primary;
    if (title) title.textContent = primary ? listTitle(primary) : '';
    if (open) open.disabled = !primary;
    if (remove) remove.disabled = !primary || preview;
    if (members) {
      var data = primary && (listData(primary) || listMeta(primary));
      members.textContent = data ? '👥 ' + membersText(data) : '';
      members.hidden = !data;
    }
    patchItems(box, primary ? listItems(primary) : '');

    var other = el('extra');
    if (other) {
      var markup = pinned.filter(function (id) { return id !== primary; }).map(function (id) {
        var data = listData(id) || listMeta(id);
        return '<section class="sh-today-card" data-list-id="' + id + '" style="' +
          'border-top:1px solid var(--border);padding-top:12px;margin-top:12px;">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
          '<strong style="overflow-wrap:anywhere;min-width:0;">' + escHtml(listTitle(id)) + '</strong>' +
          '<div style="display:flex;gap:6px;">' +
          '<button type="button" class="sys-btn" onclick="shWidgetOpen(' + id + ')">Открыть</button>' +
          '<button type="button" class="sys-btn" onclick="shWidgetRemove(' + id +
          ')" aria-label="Убрать список с Сегодня">Убрать</button></div></div>' +
          '<div style="font-size:13px;overflow-wrap:anywhere;color:var(--hint);margin:6px 0;">👥 ' +
          escHtml(membersText(data)) + '</div>' +
          '<div style="max-height:240px;overflow:auto;">' + listItems(id) + '</div>' +
          '<div style="font-size:12px;color:var(--hint);padding-top:5px;">' +
          escHtml(countText(id)) + '</div></section>';
      }).join('');
      patchItems(other, markup);
    }
    if (!primary) {
      setStatus(overview.length ? 'Выбери список для просмотра или добавления' :
        'Создать список или принять приглашение на вкладке «Общие»');
    } else if (!/Нет связи|Не удалось|Обновить вход|недоступен/.test(lastStatus)) {
      setStatus((preview ? 'Предпросмотр · ' : '') + countText(primary) +
        (pinned.length > 1 ? ' · Списков: ' + pinned.length : ''));
    }
  }
  async function get(url) {
    if (window.NPWorkspace?.readJson) return window.NPWorkspace.readJson(url);
    var response = await fetch(url, {cache: 'no-store'});
    var json = await response.json();
    if (!response.ok || !json.ok) {
      var error = new Error(json.error || 'Ошибка загрузки');
      error.status = response.status;
      error.authExpired = !!(response.headers &&
        response.headers.get('X-NPCore-Auth') === 'reopen');
      throw error;
    }
    return json;
  }

  window.loadSharedWidget = async function (force) {
    if (!el('items') || !visible() || (busy && !force)) return;
    hydrate();
    if (!timer) timer = setInterval(function () {
      if (visible()) loadSharedWidget(false);
    }, 15000);
    var token = ++sequence;
    busy = true;
    if (!pinned.some(function (id) { return details.has(id); })) setStatus('Загрузка…');
    try {
      var response = await get('/api/shared');
      if (token !== sequence || key !== settingsKey()) return;
      overview = (response.lists || []).filter(function (item) { return validId(item.id); });
      var accessible = new Set(overview.map(function (item) { return validId(item.id); }));
      var filtered = pinned.filter(function (id) { return accessible.has(id); });
      if (!configured && !filtered.length && overview.length) {
        filtered = [validId(overview[0].id)];
      }
      if (filtered.join(',') !== pinned.join(',') || !configured) {
        pinned = filtered; save();
      }
      if (choice !== null && !accessible.has(choice)) {
        choice = pinned.length ? pinned[0] : null;
        saveChoice();
      }
      if (choice === null && pinned.length) {
        choice = pinned[0];
        saveChoice();
      }
      var displayIds = Array.from(new Set(pinned.concat(choice === null ? [] : [choice])));
      Array.from(details.keys()).forEach(function (id) {
        if (!displayIds.includes(id)) details.delete(id);
      });
      lastStatus = '';
      render();
      // Списки независимы: сбой одного не останавливает обновление остальных.
      await Promise.all(displayIds.map(async function (id) {
        var previous = details.get(id);
        try {
          var url = '/api/shared/' + id +
            (!force && previous && previous.rev !== undefined ? '?rev=' + previous.rev : '');
          var data = await get(url);
          if (token !== sequence || key !== settingsKey() ||
              (!pinned.includes(id) && choice !== id)) return;
          if (!data.unchanged) {
            details.set(id, data);
          } else if (previous) {
            previous.members = listMeta(id).members;
          } else {
            // При отсутствии кэша повторяем запрос без rev.
            details.set(id, await get('/api/shared/' + id));
          }
        } catch (e) {
          if (token !== sequence) return;
          if (e.authExpired) {
            setStatus('Обновить вход: закрыть приложение и открыть его заново из бота');
          } else if (e.status === 403 || e.status === 404) {
            pinned = pinned.filter(function (x) { return x !== id; });
            overview = overview.filter(function (entry) { return validId(entry.id) !== id; });
            if (choice === id) {
              choice = pinned.length ? pinned[0] :
                (overview.length ? validId(overview[0].id) : null);
              saveChoice();
            }
            details.delete(id); save();
            setStatus('Список недоступен. Убран с «Сегодня»');
          } else {
            setStatus('Нет связи — показаны последние данные. Обновить');
          }
        }
      }));
      if (token !== sequence) return;
      // При отзыве доступа сразу открываем другой доступный список.
      if (choice !== null && !details.has(choice)) {
        try {
          var fallback = await get('/api/shared/' + choice);
          if (token !== sequence) return;
          if (!fallback.unchanged) details.set(choice, fallback);
        } catch (e) {
          if (token !== sequence) return;
          if (e.status === 403 || e.status === 404) {
            overview = overview.filter(function (entry) {
              return validId(entry.id) !== choice;
            });
            pinned = pinned.filter(function (entry) { return entry !== choice; });
            choice = null; save(); saveChoice();
          }
        }
      }
      render();
    } catch (e) {
      if (token !== sequence) return;
      if (e.authExpired) {
        setStatus('Обновить вход: закрыть приложение и открыть его заново из бота');
      } else {
        setStatus(details.size ? 'Нет связи — показаны последние данные. Обновить' :
          'Не удалось загрузить. Обновить');
      }
    } finally {
      if (token === sequence) busy = false;
    }
  };
  window.shWidgetSelect = function (value) {
    hydrate();
    var id = validId(value);
    if (id !== null && !overview.some(function (entry) { return validId(entry.id) === id; })) return;
    if (choice === id) return;
    choice = id; saveChoice(); ++sequence; busy = false; lastStatus = '';
    render();
    if (id !== null) loadSharedWidget(true);
  };
  window.shWidgetAdd = function () {
    hydrate();
    var id = choice;
    if (!id || pinned.includes(id) || pinned.length >= MAX_PINNED ||
        !overview.some(function (entry) { return validId(entry.id) === id; })) return;
    pinned.push(id); save(); ++sequence; busy = false;
    lastStatus = ''; render(); loadSharedWidget(true);
  };
  window.shWidgetRemove = function (id) {
    hydrate();
    var target = validId(id) || (pinned.includes(choice) ? choice : pinned[0]);
    if (!target || !pinned.includes(target)) return;
    pinned = pinned.filter(function (entry) { return entry !== target; });
    details.delete(target); pending.delete(target);
    if (choice === target) { choice = pinned.length ? pinned[0] : null; saveChoice(); }
    save(); ++sequence; busy = false; lastStatus = '';
    render();
    if (choice !== null && !details.has(choice)) loadSharedWidget(true);
    // Важно: удаляется только карточка с «Сегодня», не серверный список.
  };
  window.shWidgetOpen = function (id) {
    var target = validId(id) || choice || pinned[0];
    if (!target) { showTab('shared'); return; }
    _shOpen = target; _shRev = -1; _shPicker = false;
    showTab('shared');
  };
  window.shWidgetDone = async function (itemId, done, listId) {
    var id = validId(listId) || choice || pinned[0];
    var detail = details.get(id);
    var item = detail && (detail.items || []).find(function (it) {
      return Number(it.id) === Number(itemId);
    });
    if (!id || !item || pending.has(id) || !!item.done === !!done) return;
    pending.add(id); ++sequence; busy = false; render();
    try {
      var result = await _shPost('/api/shared/items/' + itemId, 'PATCH', {done: !!done});
      if (result && _shOpen === id) _shRev = -1;
      if (result && result.changed && done && typeof _shOfferLinkedReminderCompletion === 'function') {
        await _shOfferLinkedReminderCompletion(item);
      }
    } finally {
      pending.delete(id); lastStatus = ''; render();
      await loadSharedWidget(true);
    }
  };
  document.addEventListener('visibilitychange', function () {
    if (visible()) loadSharedWidget(true);
  });
})();

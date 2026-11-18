/* NPCore: existing data, five optional productivity enhancements on Today. */
(function () {
  'use strict';
  const api = window.NPProductivity = {};
  let active = 'plan', root = null, content = null;
  let requests = 0, mountedOwner = '';
  const $ = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = String(text);
    if (className) node.className = className;
    return node;
  };
  function currentUser() {
    const user = window.Telegram?.WebApp?.initDataUnsafe?.user;
    return user?.id == null ? '' : String(user.id);
  }
  function dayNow() {
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date());
  }
  function input(type, value, placeholder) {
    const el = $('input');
    el.type = type;
    if (value !== undefined) el.value = value;
    if (placeholder) el.placeholder = placeholder;
    return el;
  }
  function button(label, fn, primary) {
    const el = $('button', label, 'np-productivity-button' + (primary ? ' primary' : ''));
    el.type = 'button'; el.addEventListener('click', fn); return el;
  }
  function select(options, selected) {
    const el = $('select');
    for (const [value, title] of options) {
      const option = $('option', title);
      option.value = String(value);
      el.appendChild(option);
    }
    if (selected != null) el.value = String(selected);
    return el;
  }
  function row(...nodes) {
    const el = $('div', null, 'np-productivity-row');
    nodes.forEach(n => el.append(n));
    return el;
  }
  function card(text, subtitle) {
    const el = $('div', null, 'np-productivity-card');
    el.appendChild($('strong', text));
    if (subtitle) el.appendChild($('div', subtitle, 'np-productivity-muted'));
    return el;
  }
  function message(text, failure) {
    if (!root) return;
    const el = root.querySelector('#np-productivity-status');
    if (el) { el.textContent = text; el.dataset.error = String(!!failure); }
  }
  async function call(path, method, body) {
    const init = {method:method || 'GET', credentials:'same-origin', cache:'no-store'};
    if (body !== undefined) {
      init.headers = {'Content-Type':'application/json'};
      init.body = JSON.stringify(body);
    }
    const response = await fetch(path, init);
    const data = await response.json();
    if (!response.ok || !data || data.ok !== true)
      throw Error(data?.error || data?.detail || 'Ошибка запроса');
    return data;
  }
  async function perform(action) {
    try {
      const response = await action();
      message(response && response.note ? response.note : 'Изменения сохранены');
      await render();
    } catch (error) { message(error.message || 'Ошибка сохранения', true); }
  }

  function idempotencyKey() {
    const bytes = new Uint8Array(16);
    if (!window.crypto?.getRandomValues)
      throw Error('Для подтверждения операции нужен защищённый HTTPS');
    window.crypto.getRandomValues(bytes);
    return Array.from(bytes, b => b.toString(16).padStart(2,'0')).join('');
  }

  async function renderPlan(host, identity) {
    const title = $('h4', 'Планирование дня');
    const day = input('date', api.day || dayNow());
    const refresh = button('Подобрать время', () => render());
    host.append(title, row(day, refresh));
    const stamp = day.value;
    api.day = stamp;
    let data;
    try { data = await call('/api/productivity/plan?day=' + encodeURIComponent(stamp)); }
    catch (e) { host.appendChild(card('Не удалось получить план', e.message)); return; }
    if (identity !== requests) return;
    host.appendChild($('p', 'Предложения не меняют календарь до нажатия «Добавить».', 'np-productivity-muted'));
    if (!data.items.length) {
      host.appendChild(card('Нет задач для автоматического планирования'));
      return;
    }
    for (const item of data.items) {
      const el = card(item.text || 'Задача #' + item.todo_id, item.reason);
      const time = input('time', item.time);
      const add = button('Добавить в календарь', () => perform(async () => {
        await call('/api/productivity/plan/book', 'POST', {
          day:stamp, todo_id:item.todo_id, time:time.value
        });
      }), true);
      el.appendChild(row(time, $('span', '30 минут', 'np-productivity-muted'), add));
      host.appendChild(el);
    }
    // Preserve the chosen day for subsequent fetches even if the browser re-renders.
    day.addEventListener('change', () => {
      api.day = day.value;
      render();
    });
  }

  async function renderProjects(host, identity) {
    host.appendChild($('h4', 'Мои проекты'));
    const title = input('text', '', 'Название проекта');
    title.maxLength = 100;
    host.appendChild(row(title, button('Создать проект', () => perform(async () => {
      await call('/api/productivity/projects', 'POST', {title:title.value});
    }), true)));
    const data = await call('/api/productivity/projects');
    if (identity !== requests) return;
    if (!data.items.length) {
      host.appendChild($('p', 'Проектов пока нет', 'np-productivity-muted')); return;
    }
    const choices = data.items.map(x => [x.id, x.title]);
    const project = select(choices);
    const type = select([
      ['todo','Задача'],['note','Заметка'],['reminder','Напоминание']
    ]);
    const rid = input('number', '', 'Номер записи'); rid.min = '1';
    host.appendChild(row(project, type, rid,
      button('Добавить запись', () => perform(async () => {
        await call('/api/productivity/projects/' + project.value + '/links',
          'POST', {type:type.value, id:Number(rid.value)});
      }))));
    data.items.forEach(p => {
      const el = card(p.title, 'Отмечено выполненными: ' + p.completed + ' из ' + p.total + ' связанных записей');
      for (const record of p.records) {
        const target = record.type === 'todo' ? 'todos' :
          record.type === 'note' ? 'notes' : 'reminders';
        const open = button((record.done ? '✓ ' : '') + record.text, () => {
          if (typeof window.showTab === 'function') window.showTab(target, record.id);
        });
        const unlink = button('Убрать связь', () => perform(async () => {
          await call('/api/productivity/projects/'+p.id+'/links/'+
            record.type+'/'+record.id,'DELETE');
        }));
        el.appendChild(row(open, unlink));
      }
      el.appendChild(button('Удалить проект', () => {
        if (!window.confirm('Удалить проект «'+p.title+
            '»? Исходные записи сохранятся.')) return;
        perform(async () => {
          await call('/api/productivity/projects/'+p.id,'DELETE');
        });
      }));
      host.appendChild(el);
    });
  }

  const labels = {
    all:'Все категории', food:'Продукты', cafe:'Кафе',
    transport:'Транспорт', home:'Дом и ЖКХ', connect:'Связь',
    health:'Здоровье', clothes:'Одежда', gifts:'Подарки',
    fun:'Развлечения', other:'Другое'
  };
  async function renderBudgets(host, identity) {
    host.appendChild($('h4', 'Месячные бюджеты'));
    const month = input('month', api.month || dayNow().slice(0,7));
    const categories = select(Object.entries(labels));
    const limit = input('number', '', 'Лимит, ₽');
    limit.min = '0.01'; limit.step = '0.01';
    host.appendChild(row(month, categories, limit,
      button('Установить лимит', () => perform(async () => {
        api.month = month.value;
        await call('/api/productivity/budgets', 'PUT', {
          month:month.value, category:categories.value, limit:limit.value
        });
      }), true)));
    month.addEventListener('change', () => {api.month = month.value; render();});
    const data = await call('/api/productivity/budgets?month=' +
      encodeURIComponent(month.value));
    if (identity !== requests) return;
    if (!data.items.length)
      host.appendChild(card('Лимиты пока не заданы'));
    for (const budget of data.items) {
      const el = card(labels[budget.category] || budget.category,
        budget.spent.toFixed(2) + ' / ' + budget.limit.toFixed(2) + ' ₽');
      const meter = $('progress');
      meter.max = 100; meter.value = Math.max(0, Math.min(100, budget.percent));
      meter.setAttribute('aria-label', 'Использовано ' + budget.percent + '%');
      el.append(meter, $('span', budget.percent + '%', 'np-productivity-muted'));
      host.appendChild(el);
    }
    await renderGoals(host, identity);
  }

  async function renderGoals(host, identity) {
    host.appendChild($('h4','Финансовые цели'));
    host.appendChild($('p',
      'Накопления учитываются вручную. Пополнение здесь не переводит деньги и не создаёт расход.',
      'np-productivity-muted'));
    const title = input('text', '', 'Название цели');
    title.maxLength = 100;
    const amount = input('number', '', 'Сколько накопить, ₽');
    amount.min = '0.01'; amount.step = '0.01';
    host.appendChild(row(title, amount,
      button('Создать цель', () => perform(async () => {
        await call('/api/productivity/goals','POST',
          {title:title.value,target:amount.value});
      }), true)));
    const data = await call('/api/productivity/goals');
    if (identity !== requests) return;
    if (!data.items.length) {
      host.appendChild(card('Финансовых целей пока нет'));
      return;
    }
    for (const goal of data.items) {
      const el = card(goal.title,goal.saved.toFixed(2)+' из '+
                      goal.target.toFixed(2)+' ₽ накоплено');
      const progress = $('progress');
      progress.max = 100; progress.value = Math.min(100,Math.max(0,goal.percent));
      progress.setAttribute('aria-label','Накоплено '+goal.percent+'%');
      const contribution = input('number','','Добавить к накоплениям, ₽');
      contribution.min='0.01'; contribution.step='0.01';
      let requestId = idempotencyKey(), inFlight=false;
      const save = button('Учесть пополнение',async () => {
        if(inFlight) return;
        inFlight=true;save.disabled=true;
        try {
          await perform(async () => {
            await call('/api/productivity/goals/'+goal.id+'/contributions',
              'POST',{amount:contribution.value,request_id:requestId});
          });
        } finally {inFlight=false;save.disabled=false;}
      },true);
      const archive = button('Архивировать', () => {
        if (!window.confirm('Архивировать финансовую цель «'+goal.title+'»?')) return;
        perform(async () => {
          await call('/api/productivity/goals/'+goal.id,'DELETE');
        });
      });
      el.append(progress,row(contribution,save,archive));
      host.appendChild(el);
    }
  }

  const ruleNames = {
    'budget_percent:80':'Достигнуто 80% бюджета',
    'budget_percent:100':'Достигнут лимит бюджета',
    'high_overdue:1':'Просрочена важная задача'
  };
  async function renderRules(host, identity) {
    host.appendChild($('h4', 'Правила и журнал'));
    host.appendChild($('p',
      'Правила проверяются при нажатии «Проверить условия». ' +
      'Они создают уведомление внутри MiniApp, не отправляют сообщения и не изменяют записи.',
      'np-productivity-muted'));
    const selection = select(Object.entries(ruleNames));
    host.appendChild(row(selection,
      button('Добавить правило', () => perform(async () => {
        const [kind, raw] = selection.value.split(':');
        await call('/api/productivity/rules', 'POST',
          {kind:kind, threshold:Number(raw)});
      }), true),
      button('Проверить условия', () => perform(async () => {
        const result = await call('/api/productivity/rules/check','POST');
        return {note:'Новых событий: '+result.new_events};
      }))));
    const data = await call('/api/productivity/rules');
    if (identity !== requests) return;
    for (const rule of data.rules) {
      const el = card(ruleNames[rule.kind+':'+rule.threshold] || rule.kind,
        rule.enabled ? 'Включено' : 'Выключено');
      el.appendChild(button(rule.enabled ? 'Отключить' : 'Включить',
        () => perform(async () => {
          await call('/api/productivity/rules/' + rule.id, 'PATCH',
            {enabled:!rule.enabled});
        })));
      host.appendChild(el);
    }
    if (data.events.length) host.appendChild($('strong', 'Последние события правил'));
    for (const event of data.events) {
      host.appendChild(card(event.message, new Date(
        event.created_ts * 1000).toLocaleString('ru-RU')));
    }
  }

  async function renderAssignments(host, identity) {
    host.appendChild($('h4', 'Ответственные в общих списках'));
    const shared = await call('/api/shared');
    if (identity !== requests) return;
    const lists = (shared.lists || []).filter(l => l.id != null);
    if (!lists.length) {
      host.appendChild(card('Нет доступных общих списков')); return;
    }
    const list = select(lists.map(l => [l.id,l.title || l.name]));
    if (!lists.some(l => String(l.id) === String(api.listId)))
      api.listId = Number(lists[0].id);
    list.value = String(api.listId);
    list.addEventListener('change', () => {api.listId=Number(list.value);render();});
    host.appendChild(row(list));
    const data = await call('/api/productivity/assignments?list_id=' + api.listId);
    if (identity !== requests) return;
    const participants = [['','Без ответственного'], ...data.members.map(
      m => [m.uid, m.name + (m.me ? ' (я)' : '')])];
    const mine = String((data.members.find(m => m.me) || {}).uid || '');
    const onlyMine = input('checkbox');
    onlyMine.id = 'np-assign-mine'; onlyMine.checked = !!api.mine;
    onlyMine.addEventListener('change', () => {api.mine=onlyMine.checked;render();});
    const label = $('label', ' Только мои пункты');
    label.prepend(onlyMine); host.appendChild(label);
    for (const item of data.items) {
      if (api.mine && String(item.assigned_uid || '') !== mine) continue;
      const el = card(item.text, item.done ? 'Выполнено' : 'Не выполнено');
      const assignee = select(participants, item.assigned_uid || '');
      const date = input('date', item.due_on || '');
      const save = button('Сохранить назначение', () => perform(async () => {
        await call('/api/productivity/assignments', 'PUT', {
          list_id:data.id, item_id:item.id,
          assigned_uid:assignee.value ? Number(assignee.value) : null,
          due_on:date.value || null
        });
      }), true);
      el.appendChild(row(assignee, date, save));
      host.appendChild(el);
    }
  }

  const pages = {
    plan:['План дня',renderPlan], projects:['Проекты',renderProjects],
    budgets:['Бюджеты',renderBudgets], rules:['Правила',renderRules],
    assignments:['Ответственные',renderAssignments]
  };
  async function render() {
    if (!content) return;
    const identity = ++requests, owner = currentUser();
    content.replaceChildren($('div','Загрузка…','np-productivity-muted'));
    const host = $('div',null,'np-productivity-body');
    try {
      await pages[active][1](host,identity);
      if (identity !== requests || owner !== currentUser()) return;
      content.replaceChildren(host);
    } catch (e) {
      if (identity !== requests) return;
      content.replaceChildren(card('Не удалось загрузить', e.message || 'Ошибка'));
    }
  }
  function activate(name) {
    if (!pages[name]) return;
    active = name;
    root.querySelectorAll('[data-productivity-page]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.productivityPage === name));
    });
    render();
  }
  api.onTab = function (tab) {
    if (!root) return;
    root.style.display = tab === 'today' ? '' : 'none';
    if (mountedOwner !== currentUser()) {
      mountedOwner = currentUser();
      requests++;
      content.replaceChildren();
      if (root.open) render();
    }
  };
  function init() {
    const anchor = document.getElementById('today-quick-entry');
    if (!anchor || document.getElementById('np-productivity')) return;
    root = $('details',null,'np-productivity');
    root.id='np-productivity';
    root.appendChild($('summary','🗓 Планирование и цели'));
    root.appendChild($('p','План дня, проекты, бюджеты, правила и ответственные — без новых вкладок.',
      'np-productivity-muted'));
    const nav = $('nav',null,'np-productivity-nav');
    for (const [id, values] of Object.entries(pages)) {
      const btn = button(values[0],() => activate(id));
      btn.dataset.productivityPage=id;
      btn.setAttribute('aria-pressed',String(active===id));
      nav.appendChild(btn);
    }
    root.appendChild(nav);
    const status = $('div','', 'np-productivity-muted');
    status.id = 'np-productivity-status';
    status.setAttribute('role','status');
    root.appendChild(status);
    content=$('section');
    root.appendChild(content);
    anchor.parentNode.insertBefore(root,anchor);
    mountedOwner=currentUser();
    root.addEventListener('toggle',()=>{if(root.open)render();});
    api.onTab(document.body.dataset.npView || 'today');
  }
  const css = $('style');
  css.textContent = '.np-productivity{margin:8px 0 12px;padding:12px;'+
    'border:1px solid var(--border);border-radius:12px;background:var(--secondary)}'+
    '.np-productivity summary{cursor:pointer;font-size:15px;font-weight:700}'+
    '.np-productivity h4{font-size:14px;margin:10px 0}'+
    '.np-productivity-nav{display:flex;gap:6px;overflow-x:auto;padding:8px 0;flex-wrap:nowrap!important}'+
    '.np-productivity-nav button{white-space:nowrap;flex-shrink:0!important}'+
    '.np-productivity-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0}'+
    '.np-productivity input,.np-productivity select{min-width:0;max-width:100%;'+
    'padding:8px;flex:1 1 120px;background:var(--bg);color:var(--text);'+
    'border:1px solid var(--border);border-radius:8px}'+
    '.np-productivity input[type=checkbox]{flex:none;width:17px;height:17px}'+
    '.np-productivity-button{min-height:40px;padding:8px 10px;border-radius:8px;'+
    'background:var(--bg);color:var(--text);border:1px solid var(--border);'+
    'cursor:pointer;font:inherit;font-size:13px}'+
    '.np-productivity-button.primary,.np-productivity-button[aria-pressed=true]{'+
    'background:var(--btn);color:var(--btn-text)}'+
    '.np-productivity-card{padding:10px;margin:8px 0;display:grid;gap:6px;'+
    'background:var(--bg);border:1px solid var(--border);border-radius:10px;overflow-wrap:anywhere}'+
    '.np-productivity-muted{font-size:12px;opacity:.8;overflow-wrap:anywhere}'+
    '.np-productivity-card progress{width:100%;height:12px}'+
    '#np-productivity-status[data-error=true]{color:var(--danger,#f66)}';
  document.head.appendChild(css);
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded',init,{once:true});
  else init();
})();

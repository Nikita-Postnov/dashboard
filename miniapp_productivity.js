/* NPCore: planning, projects, budgets, financial goals, rules and assignments. */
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
  function field(name, control, example) {
    const box = $('label', null, 'np-productivity-field');
    box.appendChild($('span', name, 'np-productivity-label'));
    box.appendChild(control);
    if (example) box.appendChild($('small', example, 'np-productivity-hint'));
    return box;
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
    host.appendChild($('h4','Планирование дня'));
    const day=input('date',api.day||dayNow());
    day.addEventListener('change',()=>{api.day=day.value;render();});
    host.appendChild(row(
      field('На какой день составить план',day,
        'Например, на завтра: выбери дату в календаре.'),
      button('Подобрать время',()=>{api.day=day.value;api.planRequestedDay=day.value;render();})
    ));
    const stamp=day.value;
    api.day=stamp;
    let data;
    try{data=await call('/api/productivity/plan?day='+encodeURIComponent(stamp));}
    catch(e){host.appendChild(card('Не удалось получить план',e.message));return;}
    if(identity!==requests)return;
    host.appendChild($('p',
      'NPCore предлагает 30-минутные интервалы для просроченных, срочных и важных задач '+
      'с учетом занятых часов. Календарь меняется только после нажатия «Добавить в календарь».',
      'np-productivity-muted'));
    if(!data.items.length){
      host.appendChild(card(api.planRequestedDay===stamp ? 'Подбор выполнен: предложений нет' : 'Нет предложений для планирования',
        'Подходящих незавершенных задач нет либо свободные интервалы заняты. Подбор учитывает просроченные задачи, задачи со сроком на выбранный день и задачи с высоким приоритетом. Проверь срок и важность задач или выбери другой день.'));
      return;
    }
    if(api.planRequestedDay===stamp){
      host.appendChild($('p','Подбор выполнен: предложено интервалов — '+data.items.length+'.', 'np-productivity-muted'));
    }
    for(const item of data.items){
      const el=card(item.text||'Задача #'+item.todo_id,item.reason);
      const time=input('time',item.time);
      const add=button('Добавить в календарь',()=>perform(async()=>{
        await call('/api/productivity/plan/book','POST',{
          day:stamp,todo_id:item.todo_id,time:time.value
        });
      }),true);
      el.appendChild(row(
        field('Время начала',time,'Продолжительность — 30 минут. Пример: 14:30.'),
        add
      ));
      host.appendChild(el);
    }
  }

  async function renderProjects(host, identity) {
    host.appendChild($('h4', 'Мои проекты'));
    const title = input('text', '', 'Например, Разработка NPCore');
    title.maxLength = 100;
    host.appendChild(row(
      field('Название проекта',title,'Пример: «Ремонт квартиры». Записи останутся в исходных разделах.'),
      button('Создать проект', () => perform(async () => {
        await call('/api/productivity/projects', 'POST', {title:title.value});
      }), true)
    ));
    const data = await call('/api/productivity/projects');
    if(identity !== requests)return;
    if(!data.items.length){
      host.appendChild(card('Проектов пока нет',
        'Создай первый проект — тогда можно будет выбирать связанные записи.'));
      return;
    }

    host.appendChild($('h4','Добавить запись в проект'));
    const project = select(data.items.map(p=>[p.id,p.title]));
    const type = select([['todo','Задачи'],['note','Заметки'],['reminder','Напоминания']]);
    const search = input('search','','Поиск по названию');
    search.maxLength = 100;
    const record = select([['','Выбери запись']]);
    record.setAttribute('aria-label','Выбери существующую запись');
    const status = $('small','','np-productivity-hint');
    host.appendChild(row(
      field('Выбери проект',project,'В этот проект будет добавлена ссылка на запись.'),
      field('Тип записи',type,'Задача, заметка или напоминание.')
    ));
    host.appendChild(row(
      field('Найти по названию',search,'Например, «Подготовить отчет».'),
      field('Выбери запись',record,'Выбери подходящую запись по названию.')
    ));
    host.appendChild(status);

    let candidates = [], loadError='';
    try{
      const response = await call('/api/records/candidates');
      if(identity!==requests)return;
      candidates = (Array.isArray(response.items)?response.items:[]).filter(x=>
        ['todo','note','reminder'].includes(x.type) &&
        Number.isSafeInteger(Number(x.id)) && Number(x.id)>0);
    }catch(e){loadError=e.message||'Не удалось загрузить список записей';}
    if(identity!==requests)return;

    const updateChoices=()=>{
      const old=record.value;
      const needle=search.value.trim().toLocaleLowerCase('ru').replace(/ё/g,'е');
      const matches=candidates.filter(x=>x.type===type.value &&
        String(x.text||'').toLocaleLowerCase('ru').replace(/ё/g,'е').includes(needle));
      const options=[['',matches.length?'Выбери запись из списка':'Записей не найдено']];
      for(const item of matches.slice(0,80)){
        const text=String(item.text||'Без названия').replace(/\s+/g,' ').slice(0,90);
        options.push([item.id,(item.done?'✓ ':'')+text+' · №'+item.id]);
      }
      const next=select(options);
      record.replaceChildren(...Array.from(next.options));
      record.value=options.some(([value])=>value!==''&&String(value)===old)?old:'';
      record.disabled=!matches.length||!!loadError;
      status.textContent=loadError
        ? 'Не удалось загрузить записи: '+loadError
        : matches.length>80
          ? 'Найдено '+matches.length+'. Показаны первые 80 — уточни поиск.'
          : 'Найдено записей: '+matches.length+'. Выбери запись из списка.';
    };
    type.addEventListener('change',()=>{record.value='';updateChoices();});
    search.addEventListener('input',updateChoices);
    updateChoices();
    host.appendChild(button('Добавить выбранную запись',()=>{
      const id=Number(record.value);
      if(!id||!candidates.some(x=>x.type===type.value&&Number(x.id)===id)){
        message('Сначала выбери запись из списка.',true);
        return;
      }
      perform(async()=>{
        await call('/api/productivity/projects/'+project.value+'/links',
          'POST',{type:type.value,id});
      });
    },true));
    host.appendChild($('p',
      'При удалении проекта или связи исходные задачи, заметки и напоминания сохраняются.',
      'np-productivity-muted'));

    data.items.forEach(p=>{
      const el=card(p.title,'Выполнено: '+p.completed+' из '+p.total+' связанных записей');
      for(const entry of p.records){
        const target=entry.type==='todo'?'todos':entry.type==='note'?'notes':'reminders';
        const open=button((entry.done?'✓ ':'')+entry.text,()=>{
          if(typeof window.showTab==='function')window.showTab(target,entry.id);
        });
        const unlink=button('Убрать связь',()=>perform(async()=>{
          await call('/api/productivity/projects/'+p.id+'/links/'+
            entry.type+'/'+entry.id,'DELETE');
        }));
        el.appendChild(row(open,unlink));
      }
      el.appendChild(button('Удалить проект',()=>{
        if(!window.confirm('Удалить проект «'+p.title+
            '»? Исходные записи сохранятся.'))return;
        perform(async()=>{await call('/api/productivity/projects/'+p.id,'DELETE');});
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
    host.appendChild($('h4','Месячные бюджеты'));
    const month=input('month',api.month||dayNow().slice(0,7));
    const categories=select(Object.entries(labels));
    const limit=input('number','','Например, 15000');
    limit.min='0.01';limit.step='0.01';
    host.appendChild(row(
      field('Месяц',month,'Например, ноябрь 2026.'),
      field('Категория расходов',categories,'Например, «Продукты» или «Все категории».'),
      field('Лимит, ₽',limit,'Например, 15 000 ₽ на продукты.'),
      button('Установить лимит',()=>perform(async()=>{
        api.month=month.value;
        await call('/api/productivity/budgets','PUT',{
          month:month.value,category:categories.value,limit:limit.value
        });
      }),true)
    ));
    month.addEventListener('change',()=>{api.month=month.value;render();});
    const data=await call('/api/productivity/budgets?month='+encodeURIComponent(month.value));
    if(identity!==requests)return;
    if(!data.items.length)host.appendChild(card('Лимиты пока не заданы',
      'Укажи месяц, категорию и максимальную сумму расходов.'));
    for(const budget of data.items){
      const el=card(labels[budget.category]||budget.category,
        budget.spent.toFixed(2)+' / '+budget.limit.toFixed(2)+' ₽');
      const meter=$('progress');
      meter.max=100;meter.value=Math.max(0,Math.min(100,budget.percent));
      meter.setAttribute('aria-label','Использовано '+budget.percent+'%');
      el.append(meter,$('span',budget.percent+'%','np-productivity-muted'));
      host.appendChild(el);
    }
  }

  async function renderGoals(host, identity) {
    host.appendChild($('h4','Финансовые цели'));
    host.appendChild($('p',
      'Здесь ты вручную учитываешь накопления. «Учесть пополнение» не переводит деньги '+
      'и не создает расход в NPCore.','np-productivity-muted'));
    const title=input('text','','Например, Новый ноутбук');
    title.maxLength=100;
    const amount=input('number','','Например, 100000');
    amount.min='0.01';amount.step='0.01';
    host.appendChild(row(
      field('На что копишь',title,'Например, «Отпуск» или «Новый ноутбук».'),
      field('Целевая сумма, ₽',amount,'Например, 100 000 ₽.'),
      button('Создать цель',()=>perform(async()=>{
        await call('/api/productivity/goals','POST',{
          title:title.value,target:amount.value
        });
      }),true)
    ));
    const data=await call('/api/productivity/goals');
    if(identity!==requests)return;
    if(!data.items.length){
      host.appendChild(card('Финансовых целей пока нет',
        'Укажи название и сумму, чтобы начать отслеживать накопления.'));
      return;
    }
    for(const goal of data.items){
      const el=card(goal.title,goal.saved.toFixed(2)+' из '+
        goal.target.toFixed(2)+' ₽ накоплено');
      const progress=$('progress');
      progress.max=100;progress.value=Math.min(100,Math.max(0,goal.percent));
      progress.setAttribute('aria-label','Накоплено '+goal.percent+'%');
      const contribution=input('number','','Например, 500');
      contribution.min='0.01';contribution.step='0.01';
      let requestId=idempotencyKey(),inFlight=false;
      const save=button('Учесть пополнение',async()=>{
        if(inFlight)return;
        inFlight=true;save.disabled=true;
        try{
          await perform(async()=>{
            await call('/api/productivity/goals/'+goal.id+'/contributions',
              'POST',{amount:contribution.value,request_id:requestId});
          });
        }finally{inFlight=false;save.disabled=false;}
      },true);
      const archive=button('Архивировать',()=>{
        if(!window.confirm('Архивировать финансовую цель «'+goal.title+'»?'))return;
        perform(async()=>{await call('/api/productivity/goals/'+goal.id,'DELETE');});
      });
      el.append(progress,row(
        field('Сколько отложено сейчас, ₽',contribution,
          'Например, 500 ₽. Это только учет, без движения денег.'),
        save,archive
      ));
      host.appendChild(el);
    }
  }

  const ruleNames = {
    'budget_percent:80':'Достигнуто 80% бюджета',
    'budget_percent:100':'Достигнут лимит бюджета',
    'high_overdue:1':'Просрочена важная задача'
  };
  async function renderRules(host, identity) {
    host.appendChild($('h4','Контроль и уведомления'));
    host.appendChild($('p',
      'Проверка запускается только после нажатия «Проверить условия». '+
      'События появляются в журнале MiniApp; сообщения в Telegram и push-уведомления не отправляются.',
      'np-productivity-muted'));
    const selection=select(Object.entries(ruleNames));
    host.appendChild(row(
      field('Какое условие отслеживать',selection,
        'Например, потрачено 80% бюджета или просрочена важная задача.'),
      button('Добавить правило',()=>perform(async()=>{
        const [kind,raw]=selection.value.split(':');
        await call('/api/productivity/rules','POST',{
          kind,threshold:Number(raw)
        });
      }),true),
      button('Проверить условия',()=>perform(async()=>{
        const result=await call('/api/productivity/rules/check','POST');
        return {note:'Новых событий: '+result.new_events};
      }))
    ));
    host.appendChild($('p',
      'Правило можно включить или отключить. Открытие этой вкладки само по себе проверку не запускает.',
      'np-productivity-muted'));
    const data=await call('/api/productivity/rules');
    if(identity!==requests)return;
    if(!data.rules.length)host.appendChild(card('Правил пока нет',
      'Выбери условие выше и нажми «Добавить правило».'));
    for(const rule of data.rules){
      const el=card(ruleNames[rule.kind+':'+rule.threshold]||rule.kind,
        rule.enabled?'Включено':'Выключено');
      el.appendChild(button(rule.enabled?'Отключить':'Включить',
        ()=>perform(async()=>{
          await call('/api/productivity/rules/'+rule.id,'PATCH',{enabled:!rule.enabled});
        })));
      host.appendChild(el);
    }
    if(data.events.length)host.appendChild($('strong','Последние события правил'));
    for(const event of data.events){
      host.appendChild(card(event.message,
        new Date(event.created_ts*1000).toLocaleString('ru-RU')));
    }
  }

  async function renderAssignments(host, identity) {
    host.appendChild($('h4','Ответственные в общих списках'));
    const shared=await call('/api/shared');
    if(identity!==requests)return;
    const lists=(shared.lists||[]).filter(l=>l.id!=null);
    if(!lists.length){
      host.appendChild(card('Нет доступных общих списков',
        'Создай общий список и добавь участников, чтобы распределять дела.'));return;
    }
    const list=select(lists.map(l=>[l.id,l.title||l.name]));
    if(!lists.some(l=>String(l.id)===String(api.listId)))
      api.listId=Number(lists[0].id);
    list.value=String(api.listId);
    list.addEventListener('change',()=>{api.listId=Number(list.value);render();});
    host.appendChild(row(field('Общий список',list,
      'Например, совместные покупки или семейные дела.')));
    const data=await call('/api/productivity/assignments?list_id='+api.listId);
    if(identity!==requests)return;
    const participants=[['','Без ответственного'],...data.members.map(
      m=>[m.uid,m.name+(m.me?' (я)':'')])];
    const mine=String((data.members.find(m=>m.me)||{}).uid||'');
    const onlyMine=input('checkbox');
    onlyMine.id='np-assign-mine';onlyMine.checked=!!api.mine;
    onlyMine.addEventListener('change',()=>{api.mine=onlyMine.checked;render();});
    const label=$('label',' Только мои пункты');
    label.prepend(onlyMine);host.appendChild(label);
    host.appendChild($('p',
      'Для каждого пункта выбери исполнителя и при необходимости срок. '+
      'Например, поручить покупку продуктов на завтра.','np-productivity-muted'));
    if(!data.items.length)host.appendChild(card('Пунктов пока нет',
      'Добавь пункты в общий список, затем назначь ответственных.'));
    for(const item of data.items){
      if(api.mine&&String(item.assigned_uid||'')!==mine)continue;
      const el=card(item.text,item.done?'Выполнено':'Не выполнено');
      const assignee=select(participants,item.assigned_uid||'');
      const date=input('date',item.due_on||'');
      const save=button('Сохранить назначение',()=>perform(async()=>{
        await call('/api/productivity/assignments','PUT',{
          list_id:data.id,item_id:item.id,
          assigned_uid:assignee.value?Number(assignee.value):null,
          due_on:date.value||null
        });
      }),true);
      el.appendChild(row(
        field('Кто отвечает',assignee,'Можно выбрать «Без ответственного».'),
        field('Срок выполнения',date,'При необходимости выбери дату.'),
        save
      ));
      host.appendChild(el);
    }
  }

  const pages = {
    plan:['План дня',renderPlan,
      'Для чего нужен: подобрать свободное время для важных и срочных задач и записать их в календарь.'],
    projects:['Проекты',renderProjects,
      'Для чего нужен: сгруппировать существующие задачи, заметки и напоминания без создания копий.'],
    budgets:['Бюджеты',renderBudgets,
      'Для чего нужен: контролировать месячные расходы по выбранной категории.'],
    goals:['Финансовые цели',renderGoals,
      'Для чего нужен: вручную отслеживать, сколько накоплено на покупку или событие.'],
    rules:['Контроль и уведомления',renderRules,
      'Для чего нужен: вручную проверять бюджетные лимиты и просроченные важные задачи; результаты попадают в журнал.'],
    assignments:['Ответственные',renderAssignments,
      'Для чего нужен: назначать участников и сроки пунктам общих списков.']
  };
  async function render() {
    if (!content) return;
    const identity = ++requests, owner = currentUser();
    content.replaceChildren($('div','Загрузка…','np-productivity-muted'));
    const host = $('div',null,'np-productivity-body');
    try {
      host.appendChild($('p', pages[active][2], 'np-productivity-guide'));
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
    const nav = $('nav',null,'np-productivity-nav');
    nav.setAttribute('aria-label','Инструменты планирования и целей');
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
    '.np-productivity-nav{display:flex;gap:6px;padding:8px 0;flex-wrap:wrap!important}'+
    '.np-productivity-nav button{white-space:normal;flex:1 1 calc(50% - 6px);'+
    'min-width:0;min-height:44px;overflow-wrap:anywhere}'+
    '.np-productivity-guide{margin:10px 0;padding:10px 12px;border-left:3px solid var(--link);'+
    'border-radius:7px;background:var(--bg);font-size:13px;line-height:1.45}'+
    '.np-productivity-field{display:flex;flex:1 1 155px;flex-direction:column;gap:4px;min-width:0}'+
    '.np-productivity-label{font-size:13px;font-weight:650}'+
    '.np-productivity-hint{font-size:11px;line-height:1.35;color:var(--hint);overflow-wrap:anywhere}'+
    '.np-productivity-field input:not([type=checkbox]),.np-productivity-field select{'+
    'width:100%;box-sizing:border-box;flex:none;max-width:100%;'+
    'height:36px!important;min-height:36px!important;max-height:36px!important;'+
    'padding:2px 8px!important;line-height:normal!important;font-size:14px}'+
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

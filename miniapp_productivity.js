/* NPCore: planning, projects, budgets, financial goals, rules and assignments. */
(function () {
  'use strict';
  const api = window.NPProductivity = {};
  let active = null, root = null, content = null, navigation = null, backButton = null, titleNode = null;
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
    const day=input('date',api.day||dayNow());
    day.addEventListener('change',()=>{api.day=day.value;render();});
    host.appendChild(row(
      field('На какой день составить план',day,
        'Выбери сегодня или другую дату.'),
      button('Предложить расписание',()=>{api.day=day.value;api.planRequestedDay=day.value;render();})
    ));
    const stamp=day.value;
    api.day=stamp;
    let data;
    try{data=await call('/api/productivity/plan?day='+encodeURIComponent(stamp));}
    catch(e){host.appendChild(card('Не удалось получить план',e.message));return;}
    if(identity!==requests)return;

    // Existing commitments are not new tasks and must never be booked twice.
    const scheduled=Array.isArray(data.scheduled)?data.scheduled:[];
    const reminders=scheduled.filter(item=>item.kind==='reminder').length;
    const calendar=scheduled.filter(item=>item.kind==='calendar').length;
    host.appendChild($('h4','Уже запланировано'));
    const noun=(count,one,few,many)=>{
      const n=count%100,k=count%10;
      return count+' '+(n>=11&&n<=14?many:k===1?one:k>=2&&k<=4?few:many);
    };
    host.appendChild($('p',
      noun(reminders,'напоминание','напоминания','напоминаний')+' · '+
      noun(calendar,'событие календаря','события календаря','событий календаря'),
      'np-productivity-muted'));
    if(scheduled.length){
      const timeline=$('div',null,'np-productivity-schedule');
      for(const item of scheduled){
        if(!['reminder','calendar'].includes(item.kind))continue;
        const entry=$('div',null,'np-productivity-scheduled');
        entry.append($('strong',String(item.time||'')+' · '+
          (item.kind==='reminder'?'Напоминание':'Календарь')),
          $('span',String(item.text||'')));
        timeline.appendChild(entry);
      }
      host.appendChild(timeline);
    }else{
      host.appendChild($('p','На выбранный день пока нет запланированных напоминаний или событий.',
        'np-productivity-muted'));
    }
    host.appendChild($('p',
      'Напоминания и события выше уже есть в расписании. Новые записи для них не создаются.',
      'np-productivity-muted'));

    host.appendChild($('h4','Новые задачи для распределения'));
    host.appendChild($('p',
      'NPCore предлагает свободные 30-минутные интервалы для просроченных, '+
      'срочных и важных незавершённых задач. Добавление в календарь — только по твоему нажатию.',
      'np-productivity-muted'));
    const suggestions=Array.isArray(data.items)?data.items:[];
    if(!suggestions.length){
      host.appendChild(card(
        api.planRequestedDay===stamp?'Подбор выполнен: новых задач нет':'Новых задач для расписания нет',
        'Напоминания уже показаны выше. Новых предложений нет: подходящих незавершённых задач нет '+
        'либо свободные интервалы заняты. Подбор учитывает просроченные задачи, задачи со сроком на выбранный день '+
        'и задачи с высоким приоритетом. Проверь сроки и важность задач или выбери другой день.'));
      return;
    }
    if(api.planRequestedDay===stamp){
      host.appendChild($('p','Подбор выполнен: предложено интервалов — '+suggestions.length+'.', 'np-productivity-muted'));
    }
    for(const item of suggestions){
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
    'high_overdue:1':'Просрочена важная задача',
    'all_overdue:1':'Просрочена любая задача',
    'daily_summary:480':'Ежедневная сводка задач'
  };
  function ruleTime(value) {
    return String(Math.floor(value/60)).padStart(2,'0')+':'+String(value%60).padStart(2,'0');
  }
  async function renderRules(host, identity) {
    host.appendChild($('h4','Автоматизации'));
    host.appendChild($('p','Включённые правила проверяются автоматически каждую минуту. Результаты сохраняются в журнале. Личное напоминание создаётся только по твоему выбору; для действия «Только журнал» push-уведомления не отправляются.','np-productivity-muted'));
    const summary=$('div',null,'np-productivity-muted');
    const selection=select([...Object.entries(ruleNames),['budget_percent:custom','Свой порог бюджета']]);
    const time=input('time','08:00');
    const timeField=field('Время сводки (Москва)',time);
    const percent=input('number','80');
    percent.min='1';percent.max='200';percent.step='1';
    const percentField=field('Процент месячного лимита',percent);
    const action=select([['journal','Только журнал'],['private_reminder','Журнал и личное напоминание']]);
    action.setAttribute('aria-label','Действие автоматизации');
    const enabled=input('checkbox');
    const enabledLabel=$('label',' Включить сразу');
    enabledLabel.prepend(enabled);
    const preview=$('p','','np-productivity-muted');
    preview.setAttribute('aria-live','polite');
    const status=$('p','','np-productivity-muted');
    status.setAttribute('role','status');
    const list=$('div');
    let busy=false,editing=null;
    const owner=currentUser();
    const valid=()=>identity===requests&&owner===currentUser()&&root?.open;
    function describe(){
      timeField.hidden=!selection.value.startsWith('daily_summary:');
      percentField.hidden=selection.value!=='budget_percent:custom';
      preview.textContent='Когда: '+(ruleNames[selection.value]||'Достигнуто '+percent.value+'% бюджета')+
        (timeField.hidden?'':' в '+time.value)+'. Действие: '+(action.value==='private_reminder'?'записать событие и создать личное напоминание (не чаще раза в день на правило).':'записать событие в журнал.');
    }
    selection.addEventListener('change',describe);
    time.addEventListener('input',describe);
    percent.addEventListener('input',describe);
    action.addEventListener('change',describe);
    function payload(){
      const [kind,raw]=selection.value.split(':');
      let threshold=Number(raw);
      if(kind==='daily_summary'){
        if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time.value))throw Error('Укажи время в формате ЧЧ:ММ.');
        const [h,m]=time.value.split(':').map(Number);
        threshold=h*60+m;
      }else if(raw==='custom'){
        threshold=Number(percent.value);
        if(!Number.isInteger(threshold)||threshold<1||threshold>200)throw Error('Укажи целый процент от 1 до 200.');
      }
      return {kind,threshold,action:action.value};
    }
    function ruleName(rule){
      return rule.kind==='daily_summary'?'Ежедневная сводка в '+ruleTime(rule.threshold):
        ruleNames[rule.kind+':'+rule.threshold]||(rule.kind==='budget_percent'?'Достигнуто '+rule.threshold+'% бюджета':rule.kind);
    }
    function stopEdit(){
      editing=null;add.textContent='Добавить правило';cancel.hidden=true;enabledLabel.hidden=false;
    }
    function startEdit(rule){
      if(busy||!valid())return;
      editing=rule.id;
      const key=rule.kind+':'+rule.threshold;
      selection.value=rule.kind==='daily_summary'?'daily_summary:480':ruleNames[key]?key:'budget_percent:custom';
      if(rule.kind==='daily_summary')time.value=ruleTime(rule.threshold);
      if(rule.kind==='budget_percent')percent.value=String(rule.threshold);
      action.value=rule.action||'journal';
      add.textContent='Сохранить правило';cancel.hidden=false;enabledLabel.hidden=true;
      describe();selection.focus();status.textContent='Редактирование: '+ruleName(rule)+'. История сохраняется.';
    }
    async function refresh(){
      const data=await call('/api/productivity/rules');
      if(!valid())return;
      summary.textContent='Активных правил: '+data.rules.filter(r=>r.enabled).length+' из '+data.rules.length;
      const nodes=[];
      if(!data.rules.length)nodes.push(card('Правил пока нет','Выбери готовый сценарий выше.'));
      for(const rule of data.rules){
        const el=card(ruleName(rule),(rule.enabled?'Включено':'Выключено')+' · '+(rule.action==='private_reminder'?'Личное напоминание и журнал':'Только журнал'));
        el.appendChild(row(
          button(rule.enabled?'Отключить':'Включить',()=>change(()=>call('/api/productivity/rules/'+rule.id,'PATCH',{enabled:!rule.enabled}))),
          button('Изменить',()=>startEdit(rule)),
          button('Удалить правило',()=>{
            if(busy||!valid()||!window.confirm('Удалить правило и его историю?'))return;
            change(async()=>{const result=await call('/api/productivity/rules/'+rule.id,'DELETE');if(valid()&&editing===rule.id)stopEdit();return result;});
          })
        ));
        nodes.push(el);
      }
      if(data.events.length)nodes.push($('h4','Последние события правил'));
      else nodes.push($('p','Журнал пока пуст.','np-productivity-muted'));
      for(const event of data.events)nodes.push(card(event.message,new Date(event.created_ts*1000).toLocaleString('ru-RU')));
      list.replaceChildren(...nodes);
    }
    async function change(action,reload=true){
      if(busy||!valid())return;
      busy=true;status.textContent=reload?'Сохранение…':'Проверяем условия…';
      try{
        const result=await action();
        if(!valid())return;
        if(!reload)status.textContent=result.matched?'Условие выполнено: '+result.matched+'. '+(result.examples||[]).join(' · ')+' События не записаны.':'Сейчас условие не выполнено. События не записаны.';
        else{
          await refresh();
          if(valid())status.textContent=result.new_events==null?'Изменения сохранены':'Новых событий: '+result.new_events;
        }
      }catch(e){if(valid())status.textContent=e.message||'Не удалось выполнить действие. Повтори попытку.';}
      finally{busy=false;}
    }
    const add=button('Добавить правило',()=>{
      if(busy||!valid())return;
      let body;try{body=payload();}catch(e){status.textContent=e.message;return;}
      const id=editing;
      change(async()=>{
        const result=id===null?await call('/api/productivity/rules','POST',{...body,enabled:enabled.checked}):
          await call('/api/productivity/rules/'+id,'PUT',body);
        if(valid()&&id!==null)stopEdit();
        return result;
      });
    },true);
    const cancel=button('Отменить редактирование',()=>{if(!busy){stopEdit();status.textContent='Редактирование отменено.';}});
    cancel.hidden=true;
    const test=button('Тест без запуска',()=>{
      if(busy||!valid())return;
      let body;try{body=payload();}catch(e){status.textContent=e.message;return;}
      change(()=>call('/api/productivity/rules/preview','POST',body),false);
    });
    describe();
    host.append(summary,field('Готовый сценарий',selection),timeField,percentField,field('Действие',action,'Напоминание направляется только в личный чат своего аккаунта. Для доставки необходимо ранее запустить бота.'),enabledLabel,preview,
      row(add,cancel,test,button('Проверить условия',()=>change(()=>call('/api/productivity/rules/check','POST')))),status,list);
    await refresh();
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
      'Для чего нужен: автоматически проверять бюджетные лимиты, сроки задач и формировать ежедневные сводки; результаты попадают в журнал.'],
    assignments:['Ответственные',renderAssignments,
      'Для чего нужен: назначать участников и сроки пунктам общих списков.']
  };
  async function render() {
    if (!content || !active || !root?.open) return;
    const name = active, identity = ++requests, owner = currentUser();
    content.replaceChildren($('div','Загрузка…','np-productivity-muted'));
    const host = $('div',null,'np-productivity-body');
    try {
      host.appendChild($('p', pages[name][2].replace(/^Для чего нужен:\s*/, ''), 'np-productivity-guide'));
      const instructions = {
        plan:['Выбери день','Посмотри напоминания и задачи','Добавь нужные задачи в календарь'],
        projects:['Создай проект','Найди существующую запись','Добавь её в проект'],
        budgets:['Выбери месяц и категорию','Установи предел расходов','Следи за использованием лимита'],
        goals:['Назови цель и сумму','Учитывай отложенные деньги','Следи за прогрессом'],
        rules:['Выбери условие контроля','Добавь правило','При необходимости проверь прямо сейчас'],
        assignments:['Выбери общий список','Укажи исполнителя и срок','Сохрани назначение']
      };
      const steps = $('div',null,'np-productivity-steps');
      steps.setAttribute('aria-label','Порядок действий');
      instructions[name].forEach((step,i)=>steps.appendChild($('span',(i+1)+'. '+step)));
      host.appendChild(steps);
      await pages[name][1](host,identity);
      if (identity !== requests || owner !== currentUser() || active !== name || !root?.open) return;
      content.replaceChildren(host);
    } catch (e) {
      if (identity !== requests || active !== name || !root?.open) return;
      content.replaceChildren(card('Не удалось загрузить', e.message || 'Ошибка'));
    }
  }
  function showHub() {
    ++requests; // Discard asynchronous responses from a previously opened tool.
    active = null;
    if (!content || !navigation) return;
    content.replaceChildren();
    content.hidden = true;
    navigation.hidden = false;
    backButton.hidden = true;
    titleNode.textContent = 'Планирование и цели';
  }
  function activate(name) {
    if (!pages[name] || !root?.open) return;
    active = name;
    navigation.hidden = true;
    content.hidden = false;
    backButton.hidden = false;
    titleNode.textContent = pages[name][0];
    content.replaceChildren();
    render();
    root.scrollTop = 0;
  }
  // The large planning accordion no longer belongs on Today. Its data and
  // server APIs remain intact; assignment editing lives inside each shared list.
  let sharedObserver = null;
  let sharedSignature = '', sharedIdentity = '', sharedData = null, sharedPending = '', sharedError = '';
  let sharedGeneration = 0, sharedScheduled = false;
  const assignmentEdits = new Map();

  function sharedContext() {
    const box = document.getElementById('shared-list');
    const detail = window._shCurrentDetail;
    if (!box || document.body?.dataset.npView !== 'shared' ||
        !box.querySelector('.sh-head') || !detail) return null;
    const id = Number(detail.id);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    return {box, id, detail, signature: currentUser() + ':' + id + ':' + detail.rev};
  }

  function scheduleShared() {
    if (sharedScheduled) return;
    sharedScheduled = true;
    Promise.resolve().then(() => {
      sharedScheduled = false;
      syncShared();
    });
  }

  function assignButton(label, fn, primary) {
    const el = $('button',label,'np-sh-assignment-button'+(primary?' primary':''));
    el.type = 'button';
    el.addEventListener('click',fn);
    return el;
  }

  function assignedTitle(item, members) {
    const assigned = members.find(m => Number(m.uid) === Number(item.assigned_uid));
    if (!assigned) return '👤 Ответственный не назначен';
    const due = item.due_on ? ' · до ' + String(item.due_on).split('-').reverse().join('.') : '';
    return '👤 ' + assigned.name + due;
  }

  function showSharedError(ctx, error) {
    let banner = ctx.box.querySelector('#np-sh-assignment-error');
    if (!banner) {
      banner = $('div',null,'np-sh-assignment-error');
      banner.id = 'np-sh-assignment-error';
      const people = ctx.box.querySelector('.sh-people');
      (people || ctx.box.querySelector('.sh-head')).insertAdjacentElement('afterend',banner);
    }
    if (banner.dataset.assignmentError === error) return;
    banner.dataset.assignmentError = error;
    banner.replaceChildren($('span','Не удалось загрузить ответственных: '+error+' '),
      assignButton('Повторить', () => {
        sharedError = '';
        scheduleShared();
      }));
    window.shApplyFilters?.();
  }

  function addEditor(bar, item, members, key) {
    const draft = assignmentEdits.get(key);
    if (!draft || bar.querySelector('.np-sh-assignment-editor')) return;
    const editor = $('div',null,'np-sh-assignment-editor');
    const who = select([['','Без ответственного'],...members.map(m =>
      [String(m.uid),m.name+(m.me?' (я)':'')])],draft.who);
    who.setAttribute('aria-label','Ответственный за «'+item.text+'»');
    const due = input('date',draft.due);
    due.setAttribute('aria-label','Срок выполнения «'+item.text+'»');
    due.disabled = !who.value;
    who.addEventListener('change',()=>{
      draft.who=who.value;
      due.disabled = !who.value;
      if (!who.value) {due.value='';draft.due='';}
    });
    due.addEventListener('change',()=>{draft.due=due.value;});

    const status = $('div','', 'np-sh-assignment-status');
    status.setAttribute('role','status');
    const save = assignButton('Сохранить',async()=>{
      if (save.disabled) return;
      save.disabled = cancel.disabled = true;
      status.textContent = 'Сохраняется…';
      try {
        await call('/api/productivity/assignments','PUT',{
          list_id: Number(key.split(':')[0]), item_id: item.id,
          assigned_uid: draft.who ? Number(draft.who) : null,
          due_on: draft.who && draft.due ? draft.due : null
        });
        assignmentEdits.delete(key);
        bar.querySelector('.np-sh-assignment-editor')?.remove();
        sharedData = null;
        sharedPending = '';
        sharedError = '';
        sharedGeneration++;
        scheduleShared();
      } catch (error) {
        status.textContent = error.message || 'Не удалось сохранить. Повтори попытку.';
        status.dataset.error = 'true';
      } finally {
        save.disabled = cancel.disabled = false;
      }
    },true);
    const cancel = assignButton('Отмена',()=>{
      assignmentEdits.delete(key);
      editor.remove();
    });
    editor.append(
      field('Кто отвечает',who,'Выбери участника этого списка.'),
      field('Срок',due,'Необязательно. Срок сохраняется вместе с ответственным.'),
      row(save,cancel),status
    );
    bar.appendChild(editor);
  }

  async function claimShared(ctx, bar, button) {
    const current = sharedContext();
    const item = bar._npAssignmentItem;
    const local = current?.detail.items?.find(row=>Number(row.id)===Number(item?.id));
    if (!current || current.signature !== ctx.signature || !item || item.done ||
        item.pending_sync || local?.done || local?.pending_sync || item.assigned_uid != null || button.disabled) return;
    button.disabled = true;
    try {
      await call('/api/productivity/assignments/claim','POST',{list_id:ctx.id,item_id:item.id});
    } catch (error) {
      if (sharedContext()?.signature === ctx.signature) window.toast?.(error.message || 'Не удалось назначить себя');
    } finally {
      if (sharedContext()?.signature === ctx.signature) api.refreshSharedAssignments();
      button.disabled = false;
    }
  }

  function renderSharedAssignments(ctx) {
    if (!sharedData || Number(sharedData.id)!==ctx.id) return;
    ctx.box.querySelector('#np-sh-assignment-error')?.remove();
    const members = (sharedData.members || []).filter(m=>m && m.uid!=null);
    for (const item of sharedData.items || []) {
      const id = Number(item.id);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      const entry = ctx.box.querySelector('#sh-item-'+id)?.closest('.sh-task-entry,.sh-shop-entry');
      if (!entry) continue;
      const key = String(ctx.id)+':'+id;
      let bar = entry.querySelector('.np-sh-assignment');
      if (!bar) {
        bar = $('div',null,'np-sh-assignment');
        bar.dataset.npAssignmentItem = String(id);
        const summary = $('span',null,'np-sh-assignment-summary');
        const toggle = assignButton('Назначить',()=>{
          if (assignmentEdits.has(key)) {
            assignmentEdits.delete(key);
            bar.querySelector('.np-sh-assignment-editor')?.remove();
          } else {
            const latest = bar._npAssignmentItem;
            assignmentEdits.set(key,{
              who: latest.assigned_uid == null ? '' : String(latest.assigned_uid),
              due: latest.due_on || ''
            });
            addEditor(bar,latest,bar._npAssignmentMembers,key);
          }
        });
        toggle.dataset.npAssignmentToggle = '';
        const claim = assignButton('Я занимаюсь этим',()=>claimShared(bar._npAssignmentContext,bar,claim),true);
        claim.className += ' np-sh-assignment-claim';
        bar.append(summary,claim,toggle);
        entry.appendChild(bar);
      }
      bar._npAssignmentItem = item;
      bar._npAssignmentMembers = members;
      bar._npAssignmentContext = ctx;
      const claim = bar.querySelector('.np-sh-assignment-claim');
      const local = ctx.detail.items?.find(row=>Number(row.id)===id);
      claim.hidden = !!item.done || !!item.pending_sync || !!local?.done || !!local?.pending_sync ||
        item.assigned_uid != null || !members.some(m=>m.me);

      const summary = bar.querySelector('.np-sh-assignment-summary');
      const title = assignedTitle(item,members);
      if (summary.textContent !== title) summary.textContent = title;
      const toggle = bar.querySelector('[data-np-assignment-toggle]');
      const label = item.assigned_uid == null ? 'Назначить' : 'Изменить';
      if (toggle && toggle.textContent !== label) toggle.textContent = label;
      addEditor(bar,item,members,key);
    }
    window.shApplyFilters?.();
  }

  async function syncShared() {
    const ctx = sharedContext();
    if (!ctx) return;
    if (ctx.signature !== sharedSignature) {
      const identity = currentUser() + ':' + ctx.id;
      if (identity !== sharedIdentity) {
        sharedIdentity = identity;
        assignmentEdits.clear();
      }
      sharedSignature = ctx.signature;
      sharedData = null;
      sharedPending = '';
      sharedError = '';
      sharedGeneration++;
    }
    if (sharedData) {renderSharedAssignments(ctx);return;}
    if (sharedError) {showSharedError(ctx,sharedError);return;}
    if (sharedPending === ctx.signature) return;
    const key = ctx.signature, generation = ++sharedGeneration;
    sharedPending = key;
    try {
      const data = await call('/api/productivity/assignments?list_id='+ctx.id);
      if (generation !== sharedGeneration || sharedSignature !== key) return;
      const current = sharedContext();
      if (current && current.signature === key) {
        sharedData = data;
        renderSharedAssignments(current);
      }
    } catch (error) {
      if (generation !== sharedGeneration || sharedSignature !== key) return;
      sharedError = error.message || 'Ошибка соединения';
      const current = sharedContext();
      if (current) showSharedError(current,sharedError);
    } finally {
      if (sharedPending === key) sharedPending = '';
    }
  }

  api.onTab = function (tab) {
    if (root) {
      root.style.display = tab === 'today' ? '' : 'none';
      if (tab !== 'today') { root.open = false; ++requests; }
    }
    if (tab === 'shared') {
      sharedData = null;
      sharedPending = '';
      sharedError = '';
      sharedGeneration++;
      scheduleShared();
    }
  };
  api.onSharedRendered = scheduleShared;
  api.refreshSharedAssignments = function () {
    sharedData = null;
    sharedPending = '';
    sharedError = '';
    sharedGeneration++;
    scheduleShared();
  };

  function mountPlanningWorkspace() {
    // Keep Today concise: planning tools open in their own dialog only on demand.
    const old = document.getElementById('np-productivity');
    if (old) old.remove();
    const host = document.getElementById('today-quick-entry') ||
      document.getElementById('workspace-today');
    if (!host) return;
    document.getElementById('np-productivity-launch')?.remove();
    const dialog = $('details',null,'np-productivity-dialog');
    dialog.id = 'np-productivity';
    dialog.setAttribute('aria-label','Планирование и цели');
    const heading = $('summary','✕ Закрыть','np-productivity-close');
    const toolbar = $('div',null,'np-productivity-toolbar');
    backButton = button('← Назад к инструментам',showHub);
    backButton.className = 'np-productivity-back';
    backButton.hidden = true;
    titleNode = $('h3','Планирование и цели');
    toolbar.append(backButton,titleNode);
    navigation = $('nav',null,'np-productivity-pages');
    navigation.setAttribute('aria-label','Инструменты планирования');
    navigation.appendChild($('p','Выбери, что хочешь сделать:','np-productivity-intro'));
    const descriptions = {
      plan:'Посмотреть дела и распределить задачи',
      projects:'Объединить задачи и заметки',
      budgets:'Ограничить расходы за месяц',
      goals:'Следить за накоплениями',
      rules:'Автоматически следить за лимитами и просрочками',
      assignments:'Назначить исполнителей'
    };
    for (const [name, page] of Object.entries(pages)) {
      const item = $('button',null,'np-productivity-page');
      item.type = 'button';
      item.dataset.productivityPage = name;
      item.append($('strong',page[0]),$('small',descriptions[name]));
      item.addEventListener('click',()=>activate(name));
      navigation.appendChild(item);
    }
    content = $('div',null,'np-productivity-content');
    content.id = 'np-productivity-content';
    content.hidden = true;
    dialog.append(heading,toolbar,navigation,content);
    const show = () => {
      dialog.style.display = '';
      dialog.open = true;
      showHub();
    };
    api.open = () => {
      if (document.body.dataset.npView !== 'today') return false;
      show();
      return true;
    };
    api.openAutomations = () => {
      if (document.body.dataset.npView !== 'today') return false;
      show();
      activate('rules');
      return true;
    };
    dialog.addEventListener('toggle',()=>{
      // Native toggle is queued asynchronously. Opening the dialog is already
      // handled by the launch button; a late toggle must not erase an active tool.
      if (!dialog.open) { ++requests; active = null; }
    });
    dialog.addEventListener('keydown',e=>{
      if (e.key === 'Escape') {
        e.preventDefault();
        dialog.open = false;
        document.getElementById('np-actions-trigger')?.focus();
      }
    });
    document.body.appendChild(dialog);
    root = dialog;
  }

  function init() {
    mountPlanningWorkspace();
    const box = document.getElementById('shared-list');
    if (!box) return;
    sharedObserver = new MutationObserver(scheduleShared);
    sharedObserver.observe(box,{childList:true,subtree:true});
    document.addEventListener('visibilitychange',()=>{
      if (!document.hidden && sharedContext()) api.refreshSharedAssignments();
    });
    window.addEventListener('online',()=>{
      if (sharedContext()) api.refreshSharedAssignments();
    });
    // Assignment changes do not update the shared list revision; refresh
    // independently so another participant's edits appear without navigation.
    window.setInterval(()=>{
      if (!document.hidden && sharedContext()) api.refreshSharedAssignments();
    },45000);
    scheduleShared();
  }

  const css = $('style');
  css.textContent = [
    '.np-productivity-launch{min-height:40px;padding:9px 12px;border:1px solid var(--border);',
    'border-radius:10px;background:var(--secondary);color:var(--text);font:inherit;cursor:pointer}',
    '.np-productivity-dialog:not([open]){display:none!important}',
    '.np-productivity-dialog [hidden]{display:none!important}',
    '.np-productivity-dialog[open]{position:fixed;inset:0;z-index:1190;',
    'overflow:auto;background:var(--bg);color:var(--text);font-size:14px;padding:12px 14px;',
    'box-sizing:border-box;overscroll-behavior:contain}',
    '.np-productivity-dialog .np-productivity-close{cursor:pointer;',
    'padding:8px 10px;border:1px solid var(--border);border-radius:9px;',
    'font-size:13px;background:var(--secondary);list-style:none}',
    '.np-productivity-toolbar{display:flex;flex-wrap:wrap;align-items:center;',
    'gap:7px;margin:10px 0}',
    '.np-productivity-toolbar h3{margin:0;font-size:18px;line-height:1.25}',
    '.np-productivity-back{font:inherit;font-size:12px;color:var(--text);',
    'background:var(--secondary);border:1px solid var(--border);border-radius:8px;',
    'padding:7px 10px;cursor:pointer;min-height:34px}',
    '.np-productivity-pages{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));',
    'gap:8px;max-width:850px;margin:0 auto}',
    '.np-productivity-intro{grid-column:1/-1;font-size:13px;opacity:.75;margin:0 0 3px}',
    '.np-productivity-page{font:inherit;cursor:pointer;min-height:76px;',
    'border:1px solid var(--border);border-radius:11px;padding:10px;',
    'display:flex;flex-direction:column;align-items:flex-start;justify-content:center;',
    'text-align:left;gap:5px;background:var(--secondary);color:var(--text);min-width:0}',
    '.np-productivity-page strong{font-size:13px;line-height:1.2;font-weight:650}',
    '.np-productivity-page small{font-size:11px;line-height:1.25;color:var(--hint)}',
    '.np-productivity-page:focus-visible,.np-productivity-back:focus-visible{outline:2px solid var(--link)}',
    '.np-productivity-content{max-width:850px;margin:auto;padding-bottom:24px}',
    '.np-productivity-body h4{font-size:15px;line-height:1.3;margin:13px 0 8px}',
    '.np-productivity-body p{margin:7px 0;line-height:1.4}',
    '.np-productivity-guide{font-size:12px;line-height:1.4;margin:0 0 8px!important}',
    '.np-productivity-steps{display:flex;flex-direction:column;gap:3px;',
    'border-left:2px solid var(--link);padding:4px 0 4px 10px;',
    'margin-bottom:10px;font-size:12px;line-height:1.35;color:var(--text)}',
    '.np-productivity-row{display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin:6px 0}',
    '.np-productivity-field{display:flex;flex-direction:column;gap:5px;',
    'flex:1 1 160px;min-width:0;margin:3px 0;font-size:13px}',
    '.np-productivity-field input,.np-productivity-field select{font:inherit;',
    'min-height:38px;max-width:100%;background:var(--secondary);color:var(--text);',
    'border:1px solid var(--border);border-radius:7px;padding:6px;font-size:14px}',
    '.np-productivity-button{font:inherit;font-size:13px;min-height:36px;padding:7px 10px;',
    'border:1px solid var(--border);border-radius:8px;',
    'background:var(--secondary);color:var(--text)}',
    '.np-productivity-schedule{display:grid;gap:5px;margin:6px 0 10px}',
    '.np-productivity-scheduled{display:flex;flex-direction:column;gap:2px;',
    'padding:8px 10px;border:1px solid var(--border);border-radius:8px;',
    'background:var(--secondary);overflow-wrap:anywhere}',
    '.np-productivity-scheduled strong{font-size:12px;font-weight:650}',
    '.np-productivity-scheduled span{font-size:13px;line-height:1.35}',
    '.np-productivity-card{padding:10px;margin:7px 0;border:1px solid var(--border);',
    'border-radius:10px;overflow-wrap:anywhere}',
    '.np-productivity-muted,.np-productivity-guide,.np-productivity-hint{color:var(--hint)}',
    '.np-productivity-hint{font-size:11px;line-height:1.3}',
    '@media(max-width:380px){.np-productivity-page{padding:8px;min-height:82px}}',
    '.np-sh-assignment{padding:8px 10px 10px;border-top:1px solid var(--border);',
    'display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;min-width:0}',
    '.np-sh-assignment-summary{font-size:12px;color:var(--text);',
    'overflow-wrap:anywhere;flex:1 1 150px;min-width:0}',
    '.np-sh-assignment-button{font:inherit;font-size:12px;cursor:pointer;',
    'min-height:34px;padding:6px 10px;background:var(--bg);color:var(--text);',
    'border:1px solid var(--border);border-radius:8px}',
    '.np-sh-assignment-button.primary{background:var(--btn);color:var(--btn-text)}',
    '.np-sh-assignment-claim{min-height:44px;max-width:100%;white-space:normal}',
    '.np-sh-assignment-claim[hidden]{display:none!important}',
    '.np-sh-assignment-editor{display:flex;flex-wrap:wrap;gap:8px;',
    'width:100%;align-items:end;padding:6px 0 0}',
    '.np-sh-assignment-editor .np-productivity-field{display:flex;flex:1 1 140px;',
    'min-width:0;flex-direction:column;gap:5px;font-size:12px}',
    '.np-sh-assignment-editor input,.np-sh-assignment-editor select{font:inherit;',
    'height:40px;max-width:100%;box-sizing:border-box;border:1px solid var(--border);',
    'border-radius:8px;background:var(--bg);color:var(--text);padding:6px}',
    '.np-sh-assignment-editor .np-productivity-row{display:flex;gap:7px;flex-wrap:wrap}',
    '.np-sh-assignment-editor .np-productivity-label{font-weight:650}',
    '.np-sh-assignment-editor .np-productivity-hint{font-size:11px;opacity:.8}',
    '.np-sh-assignment-status{width:100%;font-size:12px}',
    '.np-sh-assignment-status[data-error=true],.np-sh-assignment-error{color:var(--danger,#e66)}',
    '.np-sh-assignment-error{padding:8px 12px;display:flex;align-items:center;',
    'gap:8px;flex-wrap:wrap;font-size:12px}'
  ].join('');
  document.head.appendChild(css);
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded',init,{once:true});
  else init();
})();


(function () {
  'use strict';
  const zone = 'Europe/Moscow';
  const listName = 'Планы на день';
  const uid = () => {
    const tg = Number(window.Telegram?.WebApp?.initDataUnsafe?.user?.id)||0;
    const android = Number(window.NPCoreAndroidUid)||0;
    return Number.isSafeInteger(tg)&&tg>0&&(!android||android===tg)?String(tg):'';
  };
  const dayOf = date => new Intl.DateTimeFormat('sv-SE', {
    timeZone:zone, year:'numeric', month:'2-digit', day:'2-digit'
  }).format(date);
  const clockOf = date => new Intl.DateTimeFormat('ru-RU', {
    timeZone:zone, hour:'2-digit', minute:'2-digit', hourCycle:'h23'
  }).format(date);
  function node(tag, label, cls) {
    const el = document.createElement(tag);
    if (label != null) el.textContent = label;
    if (cls) el.className = cls;
    return el;
  }
  function button(label, fn) {
    const el = node('button',label,'np-dayplans-btn');
    el.type='button'; el.addEventListener('click',fn); return el;
  }
  function input(type) {
    const el=node('input'); el.type=type; return el;
  }
  function field(label, el) {
    const wrap=node('label',null,'np-dayplans-field'); wrap.append(node('span',label),el); return wrap;
  }
  const api=window.NPDayPlans={hasDraft:()=>false};
  let host, owner, viewDay, form, title, date, time, notify, reminderDate, reminderTime, reminderField, save, cancel, status, rows, summary;
  let editing=null, editingToPlan=false, busy=false, requestSeq=0;
  let nav, week, weekDays, weekSummary, viewedDay, loadState='loading';
  let openButton, editorHeading, carryover, carryRows, carryLabel, reminderHint, carryLimit=12;
  let undated, undatedRows, undatedLabel, undatedLimit=12, editorSeq=0;
  let selecting=false, batchEpoch=0, batchSelection=new Map(), batchTools, batchStart, batchApply, batchCancel, batchCount;
  function validPlanDay(day){
    if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||Number(day.slice(0,4))<2000||Number(day.slice(0,4))>2099)return false;
    const parsed=new Date(day+'T12:00:00+03:00');
    return Number.isFinite(parsed.getTime())&&dayOf(parsed)===day;
  }
  function suggestion(text){
    const value=typeof text==='string'?text.trim():'';
    const match=value.match(/^(\d{1,2})\s*\.\s*(\d{1,2})\s*\.\s*(\d{4})(?!\d)(?:[ \t]+((?:[01]\d|2[0-3]):[0-5]\d)(?!\d))?(?:\s*[-–—:]\s*|\s+|$)([\s\S]*)$/);
    if(!match)return null;
    const day=match[3]+'-'+match[2].padStart(2,'0')+'-'+match[1].padStart(2,'0');
    if(!validPlanDay(day))return null;
    return {day,time:match[4]||'',text:match[5].trim()||value};
  }
  api.suggestDate=suggestion;
  const weekdays=['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
  function shiftDay(day, delta) {
    const dt=new Date(day+'T12:00:00+03:00');
    if(!Number.isFinite(dt.getTime()))return '';
    dt.setUTCDate(dt.getUTCDate()+delta);
    return dayOf(dt);
  }
  function hasEditorDraft() {
    return !!(editing||title?.value.trim()||time?.value||notify?.checked||
      (date?.value&&date.value!==viewDay?.value));
  }
  let items=[];
  const onTab=()=>document.body.dataset.npView==='dayplans';
  function sameOwner() { return !!owner && owner===uid(); }
  function textStatus(value,error=false) {
    if(!sameOwner()||!status)return;
    status.textContent=value; status.dataset.error=String(error);
  }
  function resetEditor() {
    const hadFocus=form.contains(document.activeElement);
    editing=null; editingToPlan=false; title.value=''; date.value=viewDay.value; time.value='';
    notify.checked=false; reminderDate.value=''; reminderTime.value=''; reminderField.hidden=true;
    save.textContent='Добавить план';
    editorHeading.textContent='Новый план';reminderHint.hidden=true;
    form.hidden=true;openButton.hidden=false;
    openButton.setAttribute('aria-expanded','false');
    if(hadFocus&&onTab()&&!openButton.disabled)openButton.focus({preventScroll:true});
  }
  function revealEditor(focusTitle=true) {
    if(!sameOwner()||!onTab()||busy)return;
    form.hidden=false;openButton.hidden=true;openButton.setAttribute('aria-expanded','true');
    form.scrollIntoView?.({block:'start',behavior:'smooth'});
    if(focusTitle)title.focus({preventScroll:true});
    else form.focus({preventScroll:true});
  }
  function updateReminderHint() {
    reminderHint.hidden=!(notify.checked&&reminderDate.value&&reminderDate.value!==date.value);
  }
  function setPlanDate(value) {
    if(!sameOwner()||!onTab()||busy||!value)return;
    date.value=value;
    updateReminderHint();
  }
  function updateBatchTools() {
    if(!batchTools)return;
    batchTools.hidden=!window.NPRecords?.bulkPlanDate;
    batchStart.hidden=selecting;batchStart.disabled=busy||loadState!=='ready';
    batchApply.hidden=batchCancel.hidden=batchCount.hidden=!selecting;
    batchApply.disabled=busy||loadState!=='ready'||!batchSelection.size;
    if(openButton)openButton.disabled=busy||selecting;
    batchCount.textContent='Выбрано: '+batchSelection.size;
  }
  function cancelBatchSelection(destination) {
    selecting=false;batchEpoch++;batchSelection.clear();
    if(sameOwner()&&onTab()&&validPlanDay(destination)){viewedDay=viewDay.value=destination;date.value=destination;updateReminderHint();}
    const modal=document.getElementById('records-sheet');if(modal?.dataset.planBatch==='1')modal.remove();
    if(sameOwner()&&onTab()&&loadState==='ready')draw();else updateBatchTools();
  }
  api.cancelSelection=cancelBatchSelection;
  function selectionControl(item) {
    const label=node('label',null,'np-dayplans-batch-check'),check=input('checkbox');
    check.checked=batchSelection.has(item.id);
    check.disabled=busy||(!check.checked&&(item.done||item.pending_sync||!item._revision));
    check.setAttribute('aria-label','Выбрать план: '+String(item.text||'Без названия').slice(0,120));
    check.addEventListener('change',()=>{
      if(!selecting||!sameOwner()||!onTab()||busy)return;
      if(check.checked){if(batchSelection.size>=100){check.checked=false;textStatus('Можно выбрать до 100 планов',true);return;}
        batchSelection.set(item.id,{...item});}else batchSelection.delete(item.id);
      updateBatchTools();
    });
    label.append(check,node('span',item.done?'Выполнено':item.pending_sync?'Ждёт синхронизации':'Выбрать'));return label;
  }
  function openBatch() {
    if(!selecting||!sameOwner()||!onTab()||busy||!batchSelection.size||!window.NPRecords?.bulkPlanDate)return;
    const selected=[...batchSelection.values()];
    if(selected.some(old=>{const current=items.find(item=>item.id===old.id);return !current||current.done||current.pending_sync||current._revision!==old._revision;})){
      cancelBatchSelection();textStatus('Один из планов изменился. Обнови список и повтори выбор.',true);return;
    }
    const account=owner,epoch=batchEpoch;
    const active=()=>selecting&&batchEpoch===epoch&&sameOwner()&&onTab()&&owner===account;
    window.NPRecords.bulkPlanDate(selected,cancelBatchSelection,async()=>{if(sameOwner()&&onTab()&&owner===account)await refresh();},active);
  }
  function setBusy(value) {
    busy=value;
    if(!form)return;
    for(const control of form.elements)control.disabled=value;
    openButton.disabled=value;
    for(const control of carryRows.querySelectorAll('button'))control.disabled=value||control.dataset.pending==='true';
    for(const control of undatedRows.querySelectorAll('button'))control.disabled=value||control.dataset.pending==='true';
    for(const control of nav.querySelectorAll('button,input'))control.disabled=value;
    for(const control of week.querySelectorAll('button'))control.disabled=value;
    for(const control of rows.querySelectorAll('button'))control.disabled=value||control.dataset.pending==='true';
    updateBatchTools();
  }
  function selected(day) {
    return items.filter(item=>item&&item.plan_day===day&&Number.isSafeInteger(item.id))
      .sort((a,b)=>Number(!!a.done)-Number(!!b.done)||
        (a.plan_time||'99:99').localeCompare(b.plan_time||'99:99')||a.id-b.id);
  }
  function drawWeek() {
    if(!sameOwner()||!viewDay.value)return;
    const selectedDay=viewDay.value, selectedDate=new Date(selectedDay+'T12:00:00+03:00');
    if(!Number.isFinite(selectedDate.getTime()))return;
    const monday=shiftDay(selectedDay,-((selectedDate.getUTCDay()+6)%7));
    const days=Array.from({length:7},(_,i)=>shiftDay(monday,i));
    const counts=new Map(days.map(day=>[day,{total:0,done:0}]));
    for(const item of items){
      const count=item&&counts.get(item.plan_day);
      if(!count||!Number.isSafeInteger(item.id))continue;
      count.total++; if(item.done)count.done++;
    }
    const currentDay=dayOf(new Date()), focus=document.activeElement?.dataset?.planWeekDay;
    const account=owner, mounted=host, mountedWeek=week;
    const shortDay=day=>day.slice(8)+'.'+day.slice(5,7);
    const range=shortDay(days[0])+(days[0].slice(0,4)!==days[6].slice(0,4)?'.'+days[0].slice(0,4):'')+
      ' – '+shortDay(days[6])+'.'+days[6].slice(0,4);
    week.querySelector('.np-dayplans-week-range').textContent=range;
    let total=0,done=0;
    const buttons=days.map((day,i)=>{
      const count=counts.get(day);total+=count.total;done+=count.done;
      const left=count.total-count.done;
      const status=loadState!=='ready'?'unavailable':!count.total?'empty':left?'open':'done';
      const mark=status==='unavailable'?'…':status==='empty'?'—':status==='done'?'✓':left>99?'99+':String(left);
      const cell=button('',()=>{
        if(!sameOwner()||owner!==account||host!==mounted||week!==mountedWeek||!onTab()||busy||!cell.isConnected)return;
        chooseDay(day);
      });
      cell.classList.add('np-dayplans-week-day');cell.dataset.planWeekDay=day;
      cell.dataset.planStatus=status;
      cell.setAttribute('aria-pressed',String(day===selectedDay));
      if(day===currentDay)cell.setAttribute('aria-current','date');
      const detail=loadState!=='ready'?'данные пока недоступны':count.total?('выполнено '+count.done+' из '+count.total+', осталось '+left):'нет планов';
      cell.setAttribute('aria-label',day+', '+detail);
      cell.append(node('span',weekdays[i],'np-dayplans-week-weekday'),node('strong',String(Number(day.slice(8)))),
        node('span',mark,'np-dayplans-week-count'));
      cell.disabled=busy;
      return cell;
    });
    weekDays.replaceChildren(...buttons);
    weekSummary.textContent=loadState==='ready'?'За неделю: выполнено '+done+' из '+total+' · осталось '+(total-done):
      loadState==='error'?'Не удалось загрузить итоги недели':'Загрузка планов недели…';
    if(focus)buttons.find(b=>b.dataset.planWeekDay===focus)?.focus({preventScroll:true});
  }
  function drawCarryover() {
    const today=dayOf(new Date());
    const previous=loadState==='ready'?items.filter(item=>item&&Number.isSafeInteger(item.id)&&item.id>0&&
      !item.done&&typeof item.plan_day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(item.plan_day)&&item.plan_day<today)
      .sort((a,b)=>a.plan_day.localeCompare(b.plan_day)||a.id-b.id):[];
    carryover.hidden=!previous.length||viewDay.value<today;
    if(carryover.hidden){carryRows.replaceChildren();return;}
    carryLabel.textContent='Незавершённые планы прошлых дней ('+previous.length+')';
    carryRows.replaceChildren();
    const account=owner,mounted=carryover;
    for(const item of previous.slice(0,carryLimit)){
      const row=node('article',null,'np-dayplans-carry-card');
      const detail=node('div',null,'np-dayplans-carry-text');
      detail.append(node('strong',item.text||'Без названия'),
        node('small',item.plan_day.slice(8)+'.'+item.plan_day.slice(5,7)+'.'+item.plan_day.slice(0,4)+
          (item.plan_time?' · '+item.plan_time:'')+(item.pending_sync?' · Ждёт синхронизации':''),'np-dayplans-muted'));
      const move=button('На сегодня',()=>{
        if(!sameOwner()||!onTab()||account!==owner||carryover!==mounted||!move.isConnected||busy)return;
        const latest=items.find(r=>r.id===item.id&&!r.done&&!r.pending_sync&&r.plan_day===item.plan_day);
        if(!latest)return;
        editItem(latest,dayOf(new Date()));
      });
      move.setAttribute('aria-label','Перенести на сегодня: '+String(item.text||'Без названия').slice(0,120));
      move.dataset.pending=String(!!item.pending_sync);move.disabled=busy||!!item.pending_sync;
      row.append(detail,selecting?selectionControl(item):move);carryRows.append(row);
    }
    if(previous.length>carryLimit)carryRows.append(button('Показать ещё',()=>{carryLimit+=12;drawCarryover();}));
  }
  function drawUndated(){
    const rowsWithoutDate=loadState==='ready'?items.filter(item=>item&&Number.isSafeInteger(item.id)&&item.id>0&&
      !item.done&&item.list===listName&&!validPlanDay(item.plan_day)):[];
    undated.hidden=!rowsWithoutDate.length;
    undatedRows.replaceChildren();
    if(undated.hidden)return;
    undatedLabel.textContent='Планы без назначенной даты ('+rowsWithoutDate.length+')';
    const account=owner,mounted=undated;
    for(const item of rowsWithoutDate.slice(0,undatedLimit)){
      const row=node('article',null,'np-dayplans-carry-card');
      const detail=node('div',null,'np-dayplans-carry-text'),proposed=suggestion(item.text);
      detail.append(node('strong',item.text||'Без названия'),
        node('small',proposed?'Предложенная дата: '+proposed.day.slice(8)+'.'+proposed.day.slice(5,7)+'.'+proposed.day.slice(0,4):'Дата не указана','np-dayplans-muted'));
      const assign=button('Указать дату',()=>{
        if(!sameOwner()||!onTab()||owner!==account||undated!==mounted||!assign.isConnected||busy)return;
        const latest=items.find(r=>r.id===item.id&&!r.done&&!r.pending_sync&&r.list===listName&&!validPlanDay(r.plan_day));
        if(latest)editItem(latest,null,true);
      });
      assign.setAttribute('aria-label','Указать дату плана: '+String(item.text||'Без названия').slice(0,120));
      assign.dataset.pending=String(!!item.pending_sync);assign.disabled=busy||!!item.pending_sync;
      row.append(detail,selecting?selectionControl(item):assign);undatedRows.append(row);
    }
    if(rowsWithoutDate.length>undatedLimit)undatedRows.append(button('Показать ещё',()=>{undatedLimit+=12;drawUndated();}));
  }
  function draw() {
    if(!sameOwner())return;
    drawWeek();
    drawCarryover();
    drawUndated();
    updateBatchTools();
    const plans=selected(viewDay.value);
    const completed=plans.filter(item=>item.done).length;
    summary.textContent='Выполнено '+completed+' из '+plans.length;
    rows.replaceChildren();
    if(!plans.length){rows.append(node('p','На эту дату планов пока нет.','np-dayplans-muted'));return;}
    for(const item of plans){
      const card=node('article',null,'np-dayplans-card'+(item.done?' completed':''));
      card.dataset.recordMenuCard='plan';
      const label=node('div',null,'np-dayplans-title');
      label.append(node('strong',item.text||'Без названия'));
      const meta=[item.plan_time||'Без времени'];
      if(item.deadline_at){
        const dt=new Date(item.deadline_at*1000);
        if(Number.isFinite(dt.getTime()))meta.push((item.done?'Напоминание завершённой задачи':'Срок напоминания')+': '+(dayOf(dt)===item.plan_day?'':dayOf(dt)+' ')+clockOf(dt));
      }
      if(item.done)meta.push('Выполнено');
      if(item.pending_sync)meta.push(item.pending_review?'Нужно проверить синхронизацию':'Ждёт отправки');
      label.append(node('small',meta.join(' · '),'np-dayplans-muted'));
      const actions=node('div',null,'np-dayplans-actions');
      const done=button(item.done?'Вернуть':'Выполнено',()=>changeDone(item));
      const edit=button('Изменить',()=>editItem(item));
      const del=button('Удалить',()=>deleteItem(item));
      del.dataset.recordAction='🗑 Удалить план';del.dataset.recordDanger='true';
      const more=button('⋯ Ещё',()=>{});more.classList.add('record-more-button');more.dataset.recordMore='plan';more.setAttribute('aria-label','Другие действия плана');more.setAttribute('aria-haspopup','dialog');
      // Keep direct delete if the shared menu script has not loaded.
      const prep=button('🧳 Подготовка',()=>window.NPRecords?.eventPreparation(Number(item.id),'todo'));
      prep.setAttribute('aria-label','Подготовка к плану');
      actions.append(done,edit,prep,del,more);
      for(const action of actions.children){
        action.dataset.pending=String(!!item.pending_sync);
        action.disabled=busy||!!item.pending_sync;
      }
      card.append(label,selecting?selectionControl(item):actions); rows.append(card);
    }
  }
  async function request(url,method='GET',body) {
    const options={method,credentials:'same-origin',cache:'no-store'};
    if(body!==undefined){options.headers={'Content-Type':'application/json'};options.body=JSON.stringify(body);}
    const response=await fetch(url,options);
    const data=await response.json();
    if(!response.ok||data?.ok===false)throw Error(data?.error||data?.detail||'Запрос не выполнен');
    return data;
  }
  async function refresh() {
    if(!sameOwner()||!onTab())return;
    const seq=++requestSeq, account=owner;
    try{
      const data=window.NPWorkspace?.readJson
        ? await window.NPWorkspace.readJson('/api/todos', {cache:'no-store'},()=>{
            if(sameOwner()&&account===owner&&seq===requestSeq)
              textStatus('Нет связи · показаны сохранённые планы');
          })
        : await request('/api/todos');
      if(!sameOwner()||account!==owner||seq!==requestSeq)return;
      if(!Array.isArray(data))throw Error('Неверный ответ сервера');
      items=data; loadState='ready'; draw();
    }catch(error){
      if(sameOwner()&&account===owner&&seq===requestSeq){
        items=[]; loadState='error'; drawWeek(); drawCarryover(); drawUndated(); updateBatchTools();
        rows.replaceChildren(node('p','Не удалось загрузить планы. Повтори обновление.','np-dayplans-muted'));
        summary.textContent=''; textStatus(error.message,true);
        window.NPWorkspace?.refreshFailed?.();
      }
    }
  }
  function editItem(item,moveTo=null,assign=false) {
    if(busy||selecting||!sameOwner()||!onTab()||item.pending_sync)return;
    if(hasEditorDraft()){textStatus('Сначала сохрани или отмени открытый черновик',true);revealEditor(false);return;}
    editing=item;editingToPlan=assign===true;
    const proposed=assign&&!validPlanDay(item.plan_day)?suggestion(item.text):null;
    title.value=proposed?.text||item.text||'';
    date.value=moveTo||(validPlanDay(item.plan_day)?item.plan_day:proposed?.day||viewDay.value);
    time.value=item.plan_time||proposed?.time||'';
    const dt=new Date(Number(item.deadline_at)*1000);
    notify.checked=!!item.deadline_at&&Number.isFinite(dt.getTime());
    reminderDate.value=notify.checked?dayOf(dt):'';
    reminderTime.value=notify.checked?clockOf(dt):'';
    reminderField.hidden=!notify.checked;
    editorHeading.textContent=assign?'Указать дату плана':moveTo?'Перенос плана':'Изменить план';
    save.textContent='Сохранить';updateReminderHint();
    textStatus(assign?(proposed?'Дата и название предложены из исходного текста. Проверь перед сохранением.':'Выбери дату. Задача станет планом только после сохранения.'):
      moveTo?'Проверь новую дату и напоминание. Сохранение — только по кнопке.':'');
    revealEditor(!moveTo&&!assign);
  }
  async function mutate(fn,after) {
    if(busy||!sameOwner())return;
    const account=owner;
    setBusy(true); textStatus('');
    try {
      const result=await fn();
      if(!sameOwner()||owner!==account)return;
      if(result?.ok!==true)throw Error('Сервер не подтвердил изменение');
      after?.();
      textStatus(result.queued?'Сохранено в очереди · ждёт отправки':'Сохранено');
      await refresh();
    } catch(error) {
      if(sameOwner()&&owner===account)textStatus(error.message||'Не удалось сохранить',true);
    } finally {if(sameOwner()&&owner===account)setBusy(false);}
  }
  function changeDone(item) {
    if(editing?.id===item.id){textStatus('Сначала сохрани или отмени открытый черновик',true);revealEditor(false);return;}
    return mutate(()=>request('/api/todo_done/'+item.id,'POST',{done:!item.done}),()=>{
      if(editing?.id===item.id)resetEditor();
    });
  }
  function deleteItem(item) {
    if(editing?.id===item.id){textStatus('Сначала сохрани или отмени открытый черновик',true);revealEditor(false);return;}
    if(!confirm('Удалить этот план и связанное напоминание?'))return;
    return mutate(()=>request('/api/todo/'+item.id,'DELETE'),()=>{
      if(editing?.id===item.id)resetEditor();
    });
  }
  function submit(event) {
    event.preventDefault();
    if(busy||!sameOwner()||!onTab())return;
    const text=title.value.trim(), day=date.value, planned=time.value||null;
    if(!text||!day){textStatus('Укажи название и дату плана',true);return;}
    const original=editing;
    let deadline=null;
    if(notify.checked){
      const stamp=reminderDate.value+'T'+reminderTime.value;
      const parsed=Date.parse(stamp+'+03:00');
      const old=original?.deadline_at?new Date(original.deadline_at*1000):null;
      const unchanged=old&&Number.isFinite(old.getTime())&&
        dayOf(old)===reminderDate.value&&clockOf(old)===reminderTime.value;
      if(!reminderDate.value||!reminderTime.value||!Number.isFinite(parsed)||(!unchanged&&parsed<=Date.now())){
        textStatus('Для нового напоминания выбери будущие дату и время (МСК)',true);return;
      }
      deadline=unchanged?original.deadline_at:Math.floor(parsed/1000);
    }
    const body={text,list:editingToPlan?listName:original?.list||listName,plan_day:day,plan_time:planned,deadline_at:deadline};
    if(original){
      body.expected_text=original.text;
      body.expected_list=original.list;
      body.expected_done=!!original.done;
      body.expected_planning={priority:original.priority||'normal',deadline_at:original.deadline_at??null};
      body.expected_plan={plan_day:original.plan_day??null,plan_time:original.plan_time??null};
    }
    return mutate(()=>request(original?'/api/todos/'+original.id:'/api/todos',original?'PUT':'POST',body),()=>{
      viewedDay=viewDay.value=day; resetEditor();
    });
  }
  function chooseDay(day) {
    if(!sameOwner()||!onTab()||busy||!day)return;
    const draft=hasEditorDraft();
    viewDay.value=day;
    if(!viewDay.value)return;
    if(!draft){date.value=day;updateReminderHint();}
    viewedDay=viewDay.value;
    if(loadState==='ready')draw();
    else drawWeek();
    refresh();
  }
  function mount(el) {
    host=el; owner=uid(); items=[]; requestSeq++; editorSeq++; busy=false;loadState='loading';carryLimit=12;undatedLimit=12;selecting=false;batchEpoch++;batchSelection.clear();
    host.replaceChildren();
    if(!owner)return;
    const heading=node('h3','Планы на день');
    nav=node('div',null,'np-dayplans-row');
    viewDay=input('date'); viewDay.value=dayOf(new Date()); viewDay.setAttribute('aria-label','Дата просмотра');
    viewedDay=viewDay.value;
    viewDay.addEventListener('change',()=>{
      const next=viewDay.value;
      viewDay.value=viewedDay;
      chooseDay(next);
    });
    function move(delta){chooseDay(shiftDay(viewDay.value,delta));}
    const previous=button('‹',()=>move(-1)),next=button('›',()=>move(1));
    previous.setAttribute('aria-label','Предыдущий день');next.setAttribute('aria-label','Следующий день');
    nav.append(previous,viewDay,next,button('Сегодня',()=>chooseDay(dayOf(new Date()))),button('Обновить',refresh));
    week=node('section',null,'np-dayplans-week');
    week.setAttribute('aria-label','Обзор недели');
    const weekHeader=node('div',null,'np-dayplans-week-head');
    const previousWeek=button('‹',()=>move(-7)),nextWeek=button('›',()=>move(7));
    previousWeek.setAttribute('aria-label','Предыдущая неделя');nextWeek.setAttribute('aria-label','Следующая неделя');
    const range=node('strong','','np-dayplans-week-range');
    weekHeader.append(previousWeek,range,nextWeek);
    weekDays=node('div',null,'np-dayplans-week-days');
    weekSummary=node('p','','np-dayplans-muted np-dayplans-week-summary');
    weekSummary.setAttribute('aria-live','polite');
    week.append(node('h4','Неделя'),weekHeader,weekDays,weekSummary,
      node('p','Жёлтая метка — есть планы (число оставшихся), зелёная ✓ — все выполнены, — нет планов.','np-dayplans-muted np-dayplans-week-legend'));
    batchTools=node('div',null,'np-dayplans-batch-tools');
    batchStart=button('Выбрать планы',()=>{if(!sameOwner()||busy||loadState!=='ready')return;if(hasEditorDraft()){textStatus('Сначала сохрани или отмени открытый черновик',true);revealEditor(false);return;}selecting=true;batchEpoch++;draw();});
    batchCount=node('strong','Выбрано: 0');batchCount.setAttribute('aria-live','polite');
    batchApply=button('Перенести выбранные',openBatch);batchApply.classList.add('primary');
    batchCancel=button('Отменить выбор',cancelBatchSelection);batchTools.append(batchStart,batchCount,batchApply,batchCancel);
    openButton=button('+ Новый план',()=>{if(!sameOwner()||busy||selecting)return;textStatus('');revealEditor();});
    openButton.id='np-dayplans-open';openButton.classList.add('primary');openButton.setAttribute('aria-controls','np-dayplans-form');
    form=node('form',null,'np-dayplans-form');form.id='np-dayplans-form';form.tabIndex=-1;form.addEventListener('submit',submit);
    editorHeading=node('h4','Новый план');editorHeading.id='np-dayplans-editor-heading';form.setAttribute('aria-labelledby',editorHeading.id);
    title=input('text');title.id='np-dayplans-title';title.placeholder='Что нужно сделать?';title.maxLength=2000;title.required=true;
    date=input('date');date.id='np-dayplans-date';date.required=true;
    time=input('time');time.id='np-dayplans-time';
    notify=input('checkbox');notify.id='np-dayplans-notify';
    reminderDate=input('date');reminderDate.id='np-dayplans-reminder-date';
    reminderTime=input('time');reminderTime.id='np-dayplans-reminder-time';
    reminderField=node('div',null,'np-dayplans-row');
    reminderField.append(field('Дата напоминания',reminderDate),field('Время напоминания (МСК)',reminderTime));
    reminderHint=node('p','Дата напоминания отличается от даты плана. При переносе она не изменяется автоматически.','np-dayplans-reminder-hint');
    reminderHint.setAttribute('role','status');
    date.addEventListener('change',updateReminderHint);reminderDate.addEventListener('change',updateReminderHint);
    notify.addEventListener('change',()=>{
      reminderField.hidden=!notify.checked;
      if(notify.checked&&!reminderDate.value)reminderDate.value=date.value;
      if(notify.checked&&!reminderTime.value&&time.value)reminderTime.value=time.value;
      updateReminderHint();
    });
    const dates=node('div',null,'np-dayplans-row');dates.append(field('Дата',date),field('Время (необязательно, МСК)',time));
    const presets=node('div',null,'np-dayplans-date-presets');
    presets.setAttribute('role','group');presets.setAttribute('aria-label','Быстро выбрать дату плана');
    presets.append(button('Сегодня',()=>setPlanDate(dayOf(new Date()))),
      button('Завтра',()=>setPlanDate(shiftDay(dayOf(new Date()),1))),
      button('+1 день',()=>setPlanDate(shiftDay(date.value,1))));
    const checkbox=node('label',null,'np-dayplans-check');checkbox.append(notify,node('span','Установить напоминание'));
    const controls=node('div',null,'np-dayplans-row');
    save=button('Добавить план',()=>{});save.type='submit';save.classList.add('primary');
    cancel=button('Отмена',()=>{resetEditor();textStatus('');openButton.focus({preventScroll:true});});controls.append(save,cancel);
    form.append(editorHeading,field('План',title),dates,presets,checkbox,reminderField,reminderHint,controls);
    status=node('p','', 'np-dayplans-status');status.setAttribute('role','status');
    summary=node('p','','np-dayplans-muted');
    rows=node('div');
    carryover=node('details',null,'np-dayplans-carryover');carryover.hidden=true;
    carryLabel=node('summary','Незавершённые планы прошлых дней');
    carryRows=node('div',null,'np-dayplans-carry-rows');carryover.append(carryLabel,carryRows);
    undated=node('details',null,'np-dayplans-carryover np-dayplans-undated');undated.hidden=true;
    undatedLabel=node('summary','Планы без назначенной даты');
    undatedRows=node('div',null,'np-dayplans-carry-rows');undated.append(undatedLabel,undatedRows);
    host.append(heading,nav,week,openButton,form,status,batchTools,undated,carryover,summary,rows);
    resetEditor();drawWeek();updateBatchTools();
  }
  api.hasDraft=()=>sameOwner()&&!!(busy||hasEditorDraft());
  api.openEditor=async function(id,assign=false){
    if(!onTab()||!Number.isSafeInteger(id)||id<1)return false;
    const el=document.getElementById('dayplans-list');if(!el)return false;
    if(el!==host||owner!==uid())mount(el);
    if(!sameOwner()||busy)return false;
    const account=owner,sequence=++editorSeq;
    // Load authoritative data rather than relying on an old task-card cache.
    await refresh();
    if(!sameOwner()||owner!==account||sequence!==editorSeq||!onTab()||busy||loadState!=='ready')return false;
    const item=items.find(r=>r.id===id&&!r.pending_sync);
    if(!item||item.done)return false;
    editItem(item,null,assign||!validPlanDay(item.plan_day));
    return true;
  };
  api.openDate=function(day){
    if(!onTab()||typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;
    const parsed=new Date(day+'T12:00:00+03:00');
    if(!Number.isFinite(parsed.getTime())||dayOf(parsed)!==day)return false;
    const el=document.getElementById('dayplans-list');
    if(!el)return false;
    if(el!==host||owner!==uid())mount(el);
    if(!sameOwner()||busy)return false;
    chooseDay(day);
    return true;
  };
  window.loadDayPlans=function () {
    const el=document.getElementById('dayplans-list');
    if(!el||!onTab())return;
    if(el!==host||owner!==uid())mount(el);
    if(!sameOwner()||busy)return;
    return refresh();
  };
  if(document.getElementById('dayplans-list')){
    const style=node('style');
    style.textContent='#dayplans-list{max-width:850px;margin:auto}#dayplans-list h3{margin:12px 0}.np-dayplans-row,.np-dayplans-actions{display:flex;flex-wrap:wrap;gap:7px;align-items:end}.np-dayplans-row{margin:6px 0}.np-dayplans-field{display:flex;flex-direction:column;gap:5px;flex:1 1 155px;min-width:0;font-size:13px}.np-dayplans-form{display:grid;gap:9px;padding:12px;margin:12px 0;border:1px solid var(--border);border-radius:11px}.np-dayplans-form input:not([type=checkbox]),#dayplans-list input[type=date]{box-sizing:border-box;min-width:0;width:100%;min-height:40px;padding:7px;border:1px solid var(--border);border-radius:8px;color:var(--text);background:var(--secondary);font:inherit}#dayplans-list .np-dayplans-row>input{width:auto;flex:1 1 125px}.np-dayplans-check{display:flex;gap:9px;align-items:center;font-size:14px}.np-dayplans-check input{width:20px;height:20px}.np-dayplans-btn{min-height:38px;padding:7px 10px;border:1px solid var(--border);border-radius:8px;background:var(--secondary);color:var(--text);font:inherit;cursor:pointer}.np-dayplans-btn.primary{background:var(--btn);color:var(--btn-text)}.np-dayplans-card{border:1px solid var(--border);border-radius:10px;padding:11px;margin:7px 0;overflow-wrap:anywhere;display:grid;gap:9px}.np-dayplans-title{display:grid;gap:4px}.np-dayplans-card.completed strong{text-decoration:line-through;opacity:.7}.np-dayplans-muted{font-size:13px;color:var(--hint)}.np-dayplans-status[data-error=true]{color:var(--danger,#d55)}#dayplans-list [hidden]{display:none!important}';
    style.textContent+=`
      #npcore-miniapp body #dayplans-list .np-dayplans-card .np-dayplans-btn{min-height:44px;min-width:0}
      #dayplans-list .np-dayplans-week{box-sizing:border-box;margin:12px 0;padding:10px;border:1px solid var(--border);border-radius:11px;min-width:0}
      #dayplans-list .np-dayplans-week h4{margin:0 0 7px}
      .np-dayplans-week-head{display:grid;grid-template-columns:44px minmax(0,1fr) 44px;align-items:center;text-align:center;gap:4px;margin-bottom:8px}
      .np-dayplans-week-head .np-dayplans-btn{min-height:44px;padding:4px}
      .np-dayplans-week-days{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:3px}
      #npcore-miniapp body #dayplans-list .np-dayplans-week-day{display:grid;justify-items:center;align-content:center;gap:3px;min-width:0;min-height:74px;padding:5px 1px!important;line-height:1.15;overflow:hidden;white-space:nowrap!important;overflow-wrap:normal!important;word-break:normal!important}
      .np-dayplans-week-day>strong{white-space:nowrap;overflow-wrap:normal;word-break:normal;font-variant-numeric:tabular-nums}
      .np-dayplans-week-weekday,.np-dayplans-week-count{white-space:nowrap;font-size:12px;max-width:100%;overflow:hidden;text-overflow:ellipsis}
      .np-dayplans-week-count{display:inline-grid;place-items:center;box-sizing:border-box;min-width:22px;min-height:20px;padding:2px 3px;border-radius:20px;font-variant-numeric:tabular-nums}
      #npcore-miniapp body #dayplans-list .np-dayplans-week-day[data-plan-status=open]{box-shadow:inset 0 0 0 2px #e6ad3b!important}
      #dayplans-list .np-dayplans-week-day[data-plan-status=open] .np-dayplans-week-count{background:#ffcf64;color:#342100;font-weight:800}
      #npcore-miniapp body #dayplans-list .np-dayplans-week-day[data-plan-status=done]{box-shadow:inset 0 0 0 2px #65b77b!important}
      #dayplans-list .np-dayplans-week-day[data-plan-status=done] .np-dayplans-week-count{background:#b8ecc6;color:#153b22;font-weight:800}
      .np-dayplans-week-day[data-plan-status=empty] .np-dayplans-week-count,.np-dayplans-week-day[data-plan-status=unavailable] .np-dayplans-week-count{opacity:.65}
      .np-dayplans-week-day[aria-current=date] strong{text-decoration:underline;text-underline-offset:3px}
      .np-dayplans-week-day[aria-pressed=true]{background:var(--btn);color:var(--btn-text);border-color:var(--btn)}
      .np-dayplans-week-day:focus-visible{outline:2px solid var(--link);outline-offset:2px}
      .np-dayplans-week-summary{margin:9px 0 0;overflow-wrap:anywhere}
      .np-dayplans-week-legend{font-size:11px;margin:6px 0 0;overflow-wrap:anywhere}
      #dayplans-list #np-dayplans-open{width:100%;min-height:44px;margin:6px 0}
      #dayplans-list .np-dayplans-form{scroll-margin-top:96px}
      #dayplans-list .np-dayplans-form h4{margin:0 0 3px}
      #dayplans-list .np-dayplans-date-presets{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px}
      #npcore-miniapp body #dayplans-list .np-dayplans-date-presets button{--np-control-padding:6px 4px;min-width:0;min-height:44px}
      .np-dayplans-reminder-hint{margin:0;color:var(--hint);font-size:13px;border-left:3px solid var(--btn);padding-left:8px;overflow-wrap:anywhere}
      #dayplans-list .np-dayplans-carryover{margin:10px 0;padding:10px;border:1px solid var(--border);border-radius:11px}
      .np-dayplans-carryover>summary{cursor:pointer;min-height:44px;display:list-item;padding:8px 0;box-sizing:border-box;overflow-wrap:anywhere}
      .np-dayplans-carry-card{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:6px;border-top:1px solid var(--border);padding:9px 0}
      .np-dayplans-carry-text{display:grid;gap:5px;min-width:0;overflow-wrap:anywhere}
      .np-dayplans-batch-tools{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:10px 0}
      .np-dayplans-batch-tools button{min-height:44px;min-width:0}
      .np-dayplans-batch-check{display:flex;align-items:center;gap:8px;min-height:44px;cursor:pointer}
      .np-dayplans-batch-check input{width:22px;height:22px;flex-shrink:0;accent-color:var(--btn)}
      #dayplans-list .np-dayplans-carry-card button{min-height:44px;min-width:0}
      @media(max-width:350px){.np-dayplans-carry-card{grid-template-columns:minmax(0,1fr)}}
      @media(max-width:350px){.np-dayplans-week-days{grid-template-columns:repeat(4,minmax(0,1fr))}}
    `;
    document.head.append(style);
    if(onTab())window.loadDayPlans();
  }
})();

/* NPCore Inbox: notes tagged "входящие", with guarded triage and durable note capture. */
(function(){
  'use strict';
  const tag='входящие',api=window.NPInbox={};
  let host,owner='',input,save,refresh,rows,status,queued,summary,items=[],seq=0,busy=false,cached=false,hasSnapshot=false,limit=30,intent=null;
  const uid=()=>{
    const tg=Number(window.Telegram?.WebApp?.initDataUnsafe?.user?.id)||0;
    const android=Number(window.NPCoreAndroidUid)||0;
    return Number.isSafeInteger(tg)&&tg>0&&(!android||android===tg)?String(tg):'';
  };
  const onTab=()=>document.body.dataset.npView==='inbox';
  const own=()=>!!owner&&owner===uid()&&host?.isConnected;
  const node=(name,text,cls)=>{const n=document.createElement(name);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
  const button=(label,fn)=>{const b=node('button',label,'np-inbox-btn');b.type='button';b.addEventListener('click',fn);return b;};
  const valid=item=>item&&Number.isSafeInteger(item.id)&&item.id>0&&typeof item.text==='string'&&
    typeof item._revision==='string'&&/^[a-f0-9]{64}$/.test(item._revision)&&Array.isArray(item.inbox_tags)&&
    item.inbox_tags.length&&item.inbox_tags.every(t=>typeof t==='string'&&t.trim().replace(/^#+/,'').trim().toLocaleLowerCase('ru')===tag);
  function message(value,error=false){if(!own())return;status.textContent=value;status.dataset.error=String(error);}
  function setBusy(value){
    busy=value;if(!own())return;
    input.disabled=save.disabled=refresh.disabled=value;
    for(const b of rows.querySelectorAll('button'))b.disabled=value||b.dataset.inboxBlocked==='true';
  }
  async function request(url,method='GET',body){
    const init={method,credentials:'same-origin',cache:'no-store'};
    if(body!==undefined){init.headers={'Content-Type':'application/json'};init.body=JSON.stringify(body);}
    const r=await fetch(url,init),data=await r.json();
    if(!r.ok||data?.ok!==true)throw Error(data?.error||data?.detail||'Запрос не выполнен');
    return data;
  }
  async function queueState(){
    if(!own())return [];
    try{
      const data=await window.NPWorkspace?.operations?.();
      return Array.isArray(data)?data:[];
    }catch(_){return [];}
  }
  function tagMatches(tags){return Array.isArray(tags)&&tags.some(t=>typeof t==='string'&&t.trim().replace(/^#+/,'').trim().toLocaleLowerCase('ru')===tag);}
  function draw(ops=[]){
    if(!own())return;
    const pending=ops.filter(op=>op.path==='/api/notes'&&(!op.method||op.method==='POST')&&tagMatches(op.body?.tags));
    const pendingIds=new Set(ops.filter(op=>/^\/api\/notes\/\d+$/.test(op.path||'')).map(op=>Number(op.path.split('/').pop())));
    queued.textContent=pending.length?'В очереди отправки: '+pending.length+' · проверь «Мои черновики», если требуется действие.':'';
    summary.textContent=hasSnapshot?'Неразобранных записей: '+items.length+(cached?' · сохранённая копия':''):'Входящие не загружены';
    const badge=document.getElementById('inbox-count');if(badge&&!cached)badge.textContent=items.length?String(items.length):'';
    rows.replaceChildren();
    if(!items.length){rows.append(node('p',!hasSnapshot?'Не удалось получить записи. Попробуй обновить.':cached?'В сохранённой копии записей нет.':'Пока нет входящих. Запиши любую мысль выше.','np-inbox-muted'));return;}
    const account=owner,mounted=host;
    for(const item of items.slice(0,limit)){
      const card=node('article',null,'np-inbox-card'),text=node('p',item.text||'Запись с вложениями','np-inbox-text');
      const detail=node('small',String(item.created_at||'')+(item.attachment_count?' · Вложений: '+item.attachment_count:''),'np-inbox-muted');
      const blocked=cached||pendingIds.has(item.id)||!valid(item);
      const keep=button('Оставить заметкой',()=>{if(own()&&owner===account&&host===mounted&&keep.isConnected&&!blocked)void resolve(item);});
      const convert=button('Перенести…',()=>{if(own()&&owner===account&&host===mounted&&convert.isConnected&&!blocked)void transfer(item);});
      for(const b of [keep,convert]){b.dataset.inboxBlocked=String(blocked);b.disabled=busy||blocked;}
      convert.classList.add('primary');
      const actions=node('div',null,'np-inbox-actions');actions.append(convert,keep);
      card.append(text,detail,actions);
      if(blocked)card.append(node('small',cached?'Для разбора обнови при подключении к сети':'Запись ждёт синхронизации или версии','np-inbox-muted'));
      rows.append(card);
    }
    if(items.length>limit){const more=button('Показать ещё',()=>{if(own()&&!busy){limit+=30;draw(ops);}});rows.append(more);}
  }
  async function load(force=false){
    if(!onTab())return;
    const el=document.getElementById('inbox-list');if(!el)return;
    if(el!==host||owner!==uid())mount(el);
    if(!own()||busy&&!force)return;
    if(!force&&window.NPWorkspace?.deferRender?.('inbox'))return;
    const account=owner,mounted=host,run=++seq;let offline=false;
    const alive=()=>own()&&account===owner&&mounted===host&&run===seq&&onTab();
    try{
      const data=window.NPWorkspace?.readJson?
        await window.NPWorkspace.readJson('/api/inbox',{cache:'no-store'},()=>{offline=true;}):await request('/api/inbox');
      const ops=await queueState();
      if(!alive())return;
      if(!data||data.ok!==true||!Array.isArray(data.items))throw Error('Неверный ответ сервера');
      items=data.items.filter(valid);cached=offline;hasSnapshot=true;draw(ops);
    }catch(error){
      if(!alive())return;
      const ops=await queueState();if(!alive())return;
      cached=true;draw(ops);
      message(error.message||'Не удалось загрузить входящие',true);
      window.NPWorkspace?.refreshFailed?.();
    }
  }
  async function capture(event){
    event?.preventDefault();
    if(!own()||!onTab()||busy)return;
    const text=input.value.trim();if(!text){message('Напиши мысль или задачу',true);input.focus();return;}
    const account=owner,mounted=host;let saved=false;setBusy(true);message('Сохраняю…');
    try{
      let result;
      if(window.NPWorkspace?.canQueue&&window.NPWorkspace.canQueue('/api/notes',{text,tags:[tag]})){
        result=await request('/api/notes','POST',{text,tags:[tag]});
      }else{
        if(intent?.text!==text){const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);intent={text,id:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')};}
        result=await request('/api/workspace/create','POST',{path:'/api/notes',body:{text,tags:[tag]},request_id:intent.id});
      }
      if(!own()||account!==owner||mounted!==host)return;
      input.value='';intent=null;window.NPWorkspace?.clearContext?.('inbox-list');
      message(result.queued?'Сохранено на устройстве · ждёт отправки':'Добавлено во входящие');
      saved=true;await load(true);
    }catch(error){if(own()&&account===owner&&mounted===host)message(error.message||'Сохранение не подтверждено; текст остался в форме',true);}
    finally{if(own()&&account===owner&&mounted===host){setBusy(false);if(saved&&onTab())input.focus({preventScroll:true});}}
  }
  async function resolve(item){
    if(!own()||!onTab()||busy||cached||!valid(item))return;
    const account=owner,mounted=host;setBusy(true);message('Убираю из входящих…');
    try{
      await request('/api/records/bulk','POST',{type:'note',ids:[item.id],expected:[{id:item.id,revision:item._revision}],action:'note_tags_remove',value:tag});
      if(!own()||account!==owner||mounted!==host)return;
      message('Заметка сохранена в обычных заметках; тег «входящие» снят.');
    }catch(error){if(own()&&account===owner&&mounted===host)message(error.message||'Не удалось разобрать запись',true);}
    finally{if(own()&&account===owner&&mounted===host){await load(true);if(own()&&account===owner&&mounted===host)setBusy(false);}}
  }
  async function transfer(item){
    if(!own()||!onTab()||busy||cached||!valid(item))return;
    const account=owner,mounted=host;setBusy(true);
    try{
      const data=await request('/api/inbox');
      if(!own()||account!==owner||mounted!==host||!onTab())return;
      const latest=Array.isArray(data.items)?data.items.find(r=>r.id===item.id):null;
      if(!valid(latest)||latest._revision!==item._revision){message('Запись изменилась. Проверь актуальный текст перед переносом.',true);await load(true);return;}
      if(typeof window.convertRecord!=='function')throw Error('Перенос пока не загрузился');
      window.convertRecord('note',item.id,{expectedRevision:item._revision});
    }catch(error){if(own()&&account===owner&&mounted===host)message(error.message||'Не удалось открыть перенос',true);}
    finally{if(own()&&account===owner&&mounted===host)setBusy(false);}
  }
  function mount(el){
    host=el;owner=uid();seq++;busy=false;cached=false;hasSnapshot=false;items=[];limit=30;intent=null;el.replaceChildren();if(!owner)return;
    const heading=node('h3','📥 Входящие');
    const intro=node('p','Записывай всё, что пришло в голову. Потом оставь заметкой или перенеси в задачу, напоминание или план.','np-inbox-muted');
    const form=node('form',null,'np-inbox-form');form.addEventListener('submit',capture);
    input=node('textarea');input.id='inbox-text';input.rows=3;input.maxLength=20000;input.required=true;
    input.placeholder='Записать мысль…';input.setAttribute('aria-label','Новая входящая запись');
    save=button('Сохранить во входящие',()=>{});save.type='submit';save.classList.add('primary');form.append(input,save);
    status=node('p','','np-inbox-status');status.setAttribute('role','status');
    queued=node('p','','np-inbox-muted');queued.setAttribute('role','status');
    const header=node('div',null,'np-inbox-head');summary=node('strong','Загрузка…');
    refresh=button('Обновить',()=>{message('');void load();});header.append(summary,refresh);
    rows=node('div',null,'np-inbox-rows');
    el.append(heading,intro,form,status,queued,header,rows);
  }
  window.loadInbox=load;
  api.focus=function(){if(!onTab())return false;if(!own())void load();if(own()&&!busy){input.focus({preventScroll:true});return true;}return false;};
  const style=node('style');
  style.textContent=`
    #inbox-list{max-width:850px;margin:auto}#inbox-list h3{margin:12px 0}
    .np-inbox-muted{font-size:13px;color:var(--hint);overflow-wrap:anywhere}
    .np-inbox-form{display:grid;gap:8px;margin:12px 0}
    #inbox-text{width:100%;min-height:84px;box-sizing:border-box;padding:10px;border:1px solid var(--border);border-radius:10px;color:var(--text);background:var(--secondary);font:inherit;resize:vertical}
    #inbox-list .np-inbox-btn{min-height:44px;min-width:0;white-space:normal;overflow-wrap:anywhere}
    .np-inbox-btn.primary{background:var(--btn);color:var(--btn-text)}
    .np-inbox-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:10px 0}
    .np-inbox-card{padding:10px;border:1px solid var(--border);border-radius:11px;margin:8px 0;min-width:0}
    .np-inbox-text{white-space:pre-wrap;overflow-wrap:anywhere;margin:0 0 8px}
    .np-inbox-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;margin:9px 0 0}
    .np-inbox-status{font-size:13px;overflow-wrap:anywhere}.np-inbox-status[data-error=true]{color:var(--danger,#d55)}
    .np-inbox-status:empty,.np-inbox-muted:empty{display:none}
    #inbox-list [hidden]{display:none!important}
  `;
  document.head.append(style);
  if(onTab())void load();
})();

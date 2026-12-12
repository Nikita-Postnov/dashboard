(() => {
  'use strict';
  const uid=window.NPCoreAndroidUid;
  if(!Number.isSafeInteger(uid)||uid<=0)return;
  const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  const action=(label,fn)=>{const b=el('button',label);b.type='button';b.addEventListener('click',fn);return b;};
  const owned=()=>window.NPCoreAndroidUid===uid;
  const prefix='personal_v2:'+uid+':assistant_rules_v1';
  const defaults=()=>({overdue:true,priority:true,reminders_due:true,keyword:'',keyword_kind:'todo'});
  function preferences(){
    if(!owned())return defaults();
    try{
      const data=JSON.parse(localStorage.getItem(prefix)||'{}');
      const p=defaults();
      for(const k of ['overdue','priority','reminders_due'])if(typeof data[k]==='boolean')p[k]=data[k];
      if(typeof data.keyword==='string'&&data.keyword.length<=80)p.keyword=data.keyword.trim();
      if(['todo','note','reminder'].includes(data.keyword_kind))p.keyword_kind=data.keyword_kind;
      return p;
    }catch(_){return defaults();}
  }
  function save(p){
    if(!owned())return false;
    try{localStorage.setItem(prefix,JSON.stringify(p));return true;}catch(_){return false;}
  }
  window.NPCoreAutomationMatch=message=>{
    if(!owned()||!message||message.out!==false||typeof message.text!=='string')return null;
    const p=preferences();
    return p.keyword&&message.text.toLocaleLowerCase('ru').includes(p.keyword.toLocaleLowerCase('ru'))?p.keyword_kind:null;
  };
  const style=el('style');style.textContent=
    '#np-assistant-dialog{position:fixed;inset:0;width:100%;height:100%;height:100dvh;max-width:none;max-height:none;box-sizing:border-box;margin:0;padding:0;border:0;border-radius:0;background:var(--card-bg,#17212b);color:var(--text-color,#edf5fa);overflow:auto;font:15px/1.5 system-ui,sans-serif;overscroll-behavior:contain;color-scheme:light dark}'
    +'#np-assistant-dialog[open]{display:block}#np-assistant-dialog [hidden]{display:none!important}'
    +'#np-assistant-dialog .na-header{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:8px;padding:12px 14px;background:var(--card-bg,#17212b);border-bottom:1px solid color-mix(in srgb,currentColor 16%,transparent)}'
    +'#np-assistant-dialog .na-heading{flex:1;min-width:0;margin:0;font-size:19px;line-height:1.3;overflow-wrap:anywhere}#np-assistant-dialog .na-main{max-width:680px;margin:auto;padding:14px 14px max(24px,env(safe-area-inset-bottom))}'
    +'#np-assistant-dialog .na-page{display:grid;gap:12px}#np-assistant-dialog h3{margin:0;font-size:17px}#np-assistant-dialog p{margin:0;overflow-wrap:anywhere}'
    +'#np-assistant-dialog section,#np-assistant-dialog .na-card{display:grid;gap:10px;padding:14px;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:16px;background:color-mix(in srgb,currentColor 4%,transparent);min-width:0}'
    +'#np-assistant-dialog section section{margin:0;background:transparent}#np-assistant-dialog .na-muted{font-size:13px;opacity:.78}#np-assistant-dialog .na-status{font-size:13px;min-height:1.4em;margin-bottom:12px;overflow-wrap:anywhere}'
    +'#np-assistant-dialog textarea,#np-assistant-dialog input[type=text],#np-assistant-dialog input[type=time],#np-assistant-dialog select{width:100%;min-width:0;box-sizing:border-box;font:inherit;color:inherit;background:var(--card-bg,#17212b);padding:11px;border:1px solid color-mix(in srgb,currentColor 30%,transparent);border-radius:12px}'
    +'#np-assistant-dialog textarea{resize:vertical;min-height:84px;max-height:300px}#np-assistant-dialog label{display:flex;align-items:center;gap:10px;min-height:44px;overflow-wrap:anywhere}#np-assistant-dialog input[type=checkbox]{width:22px;height:22px;flex:none;accent-color:#438bcc}'
    +'#np-assistant-dialog button{appearance:none;min-height:46px;font:inherit;color:inherit;white-space:normal;overflow-wrap:anywhere;border:1px solid color-mix(in srgb,currentColor 20%,transparent);background:color-mix(in srgb,currentColor 7%,transparent);border-radius:12px;padding:10px 12px;cursor:pointer;touch-action:manipulation}'
    +'#np-assistant-dialog button:disabled{opacity:.5;cursor:default}#np-assistant-dialog button:focus-visible,#np-assistant-dialog input:focus-visible,#np-assistant-dialog textarea:focus-visible,#np-assistant-dialog select:focus-visible{outline:2px solid #438bcc;outline-offset:2px}'
    +'#np-assistant-dialog .na-primary{background:#2867a0;color:white;border-color:#2867a0;font-weight:600}#np-assistant-dialog .na-menu{display:grid;gap:9px}#np-assistant-dialog .na-menu button{text-align:left;display:grid;gap:3px;padding:14px}#np-assistant-dialog .na-menu button span{font-size:13px;font-weight:400;opacity:.82}'
    +'#np-assistant-dialog .na-actions{display:flex;gap:8px;flex-wrap:wrap}#np-assistant-dialog .na-actions button{flex:1 1 130px}#np-assistant-dialog .na-answer{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;margin:0;font:inherit;max-height:none}'
    +'#np-assistant-dialog details{display:grid;gap:8px}#np-assistant-dialog details summary{cursor:pointer;min-height:44px;padding:10px 0;box-sizing:border-box;font-weight:600}#np-assistant-dialog details[open]>*:not(summary){margin-top:8px}'
    +'#np-assistant-dialog .na-overview,#np-assistant-dialog .na-suggestions,#np-assistant-dialog .na-journal,#np-assistant-dialog .na-schedules{display:grid;gap:10px}#np-assistant-dialog .na-suggestions>div,#np-assistant-dialog .na-journal>div{border-top:1px solid color-mix(in srgb,currentColor 14%,transparent);padding-top:10px}'
    +'#np-android-assistant-entry{width:calc(100% - 16px);margin:4px 8px;min-height:46px}';
  document.head.append(style);
  const dialog=el('dialog');dialog.id='np-assistant-dialog';
  const entry=action('NPCore AI · Помощник и правила',()=>open());
  entry.id='np-android-assistant-entry';
  const anchor=document.getElementById('np-android-telegram-entry')||document.querySelector('.tabs');
  if(anchor)anchor.after(entry);else document.body.prepend(entry);
  document.body.append(dialog);
  let generation=0,controller=null;
  const stop=()=>{generation++;controller?.abort();controller=null;};
  const active=g=>owned()&&dialog.open&&!document.hidden&&generation===g;
  function reset(){
    stop();dialog._naBack=null;dialog.replaceChildren();
  }
  dialog.addEventListener('close',reset);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden&&dialog.open)dialog.close();
  });
  async function rpc(path,body,signal){
    const r=await fetch('/api/android/assistant/'+path,{method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
    if(!r.ok)throw Error(r.status===401||r.status===403?'Подключи NPCore заново.':r.status===409?'Настройки изменились на другом устройстве. Загрузи их заново.':r.status===422?'Проверь или сократи передаваемый текст.':'Сервис временно недоступен.');
    return r.json();
  }
  function open(message){
    if(!owned()||document.hidden||dialog.open||document.querySelector('dialog[open],.modal-overlay.show,.workspace-sheet,#workspace-sheet,#records-sheet,#attach-lightbox'))return false;
    reset();const g=generation,p=preferences();
    const status=el('p');status.setAttribute('role','status');
    status.className='na-status';
    const header=el('header',undefined,'na-header'),heading=el('h2','NPCore AI','na-heading');
    const back=action('← Назад',()=>show('home')),close=action('Закрыть',()=>dialog.close());
    back.setAttribute('aria-label','Назад к меню');header.append(back,heading,close);
    const main=el('main',undefined,'na-main');main.append(status);
    dialog.append(header,main);
    const pages={},titles={home:'NPCore AI',summary:'Моя сводка',ask:'Помощник',rules:'Мои правила',schedule:'Расписание',journal:'Журнал',help:'Справка'};
    let currentPage='home';
    function page(key){const n=el('div',undefined,'na-page');n.dataset.page=key;n.hidden=true;pages[key]=n;main.append(n);return n;}
    const home=page('home'),summaryPage=page('summary'),askPage=page('ask'),rulesPage=page('rules'),schedulePage=page('schedule'),journalPage=page('journal'),helpPage=page('help');
    function show(key){
      if(!pages[key]||!active(g))return;
      currentPage=key;for(const [name,node] of Object.entries(pages))node.hidden=name!==key;
      heading.textContent=titles[key];back.hidden=key==='home';status.textContent=key==='schedule'&&scheduleDirty?'Изменения не сохранены.':'';dialog.scrollTop=0;
      if((key==='schedule'||key==='journal')&&!fields&&!scheduleBusy)void scheduleRequest(false);
    }
    function menuButton(label,description,key,primary=false){
      const b=action(label,()=>show(key));b.append(el('span',description));if(primary)b.classList.add('na-primary');return b;
    }
    const menu=el('div',undefined,'na-menu');
    const greeting=el('section');greeting.append(el('h3','Чем помочь?'),el('p','Выбери действие. Сводка и правила работают без передачи данных ИИ.','na-muted'));
    menu.append(menuButton('💬 Спросить помощника','Задать вопрос и получить ответ','ask',true),menuButton('📊 Моя сводка','Задачи, сроки и напоминания','summary'),menuButton('📋 Мои правила','Настроить подсказки и правило чата','rules'),menuButton('🕒 Расписание','Ежедневные и еженедельные проверки','schedule'),menuButton('🗂 Журнал','Результаты выполненных проверок','journal'),menuButton('❔ Справка','Что происходит с данными и как работают правила','help'));
    home.append(greeting,menu);
    const local=el('section');local.append(el('h3','Что показать в сводке'));
    const rulePanel=el('section');rulePanel.append(el('h3','Подсказки в сводке'));
    const chatRule=el('section');chatRule.append(el('h3','Правило входящего сообщения'));
    function check(host,label,value,onChange){
      const l=el('label'),b=el('input');b.type='checkbox';b.checked=value;b.addEventListener('change',onChange||(()=>{}));l.append(b,document.createTextNode(label));host.append(l);return b;
    }
    const selected={tasks:check(local,'Задачи',true,invalidate),reminders:check(local,'Напоминания',true,invalidate),notes:check(local,'Последние заметки',false,invalidate)};
    const include=check(local,'Включить примеры текста в AI-контекст',false,invalidate);
    const rules={overdue:check(rulePanel,'Показывать просроченные задачи',p.overdue,()=>saveRules(false)),priority:check(rulePanel,'Показывать важные задачи',p.priority,()=>saveRules(false)),reminders_due:check(rulePanel,'Показывать напоминания до конца дня',p.reminders_due,()=>saveRules(false))};
    const keyword=el('input');keyword.type='text';keyword.maxLength=80;keyword.placeholder='Например: сделать до';keyword.value=p.keyword;
    const target=el('select');for(const [v,t] of [['todo','Предложить задачу'],['note','Предложить заметку'],['reminder','Предложить напоминание']]){const opt=el('option',t);opt.value=v;target.append(opt);}target.value=p.keyword_kind;
    const keywordLabel=el('label','Если сообщение содержит фразу');keyword.id='na-keyword';keywordLabel.htmlFor=keyword.id;
    const targetLabel=el('label','Предложить действие');target.id='na-target';targetLabel.htmlFor=target.id;
    const ruleState=el('p',undefined,'na-muted');
    function updateRuleState(){ruleState.textContent=keyword.value.trim()?'Правило настроено: «'+keyword.value.trim()+'»':'Правило выключено: фраза не задана.';}
    chatRule.append(el('p','Входящие сообщения в открытом чате. Ничего не создаётся автоматически. Фраза хранится только на этом устройстве.','na-muted'),ruleState,keywordLabel,keyword,targetLabel,target);
    const saveButton=action('Сохранить правило чата',()=>{if(saveRules()){updateRuleState();status.textContent='Правило сохранено и применяется при следующем открытии чата.';}});
    saveButton.classList.add('na-primary');
    const clearButton=action('Отключить правило',()=>{keyword.value='';if(saveRules()){updateRuleState();status.textContent='Правило отключено.';}});
    const ruleActions=el('div',undefined,'na-actions');ruleActions.append(saveButton,clearButton);chatRule.append(ruleActions);updateRuleState();
    const scheduleLink=action('Настроить правила по расписанию',()=>show('schedule'));rulesPage.append(rulePanel,chatRule,scheduleLink);
    function saveRules(includeChat=true){
      invalidate();const existing=preferences();
      const value={overdue:rules.overdue.checked,priority:rules.priority.checked,reminders_due:rules.reminders_due.checked,keyword:includeChat?keyword.value.trim():existing.keyword,keyword_kind:includeChat?target.value:existing.keyword_kind};
      if(!save(value)){status.textContent='Настройки устройства не сохранены.';return false;}
      if(currentPage==='rules')status.textContent='Настройки устройства сохранены.';return true;
    }
    const overview=el('div',undefined,'na-overview'), suggestions=el('div',undefined,'na-suggestions');
    const context=el('textarea');context.rows=5;context.maxLength=5200;context.placeholder='Контекст, который можно проверить и отредактировать';
    const question=el('textarea');question.rows=3;question.maxLength=1200;question.placeholder='Что мне нужно сделать сегодня?';
    const answer=el('div',undefined,'na-answer');const model=el('small',undefined,'na-muted');
    const answerPanel=el('section');answerPanel.hidden=true;
    let busy=false,revision=0;
    const consent=el('input');consent.type='checkbox';
    function invalidate(){revision++;consent.checked=false;status.textContent='Настройки изменились. Обнови сводку или проверь контекст перед отправкой.';answer.textContent='';model.textContent='';answerPanel.hidden=true;overview.replaceChildren();suggestions.replaceChildren();}
    async function refresh(){
      if(busy||!active(g))return;
      invalidate();context.value='';const current=revision;busy=true;const request=new AbortController();controller=request;status.textContent='Получение локальной сводки…';
      try{
        const result=await rpc('context',{sections:Object.keys(selected).filter(k=>selected[k].checked),
          rules:Object.fromEntries(Object.keys(rules).map(k=>[k,rules[k].checked])),include_text:include.checked},request.signal);
        if(!active(g)||current!==revision)return;
        const c=result.counts||{};
        if(c.tasks)overview.append(el('p','Задачи: '+c.tasks.open+' открыто · '+c.tasks.overdue+' просрочено · '+c.tasks.high_priority+' важных'));
        if(c.reminders)overview.append(el('p','Напоминания: '+c.reminders.due_before_end_of_day+' до конца дня (МСК)'));
        if(c.notes)overview.append(el('p','Последние заметки: '+c.notes.returned_recent));
        for(const row of (result.suggestions||[]).slice(0,24)){
          const item=el('div');item.append(el('strong',String(row.label||'')),el('p',String(row.text||'')));
          suggestions.append(item);
        }
        context.value=String(result.context||'').slice(0,5200);
        status.textContent=result.limited?'Сводка готова. Текстовые примеры ограничены по объёму.':'Сводка готова.';
      }catch(e){if(active(g))status.textContent=e.message||'Нет связи.';}
      finally{busy=false;if(controller===request)controller=null;}
    }
    const refreshButton=action('Обновить локальную сводку',refresh);refreshButton.classList.add('na-primary');
    local.append(refreshButton);const summaryCard=el('section');summaryCard.append(el('h3','Результаты'),overview,suggestions);summaryPage.append(local,summaryCard,action('Спросить AI по сводке',()=>show('ask')));
    const ai=el('section');ai.append(el('h3','Задай вопрос'),question);
    const examples=el('div',undefined,'na-actions');for(const example of ['Что мне нужно сделать сегодня?','Что сделать в первую очередь?','Помоги составить план дня.'])examples.append(action(example,()=>{question.value=example;question.dispatchEvent(new Event('input'));question.focus();}));ai.append(examples);
    const contextDetails=el('details');contextDetails.append(el('summary','Контекст для AI · проверить перед отправкой'),el('p','Можно удалить или изменить любой текст.','na-muted'),context,action('Обновить контекст из сводки',refresh));ai.append(contextDetails);
    const confirmLabel=el('label');confirmLabel.append(consent,document.createTextNode('Разрешаю передачу вопроса и показанного контекста Groq / OpenRouter, включая возможную обработку резервной моделью.'));
    contextDetails.append(confirmLabel);contextDetails.open=true;
    for(const input of [question,context])input.addEventListener('input',()=>{revision++;consent.checked=false;answer.textContent='';model.textContent='';answerPanel.hidden=true;});
    const send=action('Отправить AI',async()=>{
      if(busy||!active(g))return;
      if(!question.value.trim()||!consent.checked){status.textContent='Введи вопрос и подтверди передачу.';contextDetails.open=true;return;}
      if(context.value.length>5200||question.value.length>1200){status.textContent='Сократи передаваемый текст.';return;}
      const payload={question:question.value,context:context.value,confirm_external:true};
      const current=revision;consent.checked=false;busy=true;send.disabled=true;const request=new AbortController();controller=request;status.textContent='Запрос к AI…';answer.textContent='';model.textContent='';answerPanel.hidden=true;
      try{
        const result=await rpc('ask',payload,request.signal);
        if(!active(g)||current!==revision)return;
        answer.textContent=String(result.text||'');model.textContent=String(result.model||'');answerPanel.hidden=false;status.textContent='Ответ получен. Записи не изменены.';
      }catch(e){if(active(g))status.textContent=e.message||'ИИ недоступен.';}
      finally{busy=false;send.disabled=false;if(controller===request)controller=null;}
    });
    function draft(kind){
      if(busy||!active(g)||!answer.textContent||!window.NPCoreNativeQuick)return;
      const text=answer.textContent.slice(0,12000);
      dialog.addEventListener('close',()=>{const q=window.NPCoreNativeQuick;
        if(!q.begin({mode:kind,text,files:[]})||!q.finish()){if(typeof toast==='function')toast('Не удалось открыть форму NPCore.');}
      },{once:true});
      dialog.close();
    }
    send.classList.add('na-primary');ai.append(send);
    const draftActions=el('div',undefined,'na-actions');draftActions.append(action('Ответ в черновик заметки',()=>draft('note')),action('Ответ в черновик задачи',()=>draft('todo')),action('Ответ в черновик напоминания',()=>draft('reminder')));
    answerPanel.append(el('h3','Ответ помощника'),answer,model,el('p','Сохранение только после проверки черновика.','na-muted'),draftActions);askPage.append(ai,answerPanel);
    const schedule=el('section');schedule.append(el('h3','Автоматизация по расписанию'),el('p','Работает на сервере независимо от телефона. Время — московское (МСК).','na-muted'));
    const scheduleContent=el('div',undefined,'na-schedules'),journal=el('div',undefined,'na-journal');
    let scheduleVersion=null,fields=null,scheduleBusy=false,scheduleController=null,scheduleDirty=false;
    function markScheduleDirty(){scheduleDirty=true;status.textContent='Изменения не сохранены. Нажми «Сохранить расписание».';}
    dialog.addEventListener('close',()=>scheduleController?.abort(),{once:true});
    function renderSchedule(data){
      scheduleVersion=data.version;scheduleDirty=false;
      scheduleContent.replaceChildren();journal.replaceChildren();fields={};
      const titles={daily:'Ежедневная сводка',weekly:'Еженедельная сводка на ближайшие 7 дней',overdue:'Проверка просроченных задач'};
      for(const kind of Object.keys(titles)){
        const row=data.rules?.[kind];if(!row)continue;
        const panel=el('section');const enabled=check(panel,titles[kind],row.enabled===true);
        const label=el('label','Время (МСК)');const time=el('input');time.type='time';time.value=row.time;label.append(time);panel.append(label);
        let weekday=null;
        if(kind==='weekly'){
          weekday=el('select');
          for(const [i,name] of ['Понедельник','Вторник','Среда','Четверг','Пятница','Суббота','Воскресенье'].entries()){
            const option=el('option',name);option.value=String(i);weekday.append(option);
          }
          weekday.value=String(row.weekday);panel.append(weekday);
        }
        for(const control of [enabled,time,weekday])if(control)control.addEventListener('change',markScheduleDirty);
        fields[kind]={enabled,time,weekday};scheduleContent.append(panel);
      }
      for(const event of (data.events||[]).slice(0,60)){
        const box=el('div'),count=event.counts||{};
        box.append(el('strong',(titles[event.kind]||'Проверка')+' · '+String(event.slot||'')),
          el('p','Просрочено: '+String(count.overdue??'—')+(event.kind==='overdue'?'':' · Открыто: '+String(count.open??'—')+' · Важных: '+String(count.high_priority??'—')+' · Сроки: '+String(count.task_deadlines??'—')+' · Напоминания: '+String(count.reminders_due??'—'))));
        journal.append(box);
      }
      if(!journal.childElementCount)journal.append(el('p','В журнале ещё нет выполненных правил.'));
    }
    async function scheduleRequest(saveSettings){
      if(scheduleBusy||!active(g))return;
      if(!saveSettings&&scheduleDirty){status.textContent='Сначала сохрани изменения расписания.';return;}
      let payload={op:'get'};
      if(saveSettings){
        if(!fields||!Number.isSafeInteger(scheduleVersion))return;
        const config={};
        for(const [kind,f] of Object.entries(fields)){
          if(!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(f.time.value)){status.textContent='Укажи корректное время.';return;}
          config[kind]={enabled:f.enabled.checked,time:f.time.value,...(f.weekday?{weekday:Number(f.weekday.value)}:{})};
        }
        payload={op:'save',version:scheduleVersion,rules:config};
      }
      scheduleBusy=true;saveSchedule.disabled=true;loadSchedule.disabled=true;const request=new AbortController();scheduleController=request;status.textContent=saveSettings?'Сохранение расписания…':'Загрузка расписания…';
      try{
        const result=await rpc('automation',payload,request.signal);
        if(!active(g))return;
        renderSchedule(result);status.textContent=saveSettings?'Расписание сохранено.':'Расписание загружено.';
      }catch(e){if(active(g))status.textContent=e.message||'Расписание недоступно.';}
      finally{scheduleBusy=false;saveSchedule.disabled=!fields;loadSchedule.disabled=false;if(scheduleController===request)scheduleController=null;}
    }
    const loadSchedule=action('Загрузить расписание и журнал',()=>scheduleRequest(false)),saveSchedule=action('Сохранить расписание',()=>scheduleRequest(true));saveSchedule.classList.add('na-primary');saveSchedule.disabled=true;
    schedule.append(scheduleContent,saveSchedule,loadSchedule);schedulePage.append(schedule);
    const journalCard=el('section');journalCard.append(el('h3','История проверок'),el('p','Только счётчики, без текста личных записей.','na-muted'),journal,action('Обновить журнал',()=>scheduleRequest(false)));journalPage.append(journalCard);
    const help=el('section');help.append(el('h3','Как это работает'),el('p','Сводка и локальные правила работают без внешнего AI. Правило чата предлагает действие по фразе, но не создаёт записи автоматически.'),el('p','AI получает только вопрос и контекст после явного согласия. Можно отредактировать контекст или удалить его целиком.'),el('p','Расписание выполняется на VPS, время МСК. Если сервер выключен весь день, пропущенная сводка не восстанавливается.'));helpPage.append(help);
    dialog.showModal();
    if(typeof message==='string'&&message){
      question.value='Разбери сообщение и предложи дальнейшие действия.';
      context.value=message.slice(0,5200);show('ask');contextDetails.open=true;status.textContent='Выбранное сообщение. Проверь текст перед отправкой.';
    }else{show('home');void refresh();}
    dialog._naBack=()=>{if(currentPage!=='home'){show('home');return true;}dialog.close();return true;};
    return true;
  }
  window.NPCoreAssistantOpenMessage=text=>typeof text==='string'&&open(text);
  window.NPCoreAssistantBack=()=>{if(!dialog.open)return false;return dialog._naBack?dialog._naBack():(dialog.close(),true);};
})();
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
    '#np-assistant-dialog{position:fixed;inset:0;width:100%;height:100%;height:100dvh;max-width:none;max-height:none;box-sizing:border-box;margin:0;padding:16px;border:0;border-radius:0;background:var(--card-bg,#17212b);color:var(--text-color,#edf5fa);overflow:auto;font:15px/1.5 system-ui,sans-serif}'
    +'#np-assistant-dialog[open]{display:block}#np-assistant-dialog section{display:grid;gap:8px;margin:12px 0;padding:12px;border:1px solid currentColor;border-radius:12px}'
    +'#np-assistant-dialog textarea,#np-assistant-dialog input[type=text],#np-assistant-dialog select{width:100%;box-sizing:border-box;font:inherit;color:inherit;background:transparent;padding:8px;border:1px solid currentColor;border-radius:8px}'
    +'#np-assistant-dialog label{display:flex;align-items:center;gap:8px;min-height:36px}#np-assistant-dialog input[type=checkbox]{width:20px;height:20px;flex:none}'
    +'#np-assistant-dialog button{min-height:42px;font:inherit;white-space:normal}#np-assistant-dialog pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:300px;overflow:auto}'
    +'#np-android-assistant-entry{width:calc(100% - 16px);margin:4px 8px;min-height:42px}';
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
    stop();dialog.replaceChildren();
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
    const header=el('div');header.append(el('h2','NPCore AI'),action('Закрыть',()=>dialog.close()));
    dialog.append(header,el('p','Локальная сводка работает без ИИ. Внешним провайдерам передаётся только текст, который ты явно подтверждаешь.'),status);
    const local=el('section');local.append(el('strong','Данные и правила'));
    function check(host,label,value,onChange){
      const l=el('label'),b=el('input');b.type='checkbox';b.checked=value;b.addEventListener('change',onChange||(()=>{}));l.append(b,document.createTextNode(label));host.append(l);return b;
    }
    const selected={tasks:check(local,'Задачи',true,invalidate),reminders:check(local,'Напоминания',true,invalidate),notes:check(local,'Последние заметки',false,invalidate)};
    const include=check(local,'Включить примеры текста в AI-контекст',false,invalidate);
    const rules={overdue:check(local,'Показывать просроченные задачи',p.overdue,saveRules),priority:check(local,'Показывать важные задачи',p.priority,saveRules),reminders_due:check(local,'Показывать напоминания до конца дня',p.reminders_due,saveRules)};
    const keyword=el('input');keyword.type='text';keyword.maxLength=80;keyword.placeholder='Например: сделать до';keyword.value=p.keyword;
    const target=el('select');for(const [v,t] of [['todo','Предложить задачу'],['note','Предложить заметку'],['reminder','Предложить напоминание']]){const opt=el('option',t);opt.value=v;target.append(opt);}target.value=p.keyword_kind;
    local.append(el('p','Правило для входящих сообщений в открытом чате. Фраза хранится только в настройках этого устройства. Ничего не создаётся автоматически.'),keyword,target);
    const saveButton=action('Сохранить правило чата',()=>{saveRules();status.textContent='Правило применяется при следующем открытии чата.';});
    local.append(saveButton);
    function saveRules(){
      invalidate();
      const value={overdue:rules.overdue.checked,priority:rules.priority.checked,reminders_due:rules.reminders_due.checked,keyword:keyword.value.trim(),keyword_kind:target.value};
      if(!save(value))status.textContent='Настройки устройства не сохранены.';
    }
    const overview=el('div'), suggestions=el('div');
    const context=el('textarea');context.rows=8;context.maxLength=5200;context.placeholder='Контекст, который можно проверить и отредактировать';
    const question=el('textarea');question.rows=3;question.maxLength=1200;question.placeholder='Что мне нужно сделать сегодня?';
    const answer=el('pre');const model=el('small');
    let busy=false,revision=0;
    const consent=el('input');consent.type='checkbox';
    function invalidate(){revision++;consent.checked=false;status.textContent='Настройки изменились. Обнови сводку или проверь прежний контекст перед отправкой.';answer.textContent='';model.textContent='';overview.replaceChildren();suggestions.replaceChildren();}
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
    local.append(action('Обновить локальную сводку',refresh),overview,suggestions);
    const ai=el('section');ai.append(el('strong','Запрос к AI'),question,el('p','Передаваемый контекст (можно удалить или изменить):'),context);
    const confirmLabel=el('label');confirmLabel.append(consent,document.createTextNode('Разрешаю передачу вопроса и показанного контекста Groq / OpenRouter, включая возможную обработку резервной моделью.'));
    ai.append(confirmLabel);
    for(const input of [question,context])input.addEventListener('input',()=>{revision++;consent.checked=false;answer.textContent='';model.textContent='';});
    const send=action('Отправить AI',async()=>{
      if(busy||!active(g))return;
      if(!question.value.trim()||!consent.checked){status.textContent='Введи вопрос и подтверди передачу.';return;}
      if(context.value.length>5200||question.value.length>1200){status.textContent='Сократи передаваемый текст.';return;}
      const payload={question:question.value,context:context.value,confirm_external:true};
      const current=revision;consent.checked=false;busy=true;const request=new AbortController();controller=request;status.textContent='Запрос к AI…';answer.textContent='';model.textContent='';
      try{
        const result=await rpc('ask',payload,request.signal);
        if(!active(g)||current!==revision)return;
        answer.textContent=String(result.text||'');model.textContent=String(result.model||'');status.textContent='Ответ получен. Записи не изменены.';
      }catch(e){if(active(g))status.textContent=e.message||'ИИ недоступен.';}
      finally{busy=false;if(controller===request)controller=null;}
    });
    function draft(kind){
      if(busy||!active(g)||!answer.textContent||!window.NPCoreNativeQuick)return;
      const text=answer.textContent.slice(0,12000);
      dialog.addEventListener('close',()=>{const q=window.NPCoreNativeQuick;
        if(!q.begin({mode:kind,text,files:[]})||!q.finish()){if(typeof toast==='function')toast('Не удалось открыть форму NPCore.');}
      },{once:true});
      dialog.close();
    }
    ai.append(send,model,answer,action('Ответ в черновик заметки',()=>draft('note')),action('Ответ в черновик задачи',()=>draft('todo')),action('Ответ в черновик напоминания',()=>draft('reminder')));
    const schedule=el('section');schedule.append(el('strong','Автоматизация по расписанию'),
      el('p','Правила работают на VPS, даже если телефон выключен. Журнал содержит только счётчики. Часовой пояс — МСК. Если сервер выключен весь день, пропущенная сводка не восстанавливается.'));
    const scheduleContent=el('div'),journal=el('div');
    let scheduleVersion=null,fields=null,scheduleBusy=false,scheduleController=null;
    dialog.addEventListener('close',()=>scheduleController?.abort(),{once:true});
    function renderSchedule(data){
      scheduleVersion=data.version;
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
      scheduleBusy=true;const request=new AbortController();scheduleController=request;status.textContent='Загрузка расписания…';
      try{
        const result=await rpc('automation',payload,request.signal);
        if(!active(g))return;
        renderSchedule(result);status.textContent=saveSettings?'Расписание сохранено.':'Расписание загружено.';
      }catch(e){if(active(g))status.textContent=e.message||'Расписание недоступно.';}
      finally{scheduleBusy=false;if(scheduleController===request)scheduleController=null;}
    }
    schedule.append(action('Загрузить расписание и журнал',()=>scheduleRequest(false)),scheduleContent,
      action('Сохранить расписание',()=>scheduleRequest(true)),el('strong','Журнал'),journal);
    dialog.append(local,schedule,ai);dialog.showModal();
    if(typeof message==='string'&&message){
      question.value='Разбери сообщение и предложи дальнейшие действия.';
      context.value=message.slice(0,5200);status.textContent='Выбранное сообщение. Проверь текст перед отправкой.';
    }else void refresh();
    return true;
  }
  window.NPCoreAssistantOpenMessage=text=>typeof text==='string'&&open(text);
  window.NPCoreAssistantBack=()=>{if(!dialog.open)return false;dialog.close();return true;};
})();
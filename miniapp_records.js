/* Related records, task planning and reviewable attachment text. */
(function () {
  'use strict';
  const prepStyle=document.createElement('style');prepStyle.textContent=
    '.event-preparation-sheet .event-prep-section{padding:10px 0;display:grid;grid-template-columns:minmax(0,1fr);gap:8px}.event-preparation-sheet .event-prep-section input,.event-preparation-sheet .event-prep-section textarea{width:100%;min-width:0;box-sizing:border-box}.event-preparation-sheet .event-prep-section h3,.event-preparation-sheet .event-prep-section p{margin:2px 0;overflow-wrap:anywhere}.event-preparation-sheet .event-prep-section button{margin:2px 0;min-height:44px;white-space:normal;overflow-wrap:anywhere}.event-preparation-sheet .event-prep-linked{border-top:1px solid var(--border);padding:8px 0}.event-preparation-sheet .event-prep-linked button{margin:2px 4px 2px 0}';
  document.head.appendChild(prepStyle);
  const R = window.NPRecords = {};
  const $ = id => document.getElementById(id);
  const LABELS = {note:'Заметка',todo:'Задача',reminder:'Напоминание',shared_item:'Пункт общего списка',colleague:'Коллега',calendar_event:'Событие календаря'};
  const TABS = {note:'notes',todo:'todos',reminder:'reminders'};
  const PRIORITY = {low:'Низкая',normal:'Обычная',high:'Высокая'};
  const esc = value => String(value ?? '').replace(/[&<>"']/g, character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
  function notify(text) { window.toast?.(text); }
  function button(label, action) { const node=document.createElement('button');node.type='button';node.textContent=label;node.onclick=action;return node; }
  function sheet(title) {
    $('records-sheet')?.remove();
    const overlay=document.createElement('div');overlay.id='records-sheet';overlay.className='workspace-sheet';
    const box=document.createElement('div');box.className='workspace-sheet-box';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');
    const heading=document.createElement('h2');heading.textContent=title;box.append(heading,button('Закрыть',()=>overlay.remove()));overlay.append(box);document.body.append(overlay);
    box.querySelector('button').focus();return box;
  }
  async function request(url, options={}) {
    if((options.method || 'GET')==='GET' && url.startsWith('/api/records/') && window.NPWorkspace?.readJson) return window.NPWorkspace.readJson(url, Object.keys(options).length?options:undefined);
    if(navigator.onLine===false)throw Error('Для этого действия нужна связь');
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),/\/attachments\/[^/]+\/text$/.test(url)?300000:url==='/api/records/ocr-drafts'?180000:30000);
    let response,data;
    try{response=await fetch(url,{...options,signal:controller.signal});data=await response.json();}catch(error){if(controller.signal.aborted)throw Error('Сервер не ответил. Проверить список перед повтором');throw error;}finally{clearTimeout(timer);}
    if(!response.ok || data.ok===false){const error=Error(data.error || data.detail || 'Не удалось выполнить действие');error.status=response.status;throw error;}
    return data;
  }
  function eventCaption(item) {
    return item.type==='calendar_event' && item.datetime_local ? ' · '+String(item.datetime_local).replace('T',' ') : '';
  }
  function stamp(value) {
    if(typeof value==='number') return value*1000;
    if(typeof value==='string' && value) return Date.parse(/Z$|[+-]\d\d:\d\d$/.test(value)?value:value+'+03:00');
    return NaN;
  }
  function local(value) {
    const ms=stamp(value);if(!Number.isFinite(ms))return '';
    const parts=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(ms));
    return parts.replace(' ','T').slice(0,16);
  }
  let summary={},summaryAt=0,summaryRequest;
  R.loadSummary=function(){
    if(Date.now()-summaryAt<15000)return Promise.resolve();
    if(summaryRequest)return summaryRequest;
    summaryRequest=window.NPWorkspace?.readJson('/api/records/link-summary').then(data=>{summary=data.items || {};summaryAt=Date.now();}).catch(()=>{}).finally(()=>{summaryRequest=null;});
    return summaryRequest || Promise.resolve();
  };
  R.hasReminder=(type,id)=>summary[type+':'+id]?.reminder===true;
  R.summaryDrop=()=>{summaryAt=0;};
  R.taskForm=function(mode,item={}) {
    window.NPMemes?.form(mode);
    const wrap=$('qc-planning');if(!wrap)return;wrap.hidden=mode!=='todo';
    $('qc-priority').value=PRIORITY[item.priority]?item.priority:'normal';
    $('qc-deadline').value=local(item.deadline_at);
    $('qc-overlay')._recordPlanning={priority:item.priority || 'normal',deadline_at:item.deadline_at ?? null};
    const steps=structuredClone(item.subtasks || []);$('qc-overlay')._recordSubtasks=steps;
    if($('qc-subtasks'))$('qc-subtasks').value=steps.map(s=>s.text).join('\n');
    $('qc-overlay')._stepDraftCache={text:$('qc-subtasks')?.value || '',steps};
    if($('qc-subtasks-details'))$('qc-subtasks-details').open=steps.length>0;
  };
  R.taskFields=()=>({priority:$('qc-priority')?.value || 'normal',deadline_at:$('qc-deadline')?.value || null,subtasks:R.stepsFields()});
  R.captureTask=function(draft) {if(window._qcMode==='todo' && $('qc-planning')){try{Object.assign(draft,R.taskFields());}catch(_) {}}};
  R.taskMeta=function(item) {
    const deadline=stamp(item.deadline_at),overdue=!item.done && Number.isFinite(deadline) && deadline<Date.now();
    const label=Number.isFinite(deadline)?new Date(deadline).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'';
    const id=Number(item.id),active=!item.done&&Number.isSafeInteger(id)&&id>0;
    const caption=label?'📅 '+label+(overdue?' · Просрочено':''):'📅 Назначить срок';
    const due=active?'<button type="button" class="record-deadline-btn" title="Изменить срок задачи" aria-label="'+
      esc(label?'Изменить срок задачи: '+label+(overdue?' · Просрочено':''):'Назначить срок задачи')+'" data-task-deadline="'+id+'">'+esc(caption)+'</button>':
      (label?'<span>'+esc(caption)+'</span>':'');
    return '<div class="record-planning'+(overdue?' record-overdue':'')+'">'+
      (item.priority && item.priority!=='normal'?esc((item.priority==='high'?'🔴 ':'🟢 ')+PRIORITY[item.priority]):'')+
      due+'</div>';
  };
  // Cards are incrementally patched through inert template fragments.
  // Delegate the deadline action once, before a Today card's navigation can
  // consume the same click. No mutation is performed by this shortcut.
  document.addEventListener('click',function(event){
    const target=event.target?.closest?.('button[data-task-deadline]');
    if(!target||target.disabled||!target.closest('#todos-list,#today-list'))return;
    const id=Number(target.dataset.taskDeadline);
    if(!Number.isSafeInteger(id)||id<1)return;
    event.preventDefault();event.stopPropagation();
    void window.todayEditTodo?.(id,true);
  },true);
  R.sortTasks=function(items) {
    return items.slice().sort((a,b)=>{
      if(!!a.done!==!!b.done)return a.done?1:-1;
      const ad=stamp(a.deadline_at),bd=stamp(b.deadline_at),ao=ad<Date.now(),bo=bd<Date.now();
      if(ao!==bo)return ao?-1:1;
      const ap=a.priority==='high'?2:a.priority==='low'?0:1,bp=b.priority==='high'?2:b.priority==='low'?0:1;
      return bp-ap || (Number.isFinite(ad)?ad:Infinity)-(Number.isFinite(bd)?bd:Infinity) || b.id-a.id;
    });
  };
  R.taskOrderMode=function(items) {
    const saved=localStorage.getItem('todos_plan_sort');
    return ['created','plan','manual'].includes(saved)?saved:items.some(t=>Number.isInteger(t.position))?'manual':'created';
  };
  R.manualTasks=items=>items.slice().sort((a,b)=>Number(!!a.done)-Number(!!b.done) ||
    (Number.isInteger(a.position)?a.position:-1)-(Number.isInteger(b.position)?b.position:-1) || b.id-a.id);
  R.orderSnapshot=items=>items.map(t=>({id:t.id,done:!!t.done,list:t.list || 'default',position:t.position ?? null})).sort((a,b)=>a.id-b.id);
  R.sortChange=function(value){try{localStorage.setItem('todos_plan_sort',value);}catch(_){}window.loadTodos();};
  let movingTask=false;
  R.moveTask=async function(id,direction) {
    if(movingTask || window._selMode || window.NPRecordQuick?.filtered('todo'))return;
    const items=window._todosDisplayed || [],index=items.findIndex(t=>t.id===id),target=index+direction;
    if(![-1,1].includes(direction) || index<0 || target<0 || target>=items.length || !!items[index].done!==!!items[target].done)return;
    const next=items.slice();[next[index],next[target]]=[next[target],next[index]];
    movingTask=true;
    const controls=[...$('todos-list').querySelectorAll('.todo-move')];controls.forEach(node=>{node.disabled=true;});
    try {
      await request('/api/todos/order',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:next.map(t=>t.id),expected:R.orderSnapshot(items)})});
      try {localStorage.setItem('todos_plan_sort','manual');} catch(_) {}
      await window.loadTodos();
      // A slow save must not pull focus or scroll away from newly opened content.
      if ((typeof currentTab!=='undefined' && currentTab!=='todos') || document.activeElement?.matches('input,textarea,[contenteditable="true"]') ||
          document.querySelector('.workspace-sheet,.modal-overlay.show,dialog[open]')) return;
      const card=$('todo-'+id);
      const preferred=card?.querySelector('.todo-move[data-direction="'+direction+'"]');
      const visible=node=>node&&!node.disabled&&getComputedStyle(node).display!=='none';
      const other=card?.querySelector('.todo-move:not(:disabled)'),more=card?.querySelector('.todo-more-button');
      const focus=visible(preferred)?preferred:visible(other)?other:visible(more)?more:null;
      if(focus)focus.focus({preventScroll:true});
      else if(card){card.tabIndex=-1;card.focus({preventScroll:true});}
      card?.scrollIntoView?.({block:'nearest',behavior:'smooth'});
    } catch(error) {notify(error.message);await window.loadTodos();}
    finally {movingTask=false;}
  };

  // The compact menu reuses the same actions as the visible desktop row.
  // Validate the active profile and live card each time an action is chosen.
  R.openTodoActions=function(id){
    if(!Number.isSafeInteger(id)||id<1||window._selMode||
       (typeof currentTab!=='undefined'&&currentTab!=='todos')||
       document.querySelector('.modal-overlay.show,.workspace-sheet,dialog[open],#np-task-wheel:not([hidden]),#rec-overlay[style*="display: flex"]'))return;
    const identity=()=>String(window.Telegram?.WebApp?.initDataUnsafe?.user?.id||'')+':'+String(window.NPCoreAndroidUid||'');
    const owner=identity();
    function current(){
      if(owner===':'||owner!==identity()||window._selMode||
         (typeof currentTab!=='undefined'&&currentTab!=='todos'))return null;
      const card=$('todo-'+id),item=(window._todosCache||[]).find(t=>Number(t.id)===id);
      return card?.isConnected&&card.closest('#todos-list')&&item?{card,item}:null;
    }
    if(!current())return;
    const {box,grid,close}=recordActionSheet('Действия задачи №'+id,()=>current()?.card.querySelector('.todo-more-button'));
    function canMove(entry,delta){
      const target=entry?.card.querySelector('.todo-move[data-direction="'+delta+'"]');
      return Boolean(target&&!target.disabled&&!movingTask&&!window.NPRecordQuick?.filtered('todo'));
    }
    const actions=[
      ['up','↑ Вверх',()=>R.moveTask(id,-1),-1],
      ['down','↓ Вниз',()=>R.moveTask(id,1),1],
      ['history','🕘 История',()=>R.history('todo',id)],
      ['links','🔗 Связанные записи',()=>R.open('todo',id)],
      ['convert','↪ Перенести',()=>window.convertRecord?.('todo',id)],
      ['copy','⎘ Копировать текст',entry=>window.copyNoteText?.(String(entry.item.text||''))],
      ['delete','🗑 Удалить задачу',()=>window.delTodo?.(id)]
    ];
    for(const [key,label,action,direction] of actions){
      const node=button(label,()=>{
        if(!box.isConnected)return;
        const live=current();
        if(!live){close(false);notify('Задача сейчас недоступна');return;}
        if(direction&&!canMove(live,direction)){node.disabled=true;notify('Перемещение сейчас недоступно');return;}
        close(false);
        try{Promise.resolve(action(live)).catch(error=>notify(error.message||'Не удалось выполнить действие'));}
        catch(error){notify(error.message||'Не удалось выполнить действие');}
      });
      node.dataset.todoMenuAction=key;
      if(direction)node.disabled=!canMove(current(),direction);
      if(key==='delete')node.className='np-action-danger';
      grid.append(node);
    }
  };
  // Common bottom sheet: both the original task menu and other record
  // types use the same keyboard, focus and close behavior.
  function recordActionSheet(title,trigger){
    const box=sheet(title),overlay=box.parentElement;
    overlay.classList.add('todo-actions-overlay');box.setAttribute('aria-label',title);
    const closeButton=box.querySelector('button');closeButton.classList.add('todo-menu-close');
    function close(refocus){
      overlay.remove();
      if(refocus){const button=trigger();if(button&&getComputedStyle(button).display!=='none')button.focus({preventScroll:true});}
    }
    closeButton.onclick=()=>close(true);
    const grid=document.createElement('div');grid.className='todo-action-menu';
    box.append(grid,closeButton);
    overlay.addEventListener('keydown',event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close(true);return;}
      if(event.key==='Tab'){
        const controls=[...box.querySelectorAll('button:not(:disabled)')],index=controls.indexOf(document.activeElement);
        if(controls.length&&(event.shiftKey?index<=0:index===controls.length-1)){
          event.preventDefault();controls[event.shiftKey?controls.length-1:0].focus();
        }
      }
    });
    overlay.addEventListener('click',event=>{if(event.target===overlay)close(true);});
    closeButton.focus({preventScroll:true});
    return {box,grid,close};
  }
  // Delegate to the original live controls. Never copy their inline code,
  // guess IDs, or write new endpoint calls; conditional actions stay conditional.
  R.openRecordActions=function(trigger){
    const kind=trigger?.dataset.recordMore;
    const sections={note:['notes','заметки'],reminder:['reminders','напоминания'],plan:['dayplans','плана']};
    if(!Object.prototype.hasOwnProperty.call(sections,kind)||trigger.disabled||window._selMode||
       document.querySelector('.modal-overlay.show,.workspace-sheet,dialog[open],#np-task-wheel:not([hidden]),#rec-overlay[style*="display: flex"]'))return;
    const [tab,label]=sections[kind];
    const card=trigger.closest('[data-record-menu-card]');
    const identity=()=>String(window.Telegram?.WebApp?.initDataUnsafe?.user?.id||'')+':'+String(window.NPCoreAndroidUid||'');
    const owner=identity();
    const active=()=>owner!==':'&&owner===identity()&&!window._selMode&&
      (typeof currentTab==='undefined'?document.body.dataset.npView:currentTab)===tab&&
      trigger.isConnected&&card?.isConnected&&card.dataset.recordMenuCard===kind&&card.closest('#'+tab+'-list')&&card.contains(trigger);
    if(!active())return;
    const dangerous=button=>button.classList.contains('del')||button.dataset.recordDanger==='true';
    const controls=[...card.querySelectorAll('button[data-record-action]')].sort((a,b)=>Number(dangerous(a))-Number(dangerous(b)));
    if(!controls.length)return;
    const {box,grid,close}=recordActionSheet('Действия '+label,()=>active()?trigger:null);
    for(const original of controls){
      const label=original.dataset.recordAction;
      const item=button(label,()=>{
        if(!box.isConnected)return;
        if(!active()||!original.isConnected||!card.contains(original)){close(false);notify('Запись изменилась. Открой меню снова.');return;}
        if(original.disabled){item.disabled=true;return;}
        close(false);original.click();
      });
      item.disabled=original.disabled;
      item.dataset.recordMenuAction=label;
      if(dangerous(original))item.className='np-action-danger';
      grid.append(item);
    }
  };
  document.addEventListener('click',event=>{
    const target=event.target?.closest?.('button[data-todo-more],button[data-record-more]');
    if(!target||target.disabled)return;
    if(target.hasAttribute('data-todo-more')&&!target.closest('#todos-list'))return;
    event.preventDefault();event.stopPropagation();
    if(target.hasAttribute('data-todo-more'))R.openTodoActions(Number(target.dataset.todoMore));
    else R.openRecordActions(target);
  },true);
  document.documentElement?.classList?.add('np-todo-menu-ready','np-record-menu-ready');

  function uuid() {
    if(window.crypto?.randomUUID)return crypto.randomUUID().replace(/-/g,'');
    const bytes=new Uint8Array(16);if(window.crypto?.getRandomValues)crypto.getRandomValues(bytes);else bytes.forEach((_,i)=>bytes[i]=Math.floor(Math.random()*256));
    return [...bytes].map(x=>x.toString(16).padStart(2,'0')).join('');
  }
  R.stepsFields=function() {
    const root=$('qc-overlay'),text=$('qc-subtasks')?.value || '';
    if(root._stepDraftCache?.text===text)return structuredClone(root._stepDraftCache.steps);
    const old=root._stepDraftCache?.steps || root._recordSubtasks || [],used=new Set();
    const lines=text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    if(lines.length>50 || lines.some(x=>x.length>500))throw Error('До 50 шагов, каждый до 500 символов');
    const matches=lines.map(text=>{const match=old.find(s=>s.text===text && !used.has(s.id));if(match)used.add(match.id);return match;});
    const steps=lines.map((text,index)=>{const match=matches[index] || (old[index] && !used.has(old[index].id)?old[index]:null);if(match){used.add(match.id);return {...match,text};}return {id:uuid(),text,done:false};});
    root._stepDraftCache={text,steps};return structuredClone(steps);
  };
  R.restoreSteps=function(root,draft) {
    if(window._qcMode!=='todo' || root.id!=='qc-overlay')return;
    if(Array.isArray(draft.subtasks))root._stepDraftCache={text:$('qc-subtasks').value,steps:structuredClone(draft.subtasks)};
    if(Array.isArray(draft.subtasksBaseline))root._recordSubtasks=structuredClone(draft.subtasksBaseline);
  };
  R.stepsMarkup=function(item) {
    const steps=item.subtasks || [];if(!steps.length)return '';
    return '<details class="task-steps"><summary>Шаги · '+steps.filter(s=>s.done).length+' из '+steps.length+'</summary>'+steps.map(s=>
      '<label><input type="checkbox" '+(s.done?'checked ':'')+'data-task-step="'+item.id+'" data-step-id="'+esc(s.id)+'" onchange="NPRecords.setStep(this)"><span'+(s.done?' class="step-done"':'')+'>'+esc(s.text)+'</span></label>').join('')+'</details>';
  };
  const pendingSteps=new Set();
  R.setStep=async function(node) {
    const id=Number(node.dataset.taskStep),sid=node.dataset.stepId,item=(window._todosCache || []).find(x=>x.id===id);
    if(!item || pendingSteps.has(id))return;const done=node.checked;
    const focusStarted=document.activeElement===node;pendingSteps.add(id);const controls=[...$('todo-'+id).querySelectorAll('[data-task-step]')];controls.forEach(n=>n.disabled=true);
    try {
      const result=await request('/api/todos/'+id+'/subtasks/'+encodeURIComponent(sid),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({done,expected:item._revision})});
      Object.assign(item,result.record);
      const details=node.closest('details'),wasOpen=details.open,keepFocus=focusStarted && (document.activeElement===node || document.activeElement===document.body) && (typeof currentTab==='undefined' || currentTab==='todos');
      const holder=document.createElement('div');holder.innerHTML=R.stepsMarkup(item);const replacement=holder.firstElementChild;replacement.open=wasOpen;details.replaceWith(replacement);
      if(keepFocus)replacement.querySelector('[data-step-id="'+sid+'"]')?.focus({preventScroll:true});
      window.NPWorkspace?.refreshReadCache('/api/todos/'+id);
    } catch(error) {node.checked=!done;notify(error.message);if(error.status===409)await window.loadTodos();}
    finally {pendingSteps.delete(id);controls.forEach(n=>n.disabled=false);}
  };
  async function reload(kind) {
    await (kind==='note'?window.loadNotes():window.loadTodos());
    window.NPWorkspace?.refreshReadCache(kind==='note'?'/api/notes/1':'/api/todos/1');
  }
  function stateView(container,state,kind) {
    const text=document.createElement('p');text.style.whiteSpace='pre-wrap';text.textContent=state.text || 'Вложения';container.append(text);
    const meta=document.createElement('p');meta.className='record-version-meta';
    meta.textContent=kind==='note'?(state.tags || []).map(x=>'#'+x).join(' '):
      (state.done?'Выполнена':'В работе')+' · '+(state.list==='default'?'Обычный':state.list)+' · '+(PRIORITY[state.priority] || 'Обычная')+(state.deadline_at?' · '+local(state.deadline_at).replace('T',' '):'');
    if(meta.textContent)container.append(meta);
    if(kind==='todo'){
      const plan=document.createElement('p');plan.className='record-version-meta';
      const day=state.plan_day;
      plan.textContent=day?'План: '+String(day).split('-').reverse().join('.')+(state.plan_time?' '+state.plan_time+' МСК':' · без времени'):'План: дата не назначена';
      container.append(plan);
    }
    if(kind==='todo' && state.subtasks?.length){const steps=document.createElement('ul');state.subtasks.forEach(s=>{const row=document.createElement('li');row.textContent=(s.done?'☑ ':'☐ ')+s.text;steps.append(row);});container.append(steps);}
  }
  R.history=async function(kind,id) {
    if(!['note','todo'].includes(kind)||!Number.isSafeInteger(Number(id))||Number(id)<1)return;
    const identity=()=>String(window.Telegram?.WebApp?.initDataUnsafe?.user?.id||'')+':'+String(window.NPCoreAndroidUid||'');
    const owner=identity();if(owner===':')return;
    const box=sheet('История изменений'),overlay=box.parentElement,close=box.querySelector('button');
    const alive=()=>box.isConnected&&owner===identity();
    const message=document.createElement('p');message.setAttribute('role','status');
    const hint=document.createElement('p');hint.textContent='Восстанавливаются текст и свойства записи. Связи и вложения остаются текущими.';
    const content=document.createElement('div'),refresh=button('Обновить историю',()=>void load());
    box.append(hint,refresh,message,content);
    let busy=false,ready=false;
    const path='/api/records/'+kind+'/'+id;
    function sync(){
      refresh.disabled=busy;
      close.disabled=busy;
      content.querySelectorAll('button').forEach(b=>b.disabled=busy||!ready);
    }
    function render(data){
      const expanded=new Set([...content.querySelectorAll('details[open]')].map(row=>row.dataset.historyVersion));
      content.replaceChildren();
      const current=document.createElement('details');current.className='workspace-card';current.open=true;
      const title=document.createElement('summary');title.textContent='Сейчас';current.append(title);stateView(current,data.current.state,kind);content.append(current);
      if(data.trimmed){const limit=document.createElement('p');limit.textContent='Показаны последние сохранённые версии';content.append(limit);}
      data.versions.forEach(version=>{
        const row=document.createElement('details');row.className='workspace-card';row.dataset.historyVersion=version.version;row.open=expanded.has(version.version);
        const title=document.createElement('summary');const date=local(version.at);title.textContent=date?date.replace('T',' ')+' МСК':'Предыдущая версия';row.append(title);stateView(row,version.state,kind);
        const restore=button('Восстановить',()=>change('restore',version,data.revision));restore.dataset.restoreVersion=version.version;
        const remove=button('Удалить версию',()=>change('delete',version,data.revision));remove.className='np-action-danger';
        row.append(restore,remove);content.append(row);
      });
    }
    async function load(prefix=''){
      if(!alive()||busy)return;
      busy=true;ready=false;message.textContent=prefix||'Загрузка…';sync();
      try{
        const data=await request(path+'/history',{cache:'no-store'});
        if(!alive())return;
        if(data?.ok!==true||!Array.isArray(data.versions)||!data.current?.state||typeof data.revision!=='string')throw Error('Сервер не подтвердил историю');
        render(data);ready=true;
        message.textContent=(prefix?prefix+' · ':'')+(data.versions.length?'Предыдущих версий: '+data.versions.length:'Правок пока нет');
      }catch(error){if(alive())message.textContent=(prefix?prefix+' · ':'')+(error.message||'Не удалось загрузить историю')+'. Нажми «Обновить историю».';
      }finally{busy=false;if(alive())sync();}
    }
    async function change(action,version,revision){
      if(!alive()||busy||!ready)return;
      if(!confirm(action==='restore'?'Восстановить эту версию? Текущая правка останется в истории.'+(kind==='todo'?' Дата плана, срок и шаги вернутся к выбранной версии.':''):'Удалить эту версию истории без возможности восстановления?'))return;
      if(!alive())return;
      busy=true;ready=false;message.textContent='Выполняется…';sync();
      let next='';
      try{
        const result=await request(path+(action==='restore'?'/restore':'/history'),{
          method:action==='restore'?'POST':'DELETE',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({version:version.version,expected:revision})});
        if(result?.ok!==true)throw Error('Сервер не подтвердил действие');
        if(owner!==identity())return;
        if(action==='restore'){
          if(alive()){notify('Версия восстановлена');overlay.remove();}
          await reload(kind);
          return;
        }
        next='Версия удалена';
      }catch(error){
        if(!alive())return;
        next=(error.status===409||error.status===404)?'История изменилась. Проверь актуальные версии.':(error.message||'Не удалось подтвердить действие')+'. Проверь историю перед повтором.';
      }finally{busy=false;if(alive())sync();}
      if(alive()&&next)await load(next);
    }
    await load();
  };
  R.selectionRemember=function(type,id) {
    const cache=type==='note'?window._notesCache:type==='todo'?window._todosCache:null;
    const item=cache?.find(x=>x.id===id);if(item)window._selRevisions.set(id,item._revision);
  };
  let batchBusy=false;
  R.isMutating=()=>batchBusy || pendingSteps.size>0;
  R.bulk=function(preset, planSelection=null) {
    if(batchBusy)return;
    const identity=()=>String(window.Telegram?.WebApp?.initDataUnsafe?.user?.id||'')+':'+String(window.NPCoreAndroidUid||'');
    const owner=identity();if(owner===':')return;
    const kind=planSelection?'todo':window._selType;
    const ids=planSelection?planSelection.items.map(item=>item.id):[...window._selIds];
    if(!['note','todo'].includes(kind) || !ids.length){notify('Сначала выбрать записи');return;}
    const expected=planSelection?planSelection.items.map(item=>({id:item.id,revision:item._revision})):ids.map(id=>({id,revision:window._selRevisions.get(id)}));
    const cache=planSelection?planSelection.items:kind==='note'?window._notesCache:window._todosCache;
    const finish=day=>{if(planSelection)planSelection.clear(day);else window.exitSelMode();};
    const refresh=async()=>planSelection?planSelection.refresh():reload(kind);
    if(expected.some(e=>!e.revision)){notify('Обновить список и повторить выбор');finish();return;}
    const box=sheet(planSelection?'Дата плана · выбрано: '+ids.length:'Выбрано: '+ids.length);box.classList.add('record-bulk-sheet');if(planSelection)box.parentElement.dataset.planBatch='1';
    const preview=document.createElement('details'),caption=document.createElement('summary');caption.textContent='Выбранные записи';preview.append(caption);
    ids.forEach(id=>{const item=cache?.find(x=>x.id===id),text=document.createElement('p');text.textContent=(item?.text || 'Вложения').slice(0,200);
      if(kind==='todo')text.textContent+=' · План: '+(item?.plan_day?String(item.plan_day).split('-').reverse().join('.')+(item.plan_time?' '+item.plan_time:' · без времени'):'не назначен');preview.append(text);});box.append(preview);
    const action=document.createElement('select');action.id='record-bulk-action';action.setAttribute('aria-label','Действие');
    const actions=planSelection?{plan_day:'Назначить или перенести дату плана'}:kind==='todo'?{done:'Отметить выполненными',active:'Вернуть в работу',list:'Перенести в список',plan_day:'Назначить или перенести дату плана',deadline_at:'Назначить срок задачи',clear_deadline:'Снять сроки',shift_deadline:'Перенести сроки на дни',priority:'Изменить важность',delete:'Удалить'}:{tags_add:'Добавить теги',tags_remove:'Убрать теги',delete:'Удалить'};
    Object.entries(actions).forEach(([value,label])=>{const option=document.createElement('option');option.value=value;option.textContent=label;action.append(option);});if(preset)action.value=preset;
    if(!planSelection)box.append(action);
    const valueWrap=document.createElement('div');box.append(valueWrap);
    let value;
    const deadlineActions=['deadline_at','clear_deadline','shift_deadline'];
    function draw() {
      valueWrap.replaceChildren();value=null;
      if(deadlineActions.includes(action.value)){
        const hint=document.createElement('p');hint.textContent='Срок — не дата плана. Автоматические напоминания по срокам задач могут быть назначены, перенесены или отключены. Отдельные напоминания не изменяются.';valueWrap.append(hint);
      }
      if(['done','active','delete','clear_deadline'].includes(action.value))return;
      value=document.createElement(action.value==='priority'?'select':'input');value.id='record-bulk-value';
      if(action.value==='priority')Object.entries(PRIORITY).forEach(([key,text])=>{const o=document.createElement('option');o.value=key;o.textContent=text;value.append(o);});
      else if(action.value==='deadline_at')value.type='datetime-local';
      else if(action.value==='plan_day'){value.type='date';value.required=true;value.min='2000-01-01';value.max='2099-12-31';}
      else if(action.value==='shift_deadline'){value.type='number';value.min=-365;value.max=365;value.step=1;value.placeholder='Например, 2 или -1';}
      else {value.type='text';value.placeholder=action.value==='list'?'Имя списка':'Теги через запятую';value.maxLength=action.value==='list'?200:3000;}
      value.setAttribute('aria-label',action.value==='plan_day'?'Новая дата плана':action.value==='deadline_at'?'Новый срок (МСК)':action.value==='list'?'Список':action.value==='priority'?'Важность':action.value==='shift_deadline'?'Перенос в днях':'Теги');
      if(action.value==='plan_day'){
        const label=document.createElement('label');label.textContent='Новая дата плана';label.htmlFor=value.id;valueWrap.append(label,value);
        const shortcuts=document.createElement('div');shortcuts.className='record-bulk-dates';
        const mskDay=offset=>{const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());const d=new Date(today+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+offset);return d.toISOString().slice(0,10);};
        shortcuts.append(button('Сегодня',()=>{value.value=mskDay(0);}),button('Завтра',()=>{value.value=mskDay(1);}));valueWrap.append(shortcuts);
        const hint=document.createElement('p');hint.textContent='Изменится только дата плана. Время каждого плана, список, сроки и все напоминания останутся прежними. У задач без времени оно не появится.';valueWrap.append(hint);
      }else{valueWrap.append(value);if(action.value==='deadline_at'){const hint=document.createElement('p');hint.textContent='Пусто — убрать срок';valueWrap.append(hint);}}
    }
    action.onchange=draw;draw();
    const apply=button('Применить',async()=>{
      if(batchBusy || !box.isConnected || identity()!==owner || (planSelection&&!planSelection.active()))return;
      const selectedAction=action.value;
      let val=selectedAction==='done'?true:selectedAction==='active'?false:value?.value ?? null;
      if(selectedAction==='clear_deadline')val=null;
      if(selectedAction==='plan_day'&&(!val||!value.checkValidity())){notify('Указать дату плана');return;}
      if(selectedAction==='plan_day'&&ids.some(id=>(planSelection?cache:window._todosCache)?.find(item=>item.id===id)?.pending_sync)){notify('Сначала завершить синхронизацию выбранных записей');return;}
      if(selectedAction==='shift_deadline'){val=Number(val);if(!Number.isInteger(val)||!val||Math.abs(val)>365){notify('Указать целое число от −365 до 365, кроме нуля');return;}}
      if(selectedAction.startsWith('tags_'))val=String(val).split(',').map(x=>x.trim()).filter(Boolean);
      if(selectedAction==='list' && !val?.trim()){notify('Указать список');return;}
      let question=actions[selectedAction]+' для '+ids.length+' записей?';
      if(selectedAction==='plan_day')question='Назначить дату '+String(val).split('-').reverse().join('.')+' для '+ids.length+' записей? Время планов, сроки и напоминания не изменятся.';
      else if(deadlineActions.includes(selectedAction))question+=' '+(selectedAction==='deadline_at'?(val?'Новый срок: '+String(val).replace('T',' ')+' МСК. ':'Сроки будут сняты. '):'')+(selectedAction==='shift_deadline'?'На '+val+' дн. ':'')+'Автоматические напоминания по срокам задач будут синхронизированы; отдельные напоминания и даты планов не изменятся.';
      if(!confirm(question))return;
      batchBusy=true;box.querySelectorAll('button,input,select').forEach(n=>n.disabled=true);
      try {
        let result;
        try {
          result=await request('/api/records/bulk',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:kind,ids,expected,action:selectedAction==='active'?'done':selectedAction==='clear_deadline'?'deadline_at':selectedAction,value:val})});
          if(result?.ok!==true||!Number.isInteger(result.count)||result.count<0||result.count>ids.length)throw Error('Сервер не подтвердил изменение. Проверить список перед повтором.');
        }catch(error){
          if(identity()!==owner)return;
          notify(error.message);box.querySelectorAll('button,input,select').forEach(n=>n.disabled=false);
          if((error.status===409||error.status===404)&&(!planSelection||planSelection.active())){finish();if(box.isConnected)box.parentElement.remove();await refresh().catch(()=>{});}
          return;
        }
        if(identity()!==owner)return;
        if(!planSelection||planSelection.active())finish(selectedAction==='plan_day'?val:undefined);
        if(box.isConnected)box.parentElement.remove();
        if(selectedAction==='delete')window.showUndoBar?.('Удалено: '+result.count);else notify(result.count?'Изменено: '+result.count:'Уже в нужном состоянии');
        try{await refresh();}catch(_){notify('Изменения сохранены. Обновить список вручную');}
      }finally{batchBusy=false;}

    });apply.classList.add('np-action-primary');apply.dataset.recordBulkApply='1';box.append(apply);
  };
  R.bulkPlanDate=function(items,clear,refresh,active) {
    if(!Array.isArray(items)||!items.length||items.some(item=>item.pending_sync||!Number.isSafeInteger(item.id)||!item._revision)){notify('Выбрать планы после синхронизации');return;}
    R.bulk('plan_day',{items:items.slice(),clear,refresh,active});
  };

  R.goto=async function(type,id) {
    $('records-sheet')?.remove();
    const identity=()=>String(window.Telegram?.WebApp?.initDataUnsafe?.user?.id||'')+':'+String(window.NPCoreAndroidUid||'');
    const owner=identity();
    const data=await request('/api/records/'+type+'/'+id).catch(e=>{if(identity()===owner)notify(e.message);return null;});if(!data||identity()!==owner)return;
    window.NPRecordQuick?.reveal(type);
    window.NPRecordQuick?.remember(type,Number(id));
    window._srGotoActive=true;
    if(type==='calendar_event'){
      await window.showTab('calendar');
      await window.revealLinkedCalendarEvent(id,data.record.datetime_local);
      return;
    }
    if(type==='colleague'){
      await window.showTab('colleagues');
      await window.revealLinkedColleague(id);
      return;
    }
    if(type==='shared_item'){
      //НП: Переходим к конкретному пункту доступного пользователю общего списка.
      await window.showTab('shared');
      await window.shOpen(data.record.list_id);
      window._srScrollTo?.('sh-item-'+id,0);
      return;
    }
    if(type==='note' && data.record.collection==='memes'){await window.showTab('memes');window._srScrollTo?.('meme-'+id,0);return;}
    await window.showTab(TABS[type]);
    if(type==='note')window.revealLinkedNote(data.record);
    window._srScrollTo?.(({note:'note-',todo:'todo-',reminder:'rem-'})[type]+id,0);
  };
  R.remind=async function(type,id,text) {
    try {
      const data=await request('/api/records/'+type+'/'+id+'/prepare-link',{method:'POST'});
      window.showTab('reminders');window.openCreateModal();
      const field=$('rem-text');if(field.value.trim() && field.value!==text && !confirm('Заменить текущий черновик напоминания текстом этой записи?'))return;
      field.value=text || '';field.dispatchEvent(new Event('input',{bubbles:true}));
      $('rem-link-kind').value=type;$('rem-link-id').value=id;$('rem-link-key').value=data.key;
      $('rem-link-caption').textContent='Связано: '+LABELS[type]+' №'+id;
      window.NPWorkspace?.snapshot($('modal-overlay'),true);
    } catch(e){notify(e.message);}
  };
  R.clearReminderLink=()=>{['rem-link-kind','rem-link-id','rem-link-key','rem-link-caption'].forEach(id=>{const node=$(id);if(node){if(id==='rem-link-caption')node.textContent='';else node.value='';}});};
  R.reminderLink=(prefix='rem')=> $(prefix+'-link-kind')?.value && $(prefix+'-link-id')?.value ? {type:$(prefix+'-link-kind').value,id:Number($(prefix+'-link-id').value),key:$(prefix+'-link-key').value}:null;
  R.setReminderLink=(prefix,link)=>{$(prefix+'-link-kind').value=link?.type || '';$(prefix+'-link-id').value=link?.id || '';$(prefix+'-link-key').value=link?.key || '';$(prefix+'-link-caption').textContent=link?'Связано: '+LABELS[link.type]+' №'+link.id:'';window.NPWorkspace?.snapshot($(prefix==='rem'?'modal-overlay':'rec-overlay'),true);};
  // Linked files, tasks and reminders remain ordinary NPCore records. The
  // preparation sheet is just an owner-scoped view, not another storage system.
  R.eventDepartureTime = (when, minutes) => {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(when)) ||
        !Number.isInteger(minutes)||minutes<1||minutes>1440) return '';
    const start=Date.parse(when+'+03:00');
    return Number.isFinite(start)?local((start-minutes*60000)/1000):'';
  };
  R.eventPreparation = async function(id,kind='calendar_event') {
    const isPlan=kind==='todo';if(!isPlan&&kind!=='calendar_event')return;
    if(!Number.isSafeInteger(id)||id<1)return;
    const owner=()=>String(window.Telegram?.WebApp?.initDataUnsafe?.user?.id||'')+':'+String(window.NPCoreAndroidUid||'');
    const who=owner(),box=sheet(isPlan?'🧳 Подготовка к плану':'🧳 Подготовка к событию');box.classList.add('event-preparation-sheet');
    const endpoint='/api/calendar/'+(isPlan?'plans':'events')+'/'+id+'/preparation',status=document.createElement('p');
    status.setAttribute('role','status');status.textContent='Загрузка…';box.append(status);
    const live=()=>box.isConnected&&owner()===who;
    let data,busy=false,routeVersion='',routeDirty=false;
    const head=document.createElement('div'),location=document.createElement('input'),route=document.createElement('input');
    location.placeholder='Адрес или название места';location.maxLength=500;location.setAttribute('aria-label',isPlan?'Адрес плана':'Адрес события');
    route.placeholder='HTTPS-ссылка на маршрут (необязательно)';route.type='url';route.maxLength=2000;route.setAttribute('aria-label','Ссылка на маршрут');
    const title=document.createElement('h3'),date=document.createElement('p');head.append(title,date);
    const section=(name)=>{
      const node=document.createElement('section'),heading=document.createElement('h3');heading.textContent=name;node.className='workspace-card event-prep-section';node.append(heading);box.append(node);return node;
    };
    box.append(head);
    const venue=section('📍 Место и маршрут');
    [location,route].forEach(field=>field.addEventListener('input',()=>{routeDirty=true;}));
    const safeRoute=value=>{try{const u=new URL(String(value));return u.protocol==='https:'&&u.hostname&&!u.username&&!u.password?u.href:'';}catch(_){return '';}};
    const openRoute=button('Открыть маршрут',()=>{
      if(!live()||!data)return;
      const saved=safeRoute(data.event.route_url);
      const url=saved||(data.event.location?'https://yandex.ru/maps/?rtext=~'+encodeURIComponent(data.event.location)+'&rtt=auto':'');
      if(!url){status.textContent='Сначала сохрани адрес или ссылку на маршрут.';return;}
      if(window.Telegram?.WebApp?.openLink)window.Telegram.WebApp.openLink(url);else window.open(url,'_blank','noopener,noreferrer');
    });
    const guarded=async(action)=>{
      if(busy||!live())return;
      busy=true;status.textContent='Сохранение…';
      const controls=[...box.querySelectorAll('button,input,textarea')].filter(n=>n!==box.querySelector('button'));
      const previous=controls.map(n=>n.disabled);controls.forEach(n=>n.disabled=true);
      try{await action();}
      catch(error){if(live())status.textContent=error.message||'Не удалось выполнить действие';}
      finally{busy=false;controls.forEach((n,i)=>{if(n.isConnected)n.disabled=previous[i];});}
    };
    const saveRoute=button('Сохранить маршрут',()=>guarded(async()=>{
      if(route.value.trim()&&!safeRoute(route.value.trim()))throw Error('Ссылка должна начинаться с https://');
      const result=await request(endpoint,{method:'PATCH',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({location:location.value,route_url:route.value,expected:routeVersion})});
      if(!live())return;
      data.event=result.event;routeDirty=false;paintEvent();status.textContent='Маршрут сохранён';
    }));
    venue.append(location,route,saveRoute,openRoute);
    const tickets=section('🎟️ Билеты и документы'),files=document.createElement('input');files.type='file';files.multiple=true;
    files.setAttribute('aria-label','Прикрепить билеты и документы');
    const fileHint=document.createElement('p');fileHint.textContent='До 10 файлов, до 20 МБ каждый и 50 МБ всего. Файлы сохраняются как связанная заметка.';
    const ticketRows=document.createElement('div');
    tickets.append(files,fileHint,ticketRows);
    const tasks=section('✅ Что подготовить'),taskInput=document.createElement('input');taskInput.placeholder='Новая задача';taskInput.maxLength=300;taskInput.setAttribute('aria-label','Новая задача к событию');
    const progress=document.createElement('p'),taskRows=document.createElement('div');progress.setAttribute('aria-live','polite');tasks.append(progress,taskInput,taskRows);
    const reminders=section('🔔 Когда выходить'),minutes=document.createElement('input');minutes.type='number';minutes.min='1';minutes.max='1440';minutes.step='1';minutes.value='60';
    minutes.setAttribute('aria-label','За сколько минут выйти');
    const preview=document.createElement('p'),reminderRows=document.createElement('div');preview.setAttribute('aria-live','polite');
    const lead=document.createElement('label');lead.textContent=isPlan?'За сколько минут до плана':'За сколько минут до события';lead.append(minutes);
    const explicit=document.createElement('input');explicit.type='datetime-local';explicit.setAttribute('aria-label','Точное время выхода (МСК)');
    const manual=document.createElement('label');manual.textContent='Точное время выхода (МСК)';manual.append(explicit);manual.hidden=true;
    const refreshDeparture=()=>{
      const untimed=isPlan&&data?.event&&!data.event.datetime;lead.hidden=!!untimed;manual.hidden=!untimed;
      const when=untimed?(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(explicit.value)?explicit.value:''):R.eventDepartureTime(data?.event.datetime,Number(minutes.value));
      preview.textContent=when?'Напомнить: '+when.replace('T',' ')+' МСК':untimed?'План без времени. Укажи точное время выхода.':'Укажи от 1 до 1440 минут';return when;
    };
    minutes.oninput=explicit.oninput=refreshDeparture;
    const reminderHint=document.createElement('p');reminderHint.textContent='Уведомление придёт как обычное напоминание. При переносе события проверь его время отдельно.';
    reminders.append(lead,manual,preview,reminderHint,reminderRows);
    const others=section('🔗 Другие связанные записи'),otherRows=document.createElement('div');others.append(otherRows);
    const pending=document.createElement('p');pending.setAttribute('role','status');box.append(pending);
    const linkExisting=button('Связать существующую запись',()=>{if(!busy&&live()&&(!routeDirty||confirm('Перейти к связям без сохранения изменений маршрута?')))pick(kind,id,()=>R.eventPreparation(id,kind));});
    const reload=button('Обновить карточку',()=>{if(routeDirty&&!confirm('Обновить событие и сбросить несохранённые изменения маршрута?'))return;return guarded(async()=>{routeDirty=false;await load();if(live())status.textContent='';});});
    const editEvent=button(isPlan?'Открыть планы дня':'Перейти к событию в календаре',()=>{if(isPlan&&data?.event.day){box.remove();window.openTodayPlanDay(data.event.day);}else R.goto(kind,id).catch(e=>notify(e.message));});
    box.append(linkExisting,reload,editEvent);
    function paintEvent(){
      title.textContent=data.event.text;date.textContent=data.event.datetime?String(data.event.datetime).replace('T',' ')+' МСК':String(data.event.day||'')+' · без времени';
      if(!routeDirty){location.value=data.event.location||'';route.value=data.event.route_url||'';routeVersion=data.event.version;}
      refreshDeparture();
    }
    function rowFor(item, parent, attachments=false){
      const row=document.createElement('div');row.className='event-prep-linked';
      const text=document.createElement('p');text.textContent=(item.type==='shared_item'?(item.list_title||'Общий список')+' → ':'')+
        (item.text||'Вложения')+(item.datetime_local?' · '+item.datetime_local.replace('T',' ')+' МСК':'')+
        (item.status==='paused'?' · на паузе':'');
      row.append(text);
      if(attachments&&Array.isArray(item.attachments)&&['note','todo','reminder'].includes(item.type)){
        const holder=document.createElement('div'),base={note:'/api/notes',todo:'/api/todos',reminder:'/api/reminders'}[item.type];
        if(typeof window._noteAttachPreview==='function')holder.innerHTML=window._noteAttachPreview(item,base,true);
        else item.attachments.forEach(file=>{if(typeof file?.id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(file.id))holder.append(button(String(file.name||'Вложение'),()=>window.downloadAttach?.(base,item.id,file.id,file.name)));});
        row.append(holder);
      }
      if(item.type==='todo')row.append(button(item.done?'Вернуть в работу':'✓ Выполнить',()=>guarded(async()=>{
        await request('/api/todo_done/'+item.id,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({done:!item.done})});
        await load();if(live())status.textContent=item.done?'Задача снова активна':'Задача выполнена';
      })));
      row.append(button('Открыть',()=>R.goto(item.type,item.id).catch(e=>notify(e.message))),
        button('Убрать связь',()=>guarded(async()=>{
          await request('/api/records/'+kind+'/'+id+'/links',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:item.type,id:item.id})});
          R.summaryDrop();await load();if(live())status.textContent='Связь убрана. Сама запись сохранена.';
        })));
      parent.append(row);
    }
    async function renderItems(){
      const items=Array.isArray(data.items)?data.items:[],tasksList=items.filter(x=>['todo','shared_item'].includes(x.type));
      for(const rows of [ticketRows,taskRows,reminderRows,otherRows])rows.replaceChildren();
      progress.textContent='Готово: '+tasksList.filter(x=>x.done).length+' из '+tasksList.length;
      tasksList.forEach(item=>rowFor(item,taskRows));
      items.filter(x=>x.type==='reminder').forEach(item=>rowFor(item,reminderRows));
      const docs=items.filter(x=>['note','todo','reminder'].includes(x.type)&&Array.isArray(x.attachments)&&x.attachments.length);
      docs.forEach(item=>rowFor(item,ticketRows,true));
      items.filter(x=>!tasksList.includes(x)&&x.type!=='reminder'&&!docs.includes(x)).forEach(item=>rowFor(item,otherRows));
      const own=isPlan&&Array.isArray(data.event.attachments)&&data.event.attachments.length;
      if(own&&typeof window._noteAttachPreview==='function'){const holder=document.createElement('div');holder.innerHTML=window._noteAttachPreview({id,attachments:data.event.attachments},'/api/todos',true);ticketRows.prepend(holder);}
      if(!docs.length&&!own)ticketRows.textContent='Билетов и документов пока нет';
      if(!items.some(x=>x.type==='reminder'))reminderRows.textContent='Напоминаний пока нет';
      if(!otherRows.childElementCount)otherRows.textContent='Других связанных записей пока нет';
      const queue=await window.NPWorkspace?.operations?.().catch(()=>[])||[];
      if(live()){
        const n=queue.filter(x=>x.body?.link_to?.type===kind&&x.body.link_to.id===id).length;
        pending.textContent=n?'Связанные записи в очереди: '+n+'. Проверь «Мои черновики и очередь», если связь прервалась.':'';
      }
    }
    async function load(){
      const fresh=await request(endpoint,{cache:'no-store'});
      if(!live())return;
      data=fresh;paintEvent();await renderItems();
    }
    async function sourceKey(){
      const result=await request('/api/records/'+kind+'/'+id+'/prepare-link',{method:'POST'});
      if(!live())throw Error('Карточка закрыта');
      if(typeof result.key!=='string')throw Error('Связь не подтверждена');
      return {type:kind,id,key:result.key};
    }
    async function create(kind,body,uploads=[]){
      if(!live()||!window.NPWorkspace?.createEventRecord)throw Error('Открой MiniApp заново');
      const link_to=await sourceKey();
      const result=await window.NPWorkspace.createEventRecord(kind,{...body,link_to},uploads);
      if(!live())return result;
      R.summaryDrop();
      if(result.queued){await renderItems();status.textContent='Сохранено на устройстве · ждёт отправки';}
      else {
        try{await load();if(live())status.textContent='Запись сохранена и связана с событием.';}
        catch(_){if(live())status.textContent='Запись сохранена. Обнови карточку, чтобы увидеть её.';}
      }
      return result;
    }
    tickets.insertBefore(button('Прикрепить файлы',()=>guarded(async()=>{
      const uploads=Array.from(files.files||[]);if(!uploads.length)throw Error('Выбери билет или документ');
      if(!data)throw Error('Сначала загрузи событие');
      const saved=await create('note',{text:'Билеты и документы: '+data.event.text,tags:[]},uploads);
      if(saved?.ok&&live())files.value='';
    })),ticketRows);
    tasks.insertBefore(button('Добавить задачу',()=>guarded(async()=>{
      const text=taskInput.value.trim();if(!text)throw Error('Напиши, что нужно подготовить');
      const saved=await create('todo',{text,list:'default'});
      if(saved?.ok&&live())taskInput.value='';
    })),taskRows);
    reminders.insertBefore(button('Создать напоминание о выходе',()=>guarded(async()=>{
      if(!data)throw Error('Сначала загрузи событие');
      const when=refreshDeparture();if(!when||!Number.isFinite(Date.parse(when+'+03:00'))||Date.parse(when+'+03:00')<=Date.now())throw Error('Время выхода должно быть в будущем');
      if(isPlan&&data.event.day&&when.slice(0,10)>data.event.day)throw Error('Выход не может быть позже даты плана');
      const fresh=await request(endpoint,{cache:'no-store'});
      if(!live())return;
      if(fresh.event.datetime!==data.event.datetime||fresh.event.day!==data.event.day||fresh.event.text!==data.event.text){
        data=fresh;explicit.value='';paintEvent();await renderItems();throw Error('Событие или план изменились. Проверь время выхода.');
      }
      const text='Выходить: '+data.event.text;
      if(fresh.items.some(x=>x.type==='reminder'&&x.text===text&&x.datetime_local===when))throw Error('Такое напоминание уже связано с событием');
      const queue=await window.NPWorkspace?.operations?.().catch(()=>[])||[];
      if(queue.some(x=>x.body?.link_to?.type===kind&&x.body.link_to.id===id&&x.body?.text===text&&x.body?.datetime===when))throw Error('Такое напоминание уже есть в очереди');
      await create('reminder',{text,datetime:when});
    })),reminderRows);
    try{await load();if(live())status.textContent='';}catch(error){if(live())status.textContent=error.message;}
  };
  R.open=async function(type,id) {
    if(type==='calendar_event')return R.eventPreparation(id);
    R.summaryDrop();
    const box=sheet('Связанные записи'),message=document.createElement('p');message.textContent='Загрузка…';box.append(message);
    try {
      const data=await request('/api/records/'+type+'/'+id+'/links');if(!box.isConnected)return;message.textContent=data.items.length?'':'Связанных записей пока нет';
      data.items.forEach(item=>{
        const row=document.createElement('div');row.className='workspace-card';const text=document.createElement('p');text.textContent=(item.type==='shared_item' ? (item.list_title || 'Общий список')+' → ' : '')+LABELS[item.type]+' №'+item.id+' · '+(item.text || 'Вложения')+eventCaption(item);
        row.append(text,button('Открыть',()=>R.goto(item.type,item.id).catch(e=>notify(e.message))),button('Убрать связь',async()=>{
          try{await request('/api/records/'+type+'/'+id+'/links',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:item.type,id:item.id})});R.open(type,id);}catch(e){notify(e.message);}
        }));box.append(row);
      });
      box.append(button('Связать с записью',()=>pick(type,id)));
      if(type!=='reminder')box.append(button('Создать напоминание',async()=>{
        try{const source=await request('/api/records/'+type+'/'+id);$('records-sheet')?.remove();await R.remind(type,id,source.record.text || 'Вернуться к записи №'+id);}catch(e){notify(e.message);}
      }));
    }catch(e){message.textContent=e.message;}
  };
  async function pick(type,id,afterLink=()=>R.open(type,id)) {
    const box=sheet('Выбрать связанную запись'),input=document.createElement('input');input.type='search';input.placeholder='Найти по тексту';input.setAttribute('aria-label','Найти связанную запись');box.append(input);
    const rows=document.createElement('div');box.append(rows);window._focusField(input);
    try{
      const data=await request('/api/records/candidates');if(!box.isConnected)return;
      function draw(){rows.replaceChildren();const query=input.value.trim().toLocaleLowerCase();const matches=data.items.filter(x=>!(x.type===type&&x.id===id)&&(x.text || '').toLocaleLowerCase().includes(query));
        matches.slice(0,100).forEach(item=>rows.append(button((item.type==='shared_item' ? (item.list_title || 'Общий список')+' → ' : '')+LABELS[item.type]+' №'+item.id+' · '+(item.text || 'Вложения').slice(0,140)+eventCaption(item),async()=>{
          try{await request('/api/records/'+type+'/'+id+'/links',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:item.type,id:item.id})});afterLink();}catch(e){notify(e.message);}
        })));
        if(!matches.length)rows.textContent='Записей не найдено';else if(matches.length>100){const text=document.createElement('p');text.textContent='Уточнить запрос, чтобы найти остальные записи';rows.append(text);}
      }input.oninput=draw;draw();
    }catch(e){rows.textContent=e.message;}
  }
  // OCR content is data, never an assistant command. Only explicit labels are classified.
  R.ocrDraftItems=function(value) {
    if(typeof value!=='string' || !value.trim())throw Error('Нет распознанного текста');
    const items=[],types={'задача':'todo','заметка':'note','напоминание':'reminder','расход':'expense','купить':'shop'};
    let plain=[];
    const add=item=>{
      if(item.text.length>3000)throw Error('Сократить текст одной записи до 3000 символов');
      if(items.length>=10)throw Error('Выбрать не более 10 записей за один раз');
      items.push(item);
    };
    const flush=()=>{if(plain.length){const text=plain.join('\n').trim();if(text)add({type:'note',text});plain=[];}};
    for(const line of value.replace(/\r\n?/g,'\n').split('\n')){
      const match=line.match(/^\s*(?:[-•]\s+)?(Задача|Заметка|Напоминание|Расход|Купить)\s*:\s*(\S.*)$/i);
      if(!match){plain.push(line);continue;}
      flush();
      const item={type:types[match[1].toLowerCase()],text:match[2].trim()};
      if(item.type==='reminder'){
        const date=item.text.match(/^(\d{2})\.(\d{2})\.(20\d{2})\s+(\d{2}):(\d{2})\s+[—–-]\s+(\S.*)$/);
        if(date){
          const [,day,month,year,hour,minute,text]=date,iso=year+'-'+month+'-'+day+'T'+hour+':'+minute;
          const parsed=new Date(iso+'Z');
          if(Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,16)===iso){item.when=iso;item.text=text.trim();}
        }
      }else if(item.type==='expense'){
        const amount=item.text.match(/^(\d{1,7})(?:[,.](\d{1,2}))?\s*(?:₽|руб(?:\.)?)\s+[—–-]\s+(\S.*)$/i);
        if(amount){
          const cents=Number(amount[1])*100+Number((amount[2] || '').padEnd(2,'0'));
          if(cents>0){item.amount=cents/100;item.text=amount[3].trim();}
        }
      }
      add(item);
    }
    flush();
    return items;
  };
  R.extractOcrDrafts=async function(source) {
    if(typeof source!=='string' || !source.trim() || source.length>6000)throw Error('Выбрать непустой фрагмент до 6000 символов');
    if(!confirm('Передать только этот распознанный текст внешнему ИИ (Groq; при необходимости OpenRouter)? Не отправляй конфиденциальные данные. Записи автоматически не сохраняются.'))return null;
    const response=await request('/api/records/ocr-drafts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:source,consent:true})});
    if(!Array.isArray(response.items) || !response.items.length || response.items.length>10)throw Error('Некорректные черновики');
    return response.items.map(x=>{
      if(!x || !['note','todo','reminder','expense','shop'].includes(x.type) || typeof x.text!=='string' || !x.text.trim() || x.text.length>2000 || !source.includes(x.text))throw Error('Некорректные черновики');
      const item={type:x.type,text:x.text,needs_review:true,review_reason:'Проверь тип и данные по исходному документу'};
      if(x.when!==undefined){
        if(x.type!=='reminder' || typeof x.when!=='string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(x.when))throw Error('Некорректная дата');
        item.when=x.when;
      }
      if(x.amount!==undefined){
        if(x.type!=='expense' || typeof x.amount!=='number' || !Number.isFinite(x.amount) || x.amount<=0 || x.amount>=10000000)throw Error('Некорректная сумма');
        item.amount=x.amount;
      }
      return item;
    });
  };
  R.openOcrDraft=function(value) {
    let items;
    try{items=R.ocrDraftItems(value);}catch(e){notify(e.message);return false;}
    return R.openOcrItems(items);
  };
  R.openOcrItems=function(items) {
    const go=$('qadd-go'),input=$('qadd-in'),overlay=$('qadd-ov'),mic=$('qadd-mic');
    const busy=()=>!go || !input || !overlay || go.disabled || input.disabled || mic?.disabled ||
      window._qaMicStarting || window._qaRec?.state==='recording';
    const occupied=()=>!!(input.value.trim() || window._qaItems?.length || window._qaFiles?.length || window._qaAnswer);
    const saved=()=>Object.entries(window.NPWorkspace?.drafts?.() || {}).some(([id,draft])=>id==='qadd-ov' || id.startsWith('qadd-ov:') || draft?.root==='qadd-ov');
    if(typeof window.qaddOpen!=='function' || typeof window._qaRender!=='function' || busy()){
      notify('Дождаться завершения текущей операции');return false;
    }
    if(occupied() || saved()){notify('Сначала завершить текущий черновик быстрого добавления');return false;}
    window.qaddOpen({autoVoice:false});
    if(busy() || occupied()){notify('Сначала завершить текущий черновик быстрого добавления');return false;}
    // Do not copy OCR into the command field; the next explicit Save uses creation APIs.
    window._qaQuickMode='auto';window._qaQuickSharedId=null;window._qaNoAi=false;
    window._qaItems=items;window._qaRender();
    window.NPWorkspace?.snapshot(overlay,true);
    $('records-sheet')?.remove();
    return true;
  };
  R.canRead=function(att){return !!att && ((att.mime || '').startsWith('image/') || att.mime==='application/pdf' || /\.pdf$/i.test(att.name || ''));};
  R.ocrButton=function(base,id,att){if(!R.canRead(att))return '';const type=base==='/api/todos'?'todo':base==='/api/reminders'?'reminder':'note';
    return '<button type="button" class="record-ocr-btn" aria-label="Распознать текст из '+esc(att.name || 'вложения')+'" title="Распознать текст из '+esc(att.name || 'вложения')+'" onclick="event.stopPropagation();event.preventDefault();NPRecords.ocr(\''+type+'\','+Number(id)+',this.dataset.aid,this.dataset.name,this.dataset.pdf===\'true\')" data-aid="'+esc(att.id)+'" data-pdf="'+(att.mime==='application/pdf' || /\.pdf$/i.test(att.name || ''))+'" data-name="'+esc(att.name || 'Вложение')+'"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 3H4a1 1 0 0 0-1 1v4m13-5h4a1 1 0 0 1 1 1v4M3 16v4a1 1 0 0 0 1 1h4m13-5v4a1 1 0 0 1-1 1h-4M8 8h8M8 12h8M8 16h5"/></svg><span>Текст</span></button>';
  };
  R.ocr=function(type,id,aid,name,isPdf=false) {
    const box=sheet('Текст из вложения');
    box.classList.add('record-ocr-sheet');
    const style=document.createElement('style');
    style.textContent=`.record-ocr-sheet .record-ocr-preview{display:block;max-width:100%;max-height:18dvh;object-fit:contain;margin:8px 0}.record-ocr-sheet [data-ocr-result]{display:flex;flex-direction:column;gap:8px}.record-ocr-sheet .record-ocr-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}.record-ocr-sheet .record-ocr-actions button{width:100%;margin:0;min-width:0;box-sizing:border-box;white-space:normal;padding:8px 6px;font-size:14px}.record-ocr-sheet .record-ocr-primary{background:var(--btn);color:var(--btn-text);border-color:var(--btn)}.record-ocr-sheet [data-ocr-result] textarea{width:100%;min-height:84px;height:clamp(84px,18dvh,160px);box-sizing:border-box;resize:vertical;font:inherit;line-height:1.4;background:var(--secondary);color:var(--text);border:1px solid var(--border);border-radius:10px;padding:10px;caret-color:var(--text)}.record-ocr-sheet [data-ocr-result] p{margin:0;font-size:12px;color:var(--hint)}`;
    box.append(style);
    const pdf=isPdf || /\.pdf$/i.test(name),range=document.createElement('div'),start=document.createElement('input'),end=document.createElement('input');
    if(pdf){const title=document.createElement('p');title.textContent=name;box.append(title);}
    else {
      const preview=document.createElement('img'),base={note:'/api/notes',todo:'/api/todos',reminder:'/api/reminders'}[type];
      preview.className='record-ocr-preview';preview.alt='Вложение для распознавания';
      preview.src=window._attachUrl ? window._attachUrl(base,id,aid) : base+'/'+id+'/attach/'+encodeURIComponent(aid);
      box.append(preview);
    }
    [start,end].forEach(node=>{node.type='number';node.min='1';node.value='1';node.style.width='70px';});
    if(pdf){const label=document.createElement('label');label.textContent='Страницы с ';start.setAttribute('aria-label','Первая страница');end.setAttribute('aria-label','Последняя страница');label.append(start,document.createTextNode(' по '),end);range.append(label);const hint=document.createElement('p');hint.textContent='До 3 страниц за раз';range.append(hint);box.append(range);}
    const status=document.createElement('p');status.setAttribute('role','status');box.append(status);
    const run=button('Распознать',async()=>{
      const first=Number(start.value),last=Number(end.value);
      if(!Number.isInteger(first)||!Number.isInteger(last)||first<1||last<first||last-first>=3){status.textContent='Выбрать от 1 до 3 страниц';return;}
      run.disabled=true;status.textContent='Распознаю текст…';
      try{
        const data=await request('/api/records/'+type+'/'+id+'/attachments/'+encodeURIComponent(aid)+'/text',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({start:first,end:last})});
        if(!box.isConnected)return;
        box.querySelector('[data-ocr-result]')?.remove();const result=document.createElement('div');result.dataset.ocrResult='';
        const area=document.createElement('textarea');area.value=data.text || '';area.setAttribute('aria-label','Распознанный текст');area.rows=4;
        const toForm=mode=>{
          if(!area.value.trim()){notify('Нет распознанного текста');return;}
          const value=area.value;
          if(window._qcSaving || window._qcAttachBusy || window._voiceBusy || window._mediaRec?.state==='recording'){notify('Дождаться завершения сохранения');return;}
          window.qcOpen(mode,{focus:false});const field=$('qc-text');if(field.value.trim() && !confirm('Добавить распознанный текст к текущему черновику?'))return;
          field.value=field.value.trim()?field.value+'\n\n'+value:value;field.dispatchEvent(new Event('input',{bubbles:true}));$('records-sheet')?.remove();window._focusField(field);
        };
        const draftButton=button('В черновики',()=>R.openOcrDraft(area.value));
        if(data.truncated)draftButton.disabled=true;
        const draftHint=document.createElement('p');draftHint.textContent='Локально, без ИИ. Явные строки «Задача:», «Заметка:», «Напоминание:», «Расход:», «Купить:» станут отдельными черновиками. Остальной текст — заметкой. Даты и суммы проверить перед сохранением.';
        const aiButton=button('В черновики с ИИ',async()=>{
          const source=area.value;
          if(data.truncated || aiButton.disabled)return;
          const previousStatus=status.textContent;
          aiButton.disabled=true;draftButton.disabled=true;run.disabled=true;
          status.textContent='ИИ выделяет черновики…';
          try{
            const items=await R.extractOcrDrafts(source);
            if(!result.isConnected || area.value!==source){if(result.isConnected)status.textContent='Текст изменился: запусти разбор заново';return;}
            if(items===null){status.textContent=previousStatus;return;}
            if(!R.openOcrItems(items))status.textContent='Черновики не перенесены: заверши текущее быстрое добавление';
          }catch(e){if(result.isConnected)status.textContent=e.message;}
          finally{aiButton.disabled=!!data.truncated;draftButton.disabled=!!data.truncated;run.disabled=false;}
        });
        aiButton.disabled=!!data.truncated;
        aiButton.classList.add('record-ocr-primary');
        const aiHint=document.createElement('p');aiHint.textContent='ИИ выделяет отдельные фрагменты документа, не обязательно весь текст. Проверь все предложенные записи. Передача текста — только после согласия.';
        const actions=document.createElement('div');actions.className='record-ocr-actions';
        actions.append(draftButton,aiButton);
        result.append(actions,area,draftHint,aiHint);
        result.append(button('Скопировать',()=>window.copyNoteText(area.value)),button('В заметку',()=>toForm('note')),button('В задачу',()=>toForm('todo')),button('Перевести',()=>{
          const value=area.value;if(!value.trim()){notify('Нет распознанного текста');return;}
          window.showTab('translator');window.NPWorkspace?.formOpened('translator-list');
          const field=$('translator-input');if(!field){notify('Не удалось открыть переводчик');return;}
          if(field.value.trim() && field.value!==value && !confirm('Заменить текущий текст переводчика?'))return;
          field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));$('records-sheet')?.remove();window._focusField(field);
        }));box.append(result);status.textContent=data.truncated?'Текст страницы обрезан: выбрать меньший фрагмент':data.text?'Проверить текст перед сохранением':'На выбранных страницах текст не найден';
      }catch(e){status.textContent=e.message;}finally{run.disabled=false;}
    });box.append(run);
  };
  document.addEventListener('keydown',event=>{
    const modal=$('records-sheet');if(!modal)return;if(event.key==='Escape'){modal.remove();return;}
    if(event.key==='Tab'){const nodes=Array.from(modal.querySelectorAll('button,input,textarea,select')).filter(n=>!n.disabled&&!n.hidden);const index=nodes.indexOf(document.activeElement);if(nodes.length && (event.shiftKey&&index<=0 || !event.shiftKey&&index===nodes.length-1)){event.preventDefault();nodes[event.shiftKey?nodes.length-1:0].focus();}}
  });
})();

/* Online meme gallery: infinite server-driven feed, with no durable local media. */
(function () {
  'use strict';
  const M = window.NPMemes = {items:[],page:1,seen:new Set(),refreshExhausted:false,autoCursor:0,feedSignature:null,entryEpoch:0,feedLoading:false,feedError:false,renderedCount:0};
  const FEED_QUERIES = ['смешные мемы','новые мемы','смешные картинки мемы','приколы и мемы','интернет мемы','забавные мемы','актуальные мемы','популярные мемы'];
  const FEED_HISTORY_LIMIT = 2000;
  const $ = id => document?.getElementById(id);
  const uid = () => window.Telegram?.WebApp?.initDataUnsafe?.user?.id;
  let sequence=0, account=uid(), controller, timer, active=false, player, playSequence=0, copyAsset, copying, feedObserver=null, feedScroll=null;
  let mediaObserver=null, mediaScroll=null;
  const visibleMedia=new Set();
  const notify = message => window.toast?.(message);
  function action(label, fn) { const button=document.createElement('button');button.type='button';button.textContent=label;button.onclick=fn;return button; }
  function settings() { return {q:($('memes-search')?.value || '').trim(),kind:$('memes-kind')?.value || 'image'}; }
  // Постнов Никита
  // Храним только короткие идентификаторы уже увиденных мемов и курсор выдачи, не файлы, URL и текст запроса.
  function feedFingerprint() {
    const s=settings(), source=s.kind+'\\0'+s.q.toLocaleLowerCase(), chars=Array.from(source);
    let h=2166136261;
    for(const c of chars){h=Math.imul(h^c.codePointAt(0),16777619)>>>0;}
    return h.toString(16).padStart(8,'0');
  }
  function feedStoreKey(owner) {
    return owner == null || owner === '' ? null : 'npcore_meme_feed_v2:'+String(owner);
  }
  function persistFeed() {
    const storageKey=feedStoreKey(uid());
    if(!storageKey || !M.feedSignature)return;
    const history=Array.from(M.seen).slice(-FEED_HISTORY_LIMIT);
    if(history.length!==M.seen.size)M.seen=new Set(history);
    try{localStorage.setItem(storageKey,JSON.stringify({version:2,signature:M.feedSignature,cursor:M.autoCursor,seen:history}));}catch(_){}
  }
  function restoreFeed() {
    const owner=uid(),signature=feedFingerprint();
    if(account===owner && M.feedSignature===signature)return;
    account=owner;M.feedSignature=signature;M.seen=new Set();M.autoCursor=0;M.page=1;M.refreshExhausted=false;
    const storageKey=feedStoreKey(owner);
    if(!storageKey)return;
    try{
      const saved=JSON.parse(localStorage.getItem(storageKey)||'null');
      if(!saved || saved.version!==2 || saved.signature!==signature)return;
      if(Number.isSafeInteger(saved.cursor) && saved.cursor>=0 && saved.cursor<=1000000)M.autoCursor=saved.cursor;
      if(Array.isArray(saved.seen))M.seen=new Set(saved.seen.filter(id=>typeof id==='string' && id.length>0 && id.length<=64).slice(-FEED_HISTORY_LIMIT));
    }catch(_){}
  }
  function resetFeed() {
    M.feedSignature=feedFingerprint();M.autoCursor=0;M.seen.clear();M.page=1;M.refreshExhausted=false;persistFeed();
  }
  function authURL(path) {
    const url=new URL(path,location.origin),auth=window._getInitData?.() || window.Telegram?.WebApp?.initData || '';
    if(auth)url.searchParams.set('tgauth',auth);return url.pathname+url.search;
  }
  function mediaURL(item,options={}) {
    const params=new URLSearchParams({token:item.token,...options});return authURL('/api/memes/online/media?'+params);
  }
  async function responseJSON(response) {
    const data=await response.json();if(!response.ok || data.ok===false)throw Error(data.error || data.detail || 'Источник недоступен');return data;
  }
  function source(item) { const url=item.source || item.url;if(window.Telegram?.WebApp?.openLink)window.Telegram.WebApp.openLink(url);else window.open(url,'_blank','noopener,noreferrer'); }
  function releasePlayer() {
    playSequence++;
    if(!player)return;
    if(player.node.tagName==='VIDEO')player.node.pause();
    if(player.status)player.status.textContent='';
    player.node.removeAttribute('src');
    if(player.preview && player.node.isConnected)player.node.replaceWith(player.preview);else player.node.remove();
    player=null;
  }
  // НП: Анимации и превью активируются только возле видимой области экрана.
  // После ухода GIF из области просмотра его загрузка прекращается.
  function mediaCardVisible(card) {
    if(!card.isConnected || !active || document.hidden)return false;
    const rect=card.getBoundingClientRect(),height=window.innerHeight || document.documentElement.clientHeight || 700;
    return rect.bottom > -120 && rect.top < height+120;
  }
  function activateMedia(card) {
    const img=card.querySelector('img[data-meme-media]');
    if(!img)return;
    if(!img.getAttribute('src') && img.dataset.memeSrc)img.src=img.dataset.memeSrc;
    visibleMedia.add(card);
  }
  function deactivateMedia(card) {
    visibleMedia.delete(card);
    const img=card.querySelector('img[data-meme-media]');
    if(img && img.dataset.memeKind==='gif')img.removeAttribute('src');
    if(player && card.contains(player.node))releasePlayer();
  }
  function updateVisibleMedia() {
    if(!active)return;
    const cards=$('memes-gallery')?.querySelectorAll('.meme-card') || [];
    for(const card of cards) {
      if(mediaCardVisible(card))activateMedia(card);
      else deactivateMedia(card);
    }
  }
  function stopMediaWatching() {
    mediaObserver?.disconnect();mediaObserver=null;
    if(mediaScroll){
      window.removeEventListener('scroll',mediaScroll);
      document.removeEventListener('scroll',mediaScroll,true);
      window.removeEventListener('resize',mediaScroll);
      mediaScroll=null;
    }
    for(const card of visibleMedia)deactivateMedia(card);
    visibleMedia.clear();
  }
  function watchMedia() {
    if(!active)return;
    if(typeof IntersectionObserver==='function'){
      if(!mediaObserver)mediaObserver=new IntersectionObserver(entries=>{
        for(const entry of entries) {
          if(!active || document.hidden)return;
          if(entry.isIntersecting)activateMedia(entry.target);
          else deactivateMedia(entry.target);
        }
      },{root:null,rootMargin:'120px 0px 120px 0px',threshold:0});
      $('memes-gallery')?.querySelectorAll('.meme-card').forEach(card=>mediaObserver.observe(card));
    }else{
      if(!mediaScroll){
        mediaScroll=()=>updateVisibleMedia();
        window.addEventListener('scroll',mediaScroll,{passive:true});
        document.addEventListener('scroll',mediaScroll,true);
        window.addEventListener('resize',mediaScroll,{passive:true});
      }
      updateVisibleMedia();
    }
  }
  function clearCopy() {copyAsset?.controller.abort();copyAsset=null;}
  function prepareCopy(item) {
    if(copyAsset?.item===item && copyAsset.owner===uid())return copyAsset;
    if(copying)return null;
    clearCopy();
    const entry={item,owner:uid(),controller:new AbortController()};copyAsset=entry;
    entry.promise=(async()=>{
      if(item.kind==='video')await resolved(item);
      if(item.embed_url)throw Error('Этот источник отдаёт плеер. Можно скопировать ссылку');
      const response=await fetch(mediaURL(item,item.kind==='video'?{}:{as_png:'true'}),{cache:'no-store',signal:entry.controller.signal});
      if(!response.ok)await responseJSON(response);
      const blob=await response.blob(),mime=item.kind==='video'?'video/mp4':'image/png';
      if(blob.type!==mime)throw Error('Формат не поддерживается буфером');
      if(blob.size>(item.kind==='video'?50:20)*1024*1024)throw Error('Файл слишком большой для копирования');
      if(entry.controller.signal.aborted || entry.owner!==uid())throw Error('Копирование отменено');
      entry.blob=blob;return blob;
    })().catch(error=>{if(copyAsset===entry)copyAsset=null;throw error;});
    entry.promise.catch(()=>{});return entry;
  }
  function copyAction(item) {
    const button=action(item.kind==='video'?'Копировать видео':item.kind==='gif'?'Копировать кадр':'Копировать картинку',()=>M.copy(item,button));
    button.dataset.memeCopy='1';
    // Prepare only the selected picture, never every search result or video.
    const warm=()=>{if(item.kind!=='video')prepareCopy(item);};
    button.addEventListener('pointerenter',warm);button.addEventListener('pointerdown',warm);button.addEventListener('focus',warm);
    return button;
  }
  function copyButtons(busy) {
    document.querySelectorAll('[data-meme-copy]').forEach(button=>{
      if(busy){button.dataset.copyLabel ||= button.textContent;button.textContent='Копирую…';}
      else {button.textContent=button.dataset.copyLabel || button.textContent;delete button.dataset.copyLabel;}
      button.disabled=busy;
    });
  }
  function safeEmbed(value) {
    const url=new URL(value);
    if(url.protocol!=='https:' || url.username || url.password || url.port || url.hash)throw Error('Неверная ссылка на плеер');
    if(!(url.hostname==='www.youtube-nocookie.com' && /^\/embed\/[A-Za-z0-9_-]{11}$/.test(url.pathname) ||
      url.hostname==='rutube.ru' && /^\/play\/embed\/[a-fA-F0-9]{32}\/$/.test(url.pathname) ||
      url.hostname==='player.vimeo.com' && /^\/video\/[0-9]{1,12}$/.test(url.pathname)))throw Error('Источник не поддерживает встроенный просмотр');
    // Rebuild the query so providers never receive app launch data or arbitrary parameters.
    url.search=url.hostname==='rutube.ru'?'':'?playsinline=1';return url.href;
  }
  M.form = function(mode) {
    const meme=mode==='meme';
    if($('qc-text'))$('qc-text').placeholder=meme?'Подпись к мему — если нужна':'Что записать?';
    if($('qc-voice-btn'))$('qc-voice-btn').style.display=meme?'none':'';
    if($('qc-attach-input'))$('qc-attach-input').accept=meme?'image/*,video/*':'';
  };
  // Kept only for recovering unfinished uploads made by the previous version.
  M.open = () => window.qcOpen('meme');
  M.leave = function() {
    active=false;sequence++;M.entryEpoch++;clearTimeout(timer);controller?.abort();unwatchFeed();stopMediaWatching();releasePlayer();clearCopy();
    M.items=[];M.renderedCount=0;M.feedLoading=false;M.feedError=false;
    $('online-meme-view')?.remove();
    $('memes-gallery')?.querySelectorAll('video').forEach(video=>{video.pause();video.removeAttribute('src');});
    $('memes-gallery')?.replaceChildren();if($('memes-count'))$('memes-count').textContent='';
  };
  window.addEventListener('pagehide',M.leave);
  document.addEventListener('visibilitychange',()=>{if(document.hidden){releasePlayer();stopMediaWatching();}else if(active)watchMedia();});
  M.changed = function() {
    sequence++;M.entryEpoch++;controller?.abort();clearCopy();clearTimeout(timer);unwatchFeed();stopMediaWatching();
    M.feedLoading=false;M.feedError=false;M.renderedCount=0;
    const gallery=$('memes-gallery');
    //НП: Очищаем прежнюю выдачу один раз, а не пересоздаём заглушку на каждый символ поиска.
    const needsRender=M.items.length>0 || !!(gallery && !gallery.querySelector('.empty'));
    M.items=[];resetFeed();
    if(needsRender)M.render();
    timer=setTimeout(()=>M.enter(),450);
  };
  M.browserSearch = function() {
    const {q,kind}=settings(),query=(q || 'смешные мемы')+(kind==='gif'?' GIF':kind==='video'?' видео':' мем');
    source({url:'https://www.google.com/search?'+new URLSearchParams({q:query,tbm:kind==='video'?'vid':'isch'})});
  };
  async function resolved(item) {
    if(item.direct || item.embed_url)return item;
    if(item.resolving)return item.resolving;
    item.resolving=(async()=>{
      const data=await responseJSON(await fetch('/api/memes/online/resolve?'+new URLSearchParams({token:item.token}),{cache:'no-store'}));
      if(data.embed_url)item.embed_url=safeEmbed(data.embed_url);
      else {item.token=data.token;item.url=data.url;item.direct=true;}return item;
    })().finally(()=>{delete item.resolving;});return item.resolving;
  }
  M.download = async function(item) {
    try{
      await resolved(item);if(item.embed_url)throw Error('Этот источник отдаёт плеер. Скачать видео можно у оригинала');const path=mediaURL(item,{download:'true'}),tg=window.Telegram?.WebApp;
      const ext=item.kind==='video'?'mp4':item.kind==='gif'?'gif':(new URL(item.url).pathname.match(/\.(png|jpg|jpeg|webp|avif)$/i)?.[1] || 'jpg');
      if(['android','ios'].includes(tg?.platform) && typeof tg.downloadFile==='function'){
        tg.downloadFile({url:new URL(path,location.origin).href,file_name:'meme.'+ext},ok=>{if(ok===false)notify('Скачивание отменено');});return;
      }
      const response=await fetch(path,{cache:'no-store'});if(!response.ok){await responseJSON(response);return;}
      const blob=await response.blob(),url=URL.createObjectURL(blob),a=document.createElement('a');
      a.href=url;a.download='meme.'+({'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp','image/avif':'avif','video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov'}[blob.type] || ext);
      document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(e){notify(e.message || 'Не удалось скачать. Открыть оригинал');}
  };
  M.copyLink = async function(item) {
    try{if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(item.url);else window.copyNoteText?.(item.url);notify('Ссылка скопирована');}
    catch(_){notify('Не удалось скопировать ссылку');}
  };
  M.copy = function(item,button) {
    if(copying)return copying;
    let entry,write;
    try{
      if(!navigator.clipboard?.write || !window.ClipboardItem)throw Error('Буфер изображений недоступен. Можно скачать или скопировать ссылку');
      if(item.kind==='video'){
        if(!window.ClipboardItem.supports?.('video/mp4'))throw Error('Этот браузер не копирует видеофайлы. Скачать видео или скопировать ссылку');
      }
      const mime=item.kind==='video'?'video/mp4':'image/png';
      button?.focus({preventScroll:true});entry=prepareCopy(item);
      // Call write synchronously inside the gesture; use a ready Blob when warmed.
      write=navigator.clipboard.write([new ClipboardItem({[mime]:entry.blob || entry.promise})]);
    }catch(e){notify(e.message || 'Не удалось скопировать. Можно скачать файл');return Promise.resolve();}
    copyButtons(true);
    copying=(async()=>{
      try{
        try{await write;}catch(error){
          // Some Chromium WebViews finish granting write permission after the first
          // rejection. Retry once only when permission is now explicitly granted.
          if(error.name!=='NotAllowedError')throw error;
          const permission=await navigator.permissions?.query?.({name:'clipboard-write'}).catch(()=>null);
          if(permission?.state!=='granted' || !document.hasFocus() || entry.owner!==uid() || entry.controller.signal.aborted)throw error;
          const blob=await entry.promise;await navigator.clipboard.write([new ClipboardItem({[blob.type]:blob})]);
        }
        await entry.promise;
        if(entry.owner===uid()&&!entry.controller.signal.aborted)notify(item.kind==='gif'?'Кадр GIF скопирован. Анимацию можно скачать':item.kind==='video'?'Видео скопировано':'Картинка скопирована');
      }catch(e){if(entry.owner===uid()&&!entry.controller.signal.aborted)notify(e.name==='NotAllowedError'?'Доступ к буферу закрыт. Можно скачать картинку или скопировать ссылку':e.message || 'Не удалось скопировать. Можно скачать файл');}
      finally{copying=null;copyButtons(false);}
    })();return copying;
  };
  M.play = async function(item,card) {
    releasePlayer();const ticket=playSequence,owner=uid();
    let status=card.querySelector('.meme-status');if(!status){status=document.createElement('p');status.className='meme-status';status.setAttribute('role','status');card.append(status);}status.textContent='Открываю видео…';
    const alive=()=>ticket===playSequence && card.isConnected && active && owner===uid();
    try{await resolved(item);if(!alive())return;
      let node;
      if(item.embed_url){
        node=document.createElement('iframe');node.className='meme-player';node.src=safeEmbed(item.embed_url);node.title=item.title || 'Видео-мем';node.allow='autoplay; fullscreen; picture-in-picture';node.allowFullscreen=true;
        node.setAttribute('sandbox','allow-scripts allow-same-origin allow-presentation');node.referrerPolicy='strict-origin-when-cross-origin';
        status.textContent='Нажать ▶ в плеере. Если источник недоступен — открыть оригинал.';
      }else{
        node=document.createElement('video');node.controls=true;node.playsInline=true;node.preload='metadata';node.src=mediaURL(item);node.setAttribute('aria-label',item.title || 'Видео-мем');
        node.onerror=()=>{if(alive())status.textContent='Видео не загрузилось у источника. Нажми «Оригинал» для просмотра на сайте.';};
        node.addEventListener('stalled',()=>{if(alive())status.textContent='Источник медленно отдаёт видео. Попробуй «Оригинал».';});
        node.onloadeddata=()=>{if(alive())status.textContent='';};
        status.textContent='Загружаю видео…';
      }
      const preview=card.querySelector('img');if(preview)preview.replaceWith(node);else card.prepend(node);player={node,preview,status};
      if(node.tagName==='VIDEO')node.play()?.catch(()=>{if(alive()&&!node.error)status.textContent='Нажать ▶ для просмотра';});
    }catch(e){if(alive()){status.textContent=e.message || 'Открыть видео у источника';notify(status.textContent);}}
  };
  M.view = function(item) {
    const old=$('online-meme-view');old?.remove();const wrap=document.createElement('div');wrap.id='online-meme-view';wrap.className='workspace-sheet';
    const box=document.createElement('div');box.className='workspace-sheet-box';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-label','Мем');
    const close=action('Закрыть',()=>{wrap.remove();});box.append(close);
    const image=document.createElement('img');image.src=mediaURL(item);image.alt=item.title || 'Мем';image.style.cssText='width:100%;height:auto;display:block;margin-top:12px';box.append(image);
    prepareCopy(item);
    const buttons=document.createElement('div');buttons.className='meme-actions';buttons.append(copyAction(item),action('Ссылка',()=>M.copyLink(item)),action('Скачать',()=>M.download(item)));box.append(buttons);
    wrap.append(box);wrap.onclick=e=>{if(e.target===wrap)wrap.remove();};document.body.append(wrap);close.focus();
  };
  //НП: Во время подгрузки не перерисовываем старые карточки, видео и положение прокрутки.
  function footerStatus() {
    const caption=$('memes-feed-status'), retry=$('memes-feed-retry'), footer=$('memes-feed-footer');
    if(footer)footer.setAttribute('aria-busy',M.feedLoading?'true':'false');
    if(caption)caption.textContent=M.feedLoading?'Загружаю следующие мемы…':
      M.feedError?'Ошибка загрузки. Нажми «Повторить».':
      M.refreshExhausted?'Новых мемов пока больше нет.':'';
    if(retry)retry.hidden=!M.feedError;
    const refresh=$('memes-refresh');
    if(refresh)refresh.disabled=false;
  }
  function unwatchFeed() {
    if(feedObserver){feedObserver.disconnect();feedObserver=null;}
    if(feedScroll){
      window.removeEventListener('scroll',feedScroll);
      document.removeEventListener('scroll',feedScroll,true);
      feedScroll=null;
    }
  }
  function nearFeedEnd() {
    if(!active || M.feedLoading || M.feedError || M.refreshExhausted || !M.items.length)return;
    const anchor=$('memes-feed-sentinel');
    if(anchor && anchor.getBoundingClientRect().top<=window.innerHeight+600)M.loadMore();
  }
  function watchFeed() {
    if(!active || M.feedLoading || M.feedError || M.refreshExhausted || !M.items.length)return;
    const anchor=$('memes-feed-sentinel');
    if(!anchor || feedObserver || feedScroll)return;
    if(typeof IntersectionObserver==='function'){
      feedObserver=new IntersectionObserver(entries=>{
        if(entries.some(entry=>entry.isIntersecting))M.loadMore();
      },{root:null,rootMargin:'0px 0px 600px 0px',threshold:0});
      feedObserver.observe(anchor);
    }else{
      //НП: Резерв для WebView без IntersectionObserver и для вложенных областей прокрутки.
      feedScroll=()=>nearFeedEnd();
      window.addEventListener('scroll',feedScroll,{passive:true});
      document.addEventListener('scroll',feedScroll,true);
    }
  }
  M.render = function(append=false) {
    const gallery=$('memes-gallery');if(!gallery)return;
    if(!append){
      stopMediaWatching();releasePlayer();gallery.querySelectorAll('video').forEach(video=>video.pause());
      gallery.replaceChildren();M.renderedCount=0;
    }
    for(const item of M.items.slice(M.renderedCount)){
      const card=document.createElement('article');card.className='meme-card';card.id='meme-'+item.id;
      if(item.preview_token || item.kind==='gif' && item.token){const image=document.createElement('img');image.dataset.memeMedia='1';image.dataset.memeKind=item.kind;image.dataset.memeSrc=mediaURL({token:item.kind==='gif'?item.token:item.preview_token});image.loading='lazy';if(item.kind!=='gif')image.decoding='async';image.alt=item.title || 'Мем';
        image.style.minHeight='120px';
        image.referrerPolicy='no-referrer';image.tabIndex=0;image.setAttribute('role','button');image.setAttribute('aria-label',item.kind==='video'?'Открыть видео':'Открыть мем крупно');
        image.onclick=()=>item.kind==='video'?M.play(item,card):M.view(item);image.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();image.click();}};
        image.onerror=()=>{image.alt='Превью недоступно. Открыть оригинал';};card.append(image);}
      const caption=document.createElement('p');caption.className='meme-caption';caption.textContent=item.title || 'Мем';card.append(caption);
      const buttons=document.createElement('div');buttons.className='meme-actions';
      if(item.kind==='video')buttons.append(action('Смотреть',()=>M.play(item,card)));
      if(item.kind!=='video' || !item.embed_url && navigator.clipboard?.write && window.ClipboardItem?.supports?.('video/mp4'))buttons.append(copyAction(item));
      buttons.append(action(item.kind==='video'?'Копировать ссылку':'Ссылка',()=>M.copyLink(item)),action(item.embed_url?'Скачать у источника':'Скачать',()=>item.embed_url?source(item):M.download(item)),action('Оригинал',()=>source(item)));
      card.append(buttons);gallery.append(card);
    }
    M.renderedCount=M.items.length;
    watchMedia();
    if(copying)copyButtons(true);
    if(!M.items.length){
      const empty=document.createElement('div');empty.className='empty';
      empty.textContent=M.feedLoading?'Подбираю мемы…':'Новых мемов пока нет';
      gallery.append(empty);
    }
    if($('memes-count'))$('memes-count').textContent=M.items.length || '';
    if($('memes-page'))$('memes-page').textContent='Страница '+M.page;
    if($('memes-prev'))$('memes-prev').disabled=M.page<=1;
    if($('memes-next'))$('memes-next').disabled=!M.items.length || M.page>=10;
    footerStatus();
  };
  //НП: «Обновить» начинает новую подборку сверху. Прокрутка запрашивает продолжение.
  M.refresh = () => M.enter();
  M.search = async function(page=1,fresh=false,queryOverride=null,automatic=false) {
    if(typeof currentTab!=='undefined' && currentTab!=='memes')return null;
    restoreFeed();
    active=true;releasePlayer();clearCopy();const ticket=++sequence,owner=uid(),selected=settings();clearTimeout(timer);controller?.abort();controller=new AbortController();const signal=controller.signal;
    if(queryOverride!==null)selected.q=queryOverride;
    if(!$('memes-status'))return;$('memes-status').textContent='Ищу…';
    const timeout=setTimeout(()=>{if(ticket===sequence && active){controller.abort();$('memes-status').textContent='Поиск отвечает долго. Повторить или открыть поиск в браузере';}},35000);
    try{
      if(navigator.onLine===false)throw Error('Для поиска мемов нужна связь');
      const response=await fetch('/api/memes/online/search?'+new URLSearchParams({...selected,page}),{cache:'no-store',signal});
      const data=await responseJSON(response);if(ticket!==sequence || owner!==uid() || !active)return;
      if(!Array.isArray(data.items))throw Error('Поиск вернул неверный ответ');
      // Постнов Никита
      // При обновлении ищем новые результаты, переходя через страницы с повторами.
      const incoming=fresh?data.items.filter(item=>!M.seen.has(item.id)):data.items;
      if(fresh && !incoming.length) {
        if(automatic)return false;
        if(page<10)return M.search(page+1,true);
        M.refreshExhausted=true;
        if($('memes-refresh'))$('memes-refresh').disabled=true;
        $('memes-status').textContent='Новых мемов больше нет. Измени поисковый запрос.';
        return;
      }
      M.items=incoming;M.page=page;
      for(const item of incoming)M.seen.add(item.id);
      if(!fresh || automatic)M.refreshExhausted=false;
      persistFeed();
      M.render();
      $('memes-status').textContent=M.items.length?'':'Мемы не найдены. Попробовать другой запрос';
      return true;
    }catch(e){
      if(ticket!==sequence || !active || owner!==uid() || e.name==='AbortError')return null;
      // Постнов Никита
      // При ошибке поиска сохраняем предыдущую подборку и номер страницы.
      $('memes-status').textContent=(e.message || 'Нет связи. Повторить поиск')
        + (M.items.length ? ' · Предыдущие мемы сохранены.' : '');
      return null;
    }
    finally{clearTimeout(timeout);}
  };
  //НП: Следующую порцию берём с сервера по истории аккаунта без замены старой ленты.
  M.loadMore = async function() {
    if(!active || M.feedLoading || M.feedError || M.refreshExhausted ||
       typeof currentTab!=='undefined' && currentTab!=='memes')return;
    unwatchFeed();
    const ticket=++sequence, epoch=M.entryEpoch, owner=uid(), selected=settings();
    M.feedLoading=true;footerStatus();
    controller?.abort();controller=new AbortController();
    const signal=controller.signal;
    const timeout=setTimeout(()=>{if(ticket===sequence&&active)controller.abort();},55000);
    try{
      if(navigator.onLine===false)throw Error('Для поиска мемов нужна связь');
      const response=await fetch('/api/memes/online/feed',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...selected,seen:Array.from(M.seen).slice(-FEED_HISTORY_LIMIT)}),
        cache:'no-store',signal
      });
      const data=await responseJSON(response);
      if(ticket!==sequence || epoch!==M.entryEpoch || !active || owner!==uid() ||
         typeof currentTab!=='undefined' && currentTab!=='memes')return;
      if(!Array.isArray(data.items))throw Error('Неверный ответ сервера');
      const ids=new Set(M.items.map(item=>item.id));
      const incoming=data.items.filter(item=>item && typeof item.id==='string' &&
        !ids.has(item.id) && !M.seen.has(item.id) && (ids.add(item.id),true));
      const previous=M.items.length;
      for(const item of incoming)M.seen.add(item.id);
      M.items.push(...incoming);M.page=Number(data.page)||M.page;
      M.refreshExhausted=!!data.exhausted || !incoming.length;
      persistFeed();M.render(previous>0);
      if($('memes-status'))$('memes-status').textContent=M.items.length?'':'Пока новых мемов нет. Попробуй позже или измени запрос.';
    }catch(error){
      if(ticket!==sequence || epoch!==M.entryEpoch || !active || owner!==uid())return;
      M.feedError=true;
      if($('memes-status') && !M.items.length)
        $('memes-status').textContent=error.name==='AbortError'?'Поиск отвечает долго. Повторить попытку':
          error.message || 'Не удалось загрузить мемы';
    }finally{
      clearTimeout(timeout);
      if(ticket===sequence){
        M.feedLoading=false;
        footerStatus();watchFeed();
      }
    }
  };
  M.retryLoad = function() {
    if(!active || M.feedLoading)return;
    M.feedError=false;
    return M.loadMore();
  };
  M.enter = function() {
    restoreFeed();
    M.entryEpoch++;sequence++;controller?.abort();unwatchFeed();clearTimeout(timer);
    active=true;stopMediaWatching();M.items=[];M.renderedCount=0;M.feedLoading=false;M.feedError=false;M.refreshExhausted=false;
    M.render();
    if($('memes-status'))$('memes-status').textContent='Подбираю новые мемы…';
    return M.loadMore();
  };
  window.loadMemes = () => M.enter();
  document.addEventListener('keydown',event=>{
    const view=$('online-meme-view');if(!view)return;
    if(event.key==='Escape'){view.remove();$('memes-search')?.focus();}
    if(event.key==='Tab'){const nodes=Array.from(view.querySelectorAll('button'));const index=nodes.indexOf(document.activeElement);
      if(event.shiftKey && index<=0 || !event.shiftKey && index===nodes.length-1){event.preventDefault();nodes[event.shiftKey?nodes.length-1:0]?.focus();}}
  });
})();


/* NP_RECORD_QUICK_V1 — account-scoped, non-destructive record tools. */
(function(){
  'use strict';
  const kinds={note:{tab:'notes',prefix:'note-',cache:'_notesCache',label:'Заметки'},todo:{tab:'todos',prefix:'todo-',cache:'_todosCache',label:'Задачи'},reminder:{tab:'reminders',prefix:'rem-',cache:'_remsCache',label:'Напоминания'}};
  const modes={note:[['all','Все'],['pinned','Закреплённые'],['template','Шаблоны'],['untagged','Без тегов']],todo:[['all','Все'],['open','Активные'],['done','Выполненные'],['overdue','Просроченные'],['today','На сегодня'],['tomorrow','На завтра'],['week','Ближайшие 7 дней'],['no_deadline','Без срока'],['high','Высокий приоритет'],['pinned','Закреплённые'],['template','Шаблоны']],reminder:[['all','Все'],['active','Активные'],['paused','На паузе'],['completed','Выполненные'],['template','Шаблоны'],['pinned','Закреплённые']]};
  const key='record_quick_v1', $=id=>document.getElementById(id);
  const el=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
  const button=(text,fn)=>{const n=el('button',text);n.type='button';n.onclick=fn;return n;};
  const validId=id=>Number.isSafeInteger(id)&&id>0;
  const empty=()=>({query:'',mode:'all',files:false});
  let uid=0,state=null,panel,css,kind=null,queued=false,observer,controls,rendered='',stopped=false;
  function identity(){
    const a=Number(window.Telegram?.WebApp?.initDataUnsafe?.user?.id)||0,b=Number(window.NPCoreAndroidUid)||0;
    return a>0&&Number.isSafeInteger(a)&&(!b||a===b)?a:0;
  }
  function own(){return !stopped&&uid>0&&identity()===uid&&!!window.NPNextPersonalStorage;}
  function refs(value,limit){return Array.isArray(value)?[...new Set(value.filter(validId))].slice(0,limit):[];}
  function sanitize(k,v){
    return {query:typeof v?.query==='string'?v.query.slice(0,160):'',mode:modes[k].some(x=>x[0]===v?.mode)?v.mode:'all',files:v?.files===true};
  }
  function normalize(raw){
    const out={filters:{},saved:{},pins:{},recent:{},templates:refs(raw?.templates,100)};
    for(const k of Object.keys(kinds)){
      out.filters[k]=sanitize(k,raw?.filters?.[k]);out.pins[k]=refs(raw?.pins?.[k],100);out.recent[k]=refs(raw?.recent?.[k],20);
      out.saved[k]=Array.isArray(raw?.saved?.[k])?raw.saved[k].filter(v=>v&&typeof v.name==='string'&&v.name.trim()).slice(0,12).map(v=>({name:v.name.trim().slice(0,48),filter:sanitize(k,v.filter)})):[];
    }
    return out;
  }
  function persist(){if(own())window.NPNextPersonalStorage.setItem(key,JSON.stringify(state));}
  function cache(k){return own()&&Array.isArray(window[kinds[k].cache])?window[kinds[k].cache]:[];}
  function item(k,id){return cache(k).find(v=>Number(v.id)===id);}
  function pinned(k,r){return k==='note'?!!r.pinned:state.pins[k].includes(Number(r.id));}
  function template(k,r){return k==='note'?(Array.isArray(r.tags)&&r.tags.some(t=>String(t).toLowerCase()==='шаблон')):k==='reminder'?!!r.tpl:state.templates.includes(Number(r.id));}
  function deadline(v){if(typeof v==='number')return v*1000;if(typeof v!=='string'||!v)return NaN;return Date.parse(/Z$|[+-]\d\d:\d\d$/.test(v)?v:v+'+03:00');}
  function dayBounds(now=Date.now()){
    const day=86400000,offset=10800000;
    const start=Math.floor((now+offset)/day)*day-offset;
    return {start,tomorrow:start+day,afterTomorrow:start+2*day,week:start+7*day};
  }
  function matches(k,r,f){
    if(!r)return false;
    const attachments=Array.isArray(r.attachments)?r.attachments:[];
    if(f.files&&!attachments.length)return false;
    if(f.query.trim()){
      const hay=[r.text,r.list,...(Array.isArray(r.tags)?r.tags:[]),...attachments.map(a=>a?.name)].map(v=>String(v||'').toLocaleLowerCase('ru')).join(' ');
      if(!f.query.trim().toLocaleLowerCase('ru').split(/\s+/).every(v=>hay.includes(v)))return false;
    }
    switch(f.mode){
      case 'pinned':return pinned(k,r);
      case 'template':return template(k,r);
      case 'untagged':return !(r.tags||[]).length;
      case 'open':return !r.done;
      case 'done':return !!r.done;
      case 'high':return r.priority==='high'&&!r.done;
      case 'overdue':return !r.done&&deadline(r.deadline_at)<Date.now();
      case 'today':case 'tomorrow':case 'week':{
        const d=deadline(r.deadline_at),b=dayBounds();
        return !r.done&&Number.isFinite(d)&&d>=(f.mode==='tomorrow'?b.tomorrow:b.start)&&d<(f.mode==='today'?b.tomorrow:f.mode==='tomorrow'?b.afterTomorrow:b.week);
      }
      case 'no_deadline':return !r.done&&!Number.isFinite(deadline(r.deadline_at));
      case 'active':case 'paused':case 'completed':return !r.tpl&&r.status===f.mode;
      default:return true;
    }
  }
  function filtered(k){const f=state?.filters?.[k];return !!(own()&&f&&(f.mode!=='all'||f.files||f.query.trim()));}
  function setText(node,value){if(node.textContent!==value)node.textContent=value;}
  function apply(){
    if(!own()){if(panel){panel.hidden=true;panel.replaceChildren();}if(css)css.textContent='';state=null;rendered='';if(!stopped){stopped=true;observer?.disconnect();}return;}
    if(!kind)return;
    const host=$(kinds[kind].tab+'-list');if(!host)return;
    if(!filtered(kind)){
      if(css.textContent)css.textContent='';
      setText(controls.status,'');setText(panel.firstElementChild,'Фильтры и быстрый доступ');drawShelf();return;
    }
    const cards=[...host.querySelectorAll('.card[id]')].filter(n=>n.id.startsWith(kinds[kind].prefix)&&validId(Number(n.id.slice(kinds[kind].prefix.length))));
    const active=filtered(kind),hidden=new Set(),cardSet=new Set(cards);
    const map=active?new Map(cache(kind).map(r=>[Number(r.id),r])):null;
    if(active)for(const card of cards){const r=map.get(Number(card.id.slice(kinds[kind].prefix.length)));if(!matches(kind,r,state.filters[kind]))hidden.add(card);}
    // Change only a separate stylesheet; never alter the original card markup,
    // group DOM, listeners, drafts or record ordering.
    const selectors=[...hidden].map(n=>'#'+host.id+' #'+n.id);
    if(active){
      const children=[...host.children];
      for(let i=0;i<children.length;i++){
        const n=children[i];
        if(n.matches('.note-grp,.todo-group-hd')){
          const following=[];for(let j=i+1;j<children.length&&!children[j].matches('.note-grp,.todo-group-hd');j++)if(cardSet.has(children[j]))following.push(children[j]);
          if(following.length&&following.every(c=>hidden.has(c)))selectors.push('#'+host.id+' > :nth-child('+(i+1)+')');
        }
        if(n.matches('details[data-np-key="rem-templates"]')){
          const group=cards.filter(c=>n.contains(c));if(group.length&&group.every(c=>hidden.has(c)))selectors.push('#'+host.id+' > details[data-np-key="rem-templates"]');
        }
      }
      if(kind==='todo')selectors.push('#todos-list .todo-move');
    }
    const rules=selectors.length?selectors.join(',')+'{display:none!important}':'';
    if(css.textContent!==rules)css.textContent=rules;
    setText(controls.status,active?'Совпадений: '+(cards.length-hidden.size)+' из '+cards.length+' в текущем списке':'');
    setText(panel.firstElementChild,active?'Фильтры и быстрый доступ · '+(cards.length-hidden.size)+' из '+cards.length:'Фильтры и быстрый доступ');
    drawShelf();
  }
  function schedule(){if(queued||stopped)return;queued=true;queueMicrotask(()=>{queued=false;syncTab();apply();});}
  function guard(){if(!own())return false;if(window._selMode){window.toast?.('Сначала завершите выделение записей');return false;}return true;}
  function setFilter(value){if(!kind||!guard())return;state.filters[kind]=sanitize(kind,value);persist();syncControls();apply();}
  function syncControls(){
    if(!kind)return;const f=state.filters[kind];
    if(controls.query.value!==f.query)controls.query.value=f.query;
    controls.mode.value=f.mode;controls.files.checked=f.files;
  }
  function savedOptions(){
    controls.saved.replaceChildren(el('option','Сохранённые фильтры'));
    controls.saved.firstChild.value='';
    state.saved[kind].forEach((v,i)=>{const option=el('option',v.name);option.value=String(i);controls.saved.append(option);});
  }
  function toggleRef(list,id){const index=list.indexOf(id);if(index>=0)list.splice(index,1);else{list.unshift(id);if(list.length>100)list.pop();}}
  function openRecord(k,id){
    if(!guard()||!validId(id))return;
    if(document.querySelector('.modal-overlay.show,.workspace-sheet,dialog[open]')){window.toast?.('Сначала закройте открытую форму');return;}
    window.NPRecords?.goto(k,id).catch(e=>window.toast?.(e.message||'Запись недоступна'));
  }
  function makeTask(id,duplicate=false){
    if(!guard()||kind!=='todo'||(!duplicate&&!state.templates.includes(id)))return;
    const r=item('todo',id);if(!r||!String(r.text||'').trim())return;
    if(document.querySelector('.modal-overlay.show,.workspace-sheet,dialog[open]')){window.toast?.('Сначала завершите открытую форму');return;}
    const source={text:String(r.text),priority:['high','low','normal'].includes(r.priority)?r.priority:'normal',steps:(Array.isArray(r.subtasks)?r.subtasks:[]).map(s=>String(s.text||'')).filter(Boolean).join('\n')};
    window.qcOpen?.('todo',{focus:false});
    const root=$('qc-overlay'),text=$('qc-text'),steps=$('qc-subtasks'),priority=$('qc-priority'),due=$('qc-deadline'),draft=window._qcDrafts?.todo;
    if(!own()||!root?.classList.contains('show')||window._qcMode!=='todo'||window._qcEditTodoId||!text||!steps||!priority||!due)return;
    // Do not replace an existing draft, even if it is attachment-only.
    if(text.value.trim()||steps.value.trim()||due.value||draft?.files?.length||draft?.request_id||root.querySelector('[data-restore-draft]')||priority.value!=='normal'||(draft?.list&&draft.list!=='default')||draft?.custom){
      window.toast?.('Сначала сохраните или очистите текущий черновик задачи');return;
    }
    text.value=source.text;priority.value=source.priority;steps.value=source.steps;
    for(const field of [text,priority,steps])field.dispatchEvent(new Event('input',{bubbles:true}));
    window._qcCaptureDraft?.();window.NPWorkspace?.snapshot(root,true);
    window.toast?.(duplicate?'Копия текста и шагов подготовлена. Вложения и срок не скопированы. Проверьте и сохраните.':'Шаблон перенесён в черновик. Проверьте и сохраните.');
  }
  function drawShelf(){
    if(!controls.shelf.open)return;
    const all=cache(kind),byId=new Map(all.map(r=>[Number(r.id),r]));
    const view=controls.shelfMode.value,q=controls.shelfQuery.value.trim().toLocaleLowerCase('ru');
    let rows=view==='recent'?state.recent[kind].map(id=>byId.get(id)).filter(Boolean):view==='pins'?all.filter(r=>pinned(kind,r)):view==='templates'?all.filter(r=>template(kind,r)):all;
    if(q)rows=rows.filter(r=>[r.text,...(Array.isArray(r.tags)?r.tags:[])].some(v=>String(v||'').toLocaleLowerCase('ru').includes(q)));
    const limited=rows.slice(0,controls.shelfLimit||40);
    const signature=JSON.stringify([kind,view,rows.length,limited.map(r=>[r.id,r.text,pinned(kind,r),template(kind,r),!!r.done])]);
    if(signature===rendered)return;rendered=signature;controls.rows.replaceChildren();
    for(const r of limited){
      const k=kind,id=Number(r.id);if(!validId(id))continue;
      const line=el('div');line.className='np-rq-row';
      const text=el('p',String(r.text||'Запись с вложениями').slice(0,160));line.append(text);
      const actions=el('div');actions.className='np-rq-buttons';
      actions.append(button('Открыть',()=>{if(kind===k)openRecord(k,id);}));
      if(kind==='note'){
        actions.append(button(r.pinned?'Открепить':'Закрепить',()=>{if(kind===k&&guard()&&item('note',id))void window.togglePin?.(id);}));
      }else actions.append(button(pinned(kind,r)?'Открепить':'Закрепить',()=>{if(kind===k&&guard()&&item(k,id)){toggleRef(state.pins[k],id);persist();apply();}}));
      if(kind==='todo'){
        actions.append(button(template(kind,r)?'Убрать из шаблонов':'В шаблоны',()=>{if(kind===k&&guard()&&item(k,id)){toggleRef(state.templates,id);persist();apply();}}));
        if(template(kind,r))actions.append(button('Создать по шаблону',()=>{if(kind===k)makeTask(id);}));
        actions.append(button('Копировать в черновик',()=>{if(kind===k)makeTask(id,true);}));
      }
      line.append(actions);controls.rows.append(line);
    }
    if(!limited.length)controls.rows.append(el('p','Записей нет'));
    else if(rows.length>limited.length)controls.rows.append(button('Показать ещё',()=>{if(guard()){controls.shelfLimit=(controls.shelfLimit||40)+40;rendered='';drawShelf();}}));
  }
  function syncTab(){
    if(!own())return;
    const next=Object.keys(kinds).find(k=>kinds[k].tab===document.body.dataset.npView)||null;
    if(next===kind){if(panel)panel.hidden=!next;return;}
    kind=next;rendered='';css.textContent='';panel.hidden=!kind;if(!kind)return;
    const host=$(kinds[kind].tab+'-list');if(!host){panel.hidden=true;return;}
    host.before(panel);
    controls.mode.replaceChildren(...modes[kind].map(([value,label])=>{const n=el('option',label);n.value=value;return n;}));
    controls.shelfLimit=40;controls.name.value='';controls.shelfQuery.value='';controls.shelfMode.value='recent';controls.rows.replaceChildren();
    savedOptions();syncControls();
  }
  function boot(){
    if(panel||!window.NPNextPersonalStorage)return;uid=identity();if(!uid)return;
    try{state=normalize(JSON.parse(window.NPNextPersonalStorage.getItem(key)||'{}'));}catch(_){state=normalize({});}
    css=el('style');css.id='np-rq-filter-rules';document.head.append(css);
    const style=el('style');style.textContent='.np-rq[hidden]{display:none!important}.np-rq{margin:8px 0;padding:10px;border:1px solid var(--border);border-radius:12px;background:var(--secondary);color:var(--text)}.np-rq summary{cursor:pointer;font-weight:600;min-height:32px;line-height:32px}.np-rq-buttons{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:6px 0}.np-rq input:not([type=checkbox]),.np-rq select{box-sizing:border-box;min-width:0;max-width:100%;width:100%;margin:4px 0;min-height:40px;color:var(--text);background:var(--bg)}.np-rq button{min-height:38px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);padding:6px 10px}.np-rq-row{border-top:1px solid var(--border);padding:7px 0;overflow-wrap:anywhere}.np-rq-row p{margin:3px 0;font-size:13px;white-space:pre-wrap}.np-rq [role=status]{font-size:12px;color:var(--hint)}';document.head.append(style);
    panel=el('details');panel.id='np-record-quick';panel.className='np-rq';panel.hidden=true;panel.append(el('summary','Фильтры и быстрый доступ'));
    const query=el('input');query.type='search';query.maxLength=160;query.placeholder='Текст, тег, список или имя файла';query.setAttribute('aria-label','Фильтр записей');
    const mode=el('select');mode.setAttribute('aria-label','Состояние записи');
    const files=el('input');files.type='checkbox';const fileLabel=el('label',' Только с вложениями');fileLabel.prepend(files);
    const status=el('p');status.setAttribute('role','status');
    const name=el('input');name.maxLength=48;name.placeholder='Название фильтра';name.setAttribute('aria-label','Название фильтра');
    const saved=el('select');saved.setAttribute('aria-label','Сохранённые фильтры');
    const save=button('Сохранить фильтр',()=>{if(!kind||!guard())return;const title=name.value.trim();if(!title){window.toast?.('Введите название фильтра');return;}const arr=state.saved[kind],old=arr.findIndex(x=>x.name===title);if(old<0&&arr.length>=12){window.toast?.('Максимум 12 фильтров на раздел');return;}const v={name:title,filter:{...state.filters[kind]}};if(old>=0)arr[old]=v;else arr.push(v);persist();savedOptions();saved.value=String(old>=0?old:arr.length-1);name.value='';});
    const load=button('Применить',()=>{if(kind&&saved.value!==''&&state.saved[kind][Number(saved.value)])setFilter(state.saved[kind][Number(saved.value)].filter);});
    const del=button('Удалить фильтр',()=>{if(kind&&guard()&&saved.value!==''&&state.saved[kind][Number(saved.value)]){state.saved[kind].splice(Number(saved.value),1);persist();savedOptions();}});
    const filterButtons=el('div');filterButtons.className='np-rq-buttons';filterButtons.append(save,load,del,button('Сбросить',()=>setFilter(empty())));
    const shelf=el('details');shelf.append(el('summary','Записи: недавние, закреплённые, шаблоны'));
    const shelfMode=el('select');shelfMode.setAttribute('aria-label','Быстрый доступ к записям');
    for(const [v,label] of [['recent','Недавно открытые'],['pins','Закреплённые'],['templates','Шаблоны'],['all','Все записи']]){const n=el('option',label);n.value=v;shelfMode.append(n);}
    const shelfQuery=el('input');shelfQuery.type='search';shelfQuery.maxLength=160;shelfQuery.placeholder='Поиск для быстрого доступа';shelfQuery.setAttribute('aria-label','Поиск в быстром доступе');
    const rows=el('div');shelf.append(shelfMode,shelfQuery,rows);
    controls={query,mode,files,status,name,saved,shelf,shelfMode,shelfQuery,rows};
    panel.append(query,mode,fileLabel,status,name,saved,filterButtons,shelf);document.body.append(panel);
    const onFilter=()=>{if(kind&&guard()){state.filters[kind]=sanitize(kind,{query:query.value,mode:mode.value,files:files.checked});persist();apply();}else syncControls();};
    query.oninput=mode.onchange=files.onchange=onFilter;
    shelf.ontoggle=shelfMode.onchange=shelfQuery.oninput=()=>{if(own()&&kind){controls.shelfLimit=40;rendered='';drawShelf();}};
    panel.ontoggle=()=>{if(own()&&kind)apply();};
    observer=new MutationObserver(schedule);
    observer.observe(document.body,{attributes:true,attributeFilter:['data-np-view']});
    for(const k of Object.keys(kinds)){const host=$(kinds[k].tab+'-list');if(host)observer.observe(host,{childList:true,subtree:true});}
    document.addEventListener('visibilitychange',schedule);
    syncTab();apply();
  }
  window.NPRecordQuick={
    remember(k,id){if(!own()||!kinds[k]||!validId(Number(id)))return;id=Number(id);state.recent[k]=[id,...state.recent[k].filter(v=>v!==id)].slice(0,20);persist();if(kind===k)apply();},
    reveal(k){if(own()&&kinds[k]&&filtered(k)){state.filters[k]=empty();persist();if(kind===k){syncControls();apply();}}},
    filtered
  };
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();

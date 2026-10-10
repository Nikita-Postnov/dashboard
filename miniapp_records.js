/* Related records, task planning and reviewable attachment text. */
(function () {
  'use strict';
  const R = window.NPRecords = {};
  const $ = id => document.getElementById(id);
  const LABELS = {note:'Заметка',todo:'Задача',reminder:'Напоминание'};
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
    if((options.method || 'GET')==='GET' && url.startsWith('/api/records/') && window.NPWorkspace?.readJson) return window.NPWorkspace.readJson(url);
    if(navigator.onLine===false)throw Error('Для этого действия нужна связь');
    const response=await fetch(url,options),data=await response.json();
    if(!response.ok || data.ok===false)throw Error(data.error || data.detail || 'Не удалось выполнить действие');
    return data;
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
  };
  R.taskFields=()=>({priority:$('qc-priority')?.value || 'normal',deadline_at:$('qc-deadline')?.value || null});
  R.captureTask=function(draft) {if(window._qcMode==='todo' && $('qc-planning'))Object.assign(draft,R.taskFields());};
  R.taskMeta=function(item) {
    const deadline=stamp(item.deadline_at),overdue=!item.done && Number.isFinite(deadline) && deadline<Date.now();
    const label=Number.isFinite(deadline)?new Date(deadline).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'';
    return '<div class="record-planning'+(overdue?' record-overdue':'')+'">'+
      (item.priority && item.priority!=='normal'?esc((item.priority==='high'?'🔴 ':'🟢 ')+PRIORITY[item.priority]):'')+
      (label?'<span>📅 '+esc(label)+(overdue?' · Просрочено':'')+'</span>':'')+'</div>';
  };
  R.sortTasks=function(items) {
    return items.slice().sort((a,b)=>{
      if(!!a.done!==!!b.done)return a.done?1:-1;
      const ad=stamp(a.deadline_at),bd=stamp(b.deadline_at),ao=ad<Date.now(),bo=bd<Date.now();
      if(ao!==bo)return ao?-1:1;
      const ap=a.priority==='high'?2:a.priority==='low'?0:1,bp=b.priority==='high'?2:b.priority==='low'?0:1;
      return bp-ap || (Number.isFinite(ad)?ad:Infinity)-(Number.isFinite(bd)?bd:Infinity) || b.id-a.id;
    });
  };
  R.sortChange=function(value){try{localStorage.setItem('todos_plan_sort',value);}catch(_){}window.loadTodos();};
  R.goto=async function(type,id) {
    $('records-sheet')?.remove();
    const data=await request('/api/records/'+type+'/'+id).catch(e=>{notify(e.message);return null;});if(!data)return;
    window._srGotoActive=true;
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
  R.open=async function(type,id) {
    R.summaryDrop();
    const box=sheet('Связанные записи'),message=document.createElement('p');message.textContent='Загрузка…';box.append(message);
    try {
      const data=await request('/api/records/'+type+'/'+id+'/links');if(!box.isConnected)return;message.textContent=data.items.length?'':'Связанных записей пока нет';
      data.items.forEach(item=>{
        const row=document.createElement('div');row.className='workspace-card';const text=document.createElement('p');text.textContent=LABELS[item.type]+' №'+item.id+' · '+(item.text || 'Вложения');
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
  async function pick(type,id) {
    const box=sheet('Выбрать связанную запись'),input=document.createElement('input');input.type='search';input.placeholder='Найти по тексту';input.setAttribute('aria-label','Найти связанную запись');box.append(input);
    const rows=document.createElement('div');box.append(rows);window._focusField(input);
    try{
      const data=await request('/api/records/candidates');if(!box.isConnected)return;
      function draw(){rows.replaceChildren();const query=input.value.trim().toLocaleLowerCase();const matches=data.items.filter(x=>!(x.type===type&&x.id===id)&&(x.text || '').toLocaleLowerCase().includes(query));
        matches.slice(0,100).forEach(item=>rows.append(button(LABELS[item.type]+' №'+item.id+' · '+(item.text || 'Вложения').slice(0,140),async()=>{
          try{await request('/api/records/'+type+'/'+id+'/links',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:item.type,id:item.id})});R.open(type,id);}catch(e){notify(e.message);}
        })));
        if(!matches.length)rows.textContent='Записей не найдено';else if(matches.length>100){const text=document.createElement('p');text.textContent='Уточнить запрос, чтобы найти остальные записи';rows.append(text);}
      }input.oninput=draw;draw();
    }catch(e){rows.textContent=e.message;}
  }
  R.canRead=function(att){return !!att && ((att.mime || '').startsWith('image/') || att.mime==='application/pdf' || /\.pdf$/i.test(att.name || ''));};
  R.ocrButton=function(base,id,att){if(!R.canRead(att))return '';const type=base==='/api/todos'?'todo':base==='/api/reminders'?'reminder':'note';
    return '<button type="button" class="record-ocr-btn" aria-label="Распознать текст из '+esc(att.name || 'вложения')+'" title="Распознать текст из '+esc(att.name || 'вложения')+'" onclick="event.stopPropagation();event.preventDefault();NPRecords.ocr(\''+type+'\','+Number(id)+',this.dataset.aid,this.dataset.name,this.dataset.pdf===\'true\')" data-aid="'+esc(att.id)+'" data-pdf="'+(att.mime==='application/pdf' || /\.pdf$/i.test(att.name || ''))+'" data-name="'+esc(att.name || 'Вложение')+'"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 3H4a1 1 0 0 0-1 1v4m13-5h4a1 1 0 0 1 1 1v4M3 16v4a1 1 0 0 0 1 1h4m13-5v4a1 1 0 0 1-1 1h-4M8 8h8M8 12h8M8 16h5"/></svg><span>Текст</span></button>';
  };
  R.ocr=function(type,id,aid,name,isPdf=false) {
    const box=sheet('Текст из вложения');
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
        const area=document.createElement('textarea');area.value=data.text || '';area.setAttribute('aria-label','Распознанный текст');area.rows=12;result.append(area);
        const toForm=mode=>{
          if(!area.value.trim()){notify('Нет распознанного текста');return;}
          const value=area.value;
          if(window._qcSaving || window._qcAttachBusy || window._voiceBusy || window._mediaRec?.state==='recording'){notify('Дождаться завершения сохранения');return;}
          window.qcOpen(mode,{focus:false});const field=$('qc-text');if(field.value.trim() && !confirm('Добавить распознанный текст к текущему черновику?'))return;
          field.value=field.value.trim()?field.value+'\n\n'+value:value;field.dispatchEvent(new Event('input',{bubbles:true}));$('records-sheet')?.remove();window._focusField(field);
        };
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

/* My memes: a separate collection using the existing durable record/file storage. */
(function () {
  'use strict';
  const M = window.NPMemes = {items:[]};
  const $ = id => document?.getElementById(id);
  const uid = () => window.Telegram?.WebApp?.initDataUnsafe?.user?.id;
  let sequence = 0, account = uid();
  window.addEventListener('pagehide',()=>{sequence++;});
  function action(label, fn) { const button=document.createElement('button');button.type='button';button.textContent=label;button.onclick=fn;return button; }
  M.form = function(mode) {
    const meme=mode==='meme';
    if($('qc-text')) $('qc-text').placeholder=meme?'Подпись к мему — если нужна':'Что записать?';
    if($('qc-voice-btn')) $('qc-voice-btn').style.display=meme?'none':'';
    if($('qc-attach-input')) $('qc-attach-input').accept=meme?'image/*,video/*':'';
  };
  M.open = () => window.qcOpen('meme');
  M.render = function() {
    const gallery=$('memes-gallery');if(!gallery)return;
    gallery.replaceChildren();
    const query=($('memes-search')?.value || '').trim().toLocaleLowerCase();
    const rows=M.items.filter(item=>!query || [item.text,...(item.attachments || []).map(a=>a.name)].join(' ').toLocaleLowerCase().includes(query));
    for(const item of rows){
      const card=document.createElement('article');card.className='meme-card';card.id='meme-'+item.id;
      for(const att of item.attachments || []){
        const url=window._attachUrl('/api/notes',item.id,att.id),mime=att.mime || '';
        if(mime.startsWith('image/')){
          const image=document.createElement('img');image.src=url;image.loading='lazy';image.alt=item.text || 'Мем';image.tabIndex=0;image.setAttribute('role','button');image.setAttribute('aria-label','Открыть мем крупно');
          image.onclick=()=>window.openAttachLightbox(url,att.name || 'Мем');
          image.onkeydown=event=>{if(event.key==='Enter' || event.key===' '){event.preventDefault();image.click();}};
          image.onerror=()=>{image.alt='Не удалось загрузить мем. Повторить при связи';};card.append(image);
        }else if(mime.startsWith('video/')){
          const video=document.createElement('video');video.src=url;video.controls=true;video.playsInline=true;video.preload='none';video.setAttribute('aria-label',item.text || 'Видео-мем');card.append(video);
        }
        const files=document.createElement('div');files.className='meme-actions';files.append(action('Скачать',()=>window.downloadAttach('/api/notes',item.id,att.id,att.name || 'Мем')));card.append(files);
      }
      if(item.text){const caption=document.createElement('p');caption.className='meme-caption';caption.textContent=item.text;card.append(caption);}
      const buttons=document.createElement('div');buttons.className='meme-actions';
      buttons.append(action('Изменить',()=>window.editNote(item.id)),action('Удалить',async event=>{
        if(!confirm('Удалить этот мем?'))return;
        const button=event.currentTarget;button.disabled=true;
        try{
          const response=await fetch('/api/note/'+item.id,{method:'DELETE'}),data=await response.json();
          if(!response.ok || !data.ok)throw Error(data.error || data.detail || 'Не удалось удалить мем');
          window.showUndoBar?.('мем');await window.loadMemes();
        }catch(e){window.toast?.(e.message);}finally{button.disabled=false;}
      }));card.append(buttons);gallery.append(card);
    }
    if(!rows.length){const empty=document.createElement('div');empty.className='empty';empty.textContent=query?'Мем не найден':'Сохранить первый мем';gallery.append(empty);}
    $('memes-count').textContent=M.items.length || '';
  };
  window.loadMemes = async function() {
    const ticket=++sequence, owner=uid();
    if(account!==owner){account=owner;M.items=[];M.render();}
    if(!$('memes-status'))return;
    $('memes-status').textContent='Загрузка…';
    try{
      const data=await (window.NPWorkspace?.readJson ? window.NPWorkspace.readJson('/api/memes') : fetch('/api/memes').then(async r=>{if(!r.ok)throw Error('Не удалось загрузить мемы');return r.json();}));
      if(ticket!==sequence || owner!==uid())return;
      if(!Array.isArray(data))throw Error('Не удалось загрузить мемы');
      if(window.NPWorkspace?.deferRender('memes'))return;
      M.items=data.filter(item=>item.collection==='memes');M.render();$('memes-status').textContent='';
    }catch(e){if(ticket===sequence && owner===uid() && $('memes-status'))$('memes-status').textContent=e.message || 'Нет связи. Повторить загрузку';}
  };
})();

(() => {
  'use strict';
  if (!window.NPCoreAndroidUid || !/\bNPCoreAndroidQuick\/1\b/.test(navigator.userAgent || '')) return;
  const nativeOwner=window.NPCoreAndroidUid;
  const modes = new Set(['today','todo','note','reminder','expense','chats','tasks_list','reminders_list','notes_list']);
  const maxFile = 8*1024*1024, maxTotal = 16*1024*1024;
  let staged = null;
  const safe = () => window.NPCoreAndroidUid===nativeOwner && !document.hidden && !document.querySelector('.modal-overlay.show, .workspace-sheet, #workspace-sheet, #records-sheet, dialog[open], #attach-lightbox') && typeof showTab === 'function';
  const notice = text => { if(typeof toast === 'function') toast(text); };
  function reset(){ staged=null; }
  function begin(data){
    reset();
    if(!safe() || !data || !modes.has(data.mode) || typeof data.text!=='string' || data.text.length>16000 || !Array.isArray(data.files) || data.files.length>3)return false;
    if((['today','expense','chats','tasks_list','reminders_list','notes_list'].includes(data.mode))&&(data.text||data.files.length))return false;
    let total=0;
    for(const f of data.files){
      if(!f || typeof f.name!=='string' || !f.name || f.name.length>180 || /[\x00-\x1f\x7f/\\]/.test(f.name) || typeof f.mime!=='string' || f.mime.length>100 || !Number.isSafeInteger(f.size)||f.size<=0||f.size>maxFile)return false;
      total+=f.size;
    }
    if(total>maxTotal)return false;
    staged={mode:data.mode,text:data.text,files:data.files.map(f=>({...f,parts:[],received:0}))};
    return true;
  }
  function chunk(index,offset,encoded){
    if(!staged||window.NPCoreAndroidUid!==nativeOwner||document.hidden||!Number.isSafeInteger(index)||!Number.isSafeInteger(offset)||typeof encoded!=='string'||encoded.length>350000)return false;
    const f=staged.files[index];
    if(!f||offset!==f.received)return false;
    try{
      const raw=atob(encoded), bytes=new Uint8Array(raw.length);
      if(!raw.length||f.received+raw.length>f.size)return false;
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
      f.parts.push(bytes);f.received+=bytes.length;return true;
    }catch(_){return false;}
  }
  function finish(){
    const value=staged;reset();
    if(!value||!safe()||value.files.some(f=>f.received!==f.size))return false;
    const {mode,text}=value;
    if(mode==='chats'){
      const entry=document.getElementById('np-android-telegram-entry');
      if(!entry||entry.hidden||entry.disabled||entry.dataset.npAndroidOwner!==String(nativeOwner))return false;
      entry.click();return true;
    }
    const files=value.files.map(f=>new File(f.parts,f.name,{type:f.mime}));
    const tabs={today:'today',todo:'todos',note:'notes',reminder:'reminders',expense:'expenses',tasks_list:'todos',reminders_list:'reminders',notes_list:'notes'};
    try{
      if(mode==='todo'||mode==='note'){
        if(typeof window.qcOpen!=='function'||typeof window._qcQueueFiles!=='function')return false;
        const draft=window._qcDrafts?.[mode];
        if(draft && ((draft.files?.length||0)+files.length>10 ||
            (draft.files||[]).reduce((n,f)=>n+f.file.size,0)+files.reduce((n,f)=>n+f.size,0)>50*1024*1024)){
          notice('Слишком много вложений в черновике.');return false;
        }
      } else if(mode==='reminder' && (typeof openCreateModal!=='function'||typeof window._remNewChooseFiles!=='function'))return false;
      else if(mode==='expense' && typeof window.expEdit!=='function')return false;
      showTab(tabs[mode]);
      if(document.body.dataset.npView!==tabs[mode])return false;
      if(['today','tasks_list','reminders_list','notes_list'].includes(mode))return true;
      if(mode==='expense'){window.expEdit(null);return true;}
      if(mode==='reminder'){
        openCreateModal();
        const field=document.getElementById('rem-text');
        if(!field||!document.getElementById('modal-overlay')?.classList.contains('show'))return false;
        if(text){field.value=field.value?field.value+'\n'+text:text;field.dispatchEvent(new Event('input',{bubbles:true}));}
        if(files.length)window._remNewChooseFiles({files,value:''});
        return true;
      }
      window.qcOpen(mode);
      const field=document.getElementById('qc-text');
      if(!field||!document.getElementById('qc-overlay')?.classList.contains('show')||window._qcMode!==mode||window._qcEditNoteId||window._qcEditTodoId)return false;
      if(files.length&&!window._qcQueueFiles(files))return false;
      if(text){field.value=field.value?field.value+'\n'+text:text;field.dispatchEvent(new Event('input',{bubbles:true}));window._qcCaptureDraft?.();}
      return true;
    }catch(_){notice('Не удалось открыть форму NPCore.');return false;}
  }
  const noticeSupported=/\bNPCoreReminderNotice\/1\b/.test(navigator.userAgent||'');
  let noticeBusy=false;
  const noticeKeys=['id','scheduled','message','revision'];
  const noticeIdentity=value=>value&&typeof value==='object'&&Object.keys(value).length===noticeKeys.length&&noticeKeys.every(k=>Number.isSafeInteger(value[k])&&value[k]>0);
  const noticeAccount=()=>window.NPCoreAndroidUid===nativeOwner&&!document.hidden;
  function reminderRefresh(){
    try{window.prompt('NPCore:reminder-notify:v1','refresh');}catch(_){}
    if(typeof loadReminders==='function'&&document.body.dataset.npView==='reminders')void loadReminders();
    if(typeof loadToday==='function'&&document.body.dataset.npView==='today')void loadToday();
  }
  async function reminderRequest(value,operation){
    if(!noticeAccount())throw Error('account');
    const response=await fetch('/api/reminders/notification-'+operation,{
      method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',cache:'no-store',body:JSON.stringify(value)
    });
    if(!noticeAccount())throw Error('account');
    if(response.status===409){reminderRefresh();throw Error('stale');}
    if(!response.ok)throw Error('network');
    const data=await response.json();
    if(!noticeAccount())throw Error('account');
    return data;
  }
  function reminderError(error){
    if(noticeAccount())notice(error?.message==='stale'?'Напоминание изменилось или уже выполнено.':'Не удалось подтвердить действие. Проверь связь и повтори.');
  }
  function renderReminderNotice(value,item){
    if(!safe()||!item||Number(item.id)!==value.id)return;
    const dialog=document.createElement('dialog');
    dialog.id='np-reminder-notice-dialog';
    dialog.setAttribute('aria-label','Напоминание');
    Object.assign(dialog.style,{width:'min(92vw,520px)',maxHeight:'80vh',overflow:'auto',padding:'18px',border:'1px solid var(--border)',borderRadius:'14px',background:'var(--card,var(--bg))',color:'var(--text)'});
    const title=document.createElement('h3');title.textContent='Напоминание';
    const body=document.createElement('div');body.textContent=String(item.text||'Напоминание с вложением');body.style.whiteSpace='pre-wrap';body.style.overflowWrap='anywhere';
    const date=document.createElement('p');date.textContent=new Date(value.scheduled*1000).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'})+' МСК';
    const actions=document.createElement('div');Object.assign(actions.style,{display:'flex',gap:'8px',flexWrap:'wrap',marginTop:'16px'});
    const close=()=>{dialog.close();dialog.remove();};
    const button=(label,run)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=run;actions.append(b);return b;};
    const done=button('Выполнено',async()=>{
      if(noticeBusy||!noticeAccount())return;
      noticeBusy=true;done.disabled=true;
      try{
        const result=await reminderRequest(value,'done');
        if(result.ok!==true)throw Error('network');
        close();reminderRefresh();notice('Напоминание выполнено');
      }catch(e){reminderError(e);if(e?.message==='stale')close();}
      finally{noticeBusy=false;done.disabled=false;}
    });
    if(item.status==='active'&&typeof openEditModal==='function'){
      button('К записи',()=>{
        if(!noticeAccount())return;
        close();showTab('reminders');
        if(document.body.dataset.npView==='reminders'){
          const cache=Array.isArray(window._remsCache)?window._remsCache:[];
          window._remsCache=[...cache.filter(r=>Number(r.id)!==value.id),item];
          openEditModal(item);
        }
      });
    }
    button('Закрыть',close);
    dialog.append(title,body,date);
    for(const file of Array.isArray(item.attachments)?item.attachments:[]){
      if(!file||typeof file.id!=='string'||typeof window.downloadAttach!=='function')continue;
      const b=document.createElement('button');b.type='button';b.textContent=String(file.name||'Вложение');b.style.display='block';
      b.onclick=()=>{if(noticeAccount())window.downloadAttach('/api/reminders',value.id,file.id,String(file.name||'Вложение'));};
      dialog.append(b);
    }
    dialog.append(actions);dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    document.body.append(dialog);dialog.showModal();
  }
  function reminderNotice(value,operation){
    if(!noticeSupported||noticeBusy||!safe()||!noticeIdentity(value)||!['open','done'].includes(operation))return false;
    noticeBusy=true;
    void (async()=>{
      try{
        const data=await reminderRequest(value,operation==='open'?'detail':'done');
        if(operation==='open')renderReminderNotice(value,data.item);
        else{if(data.ok!==true)throw Error('network');reminderRefresh();notice('Напоминание выполнено');}
      }catch(e){reminderError(e);}
      finally{noticeBusy=false;}
    })();
    return true;
  }
  const settingsHost=document.getElementById('notify-time-box');
  if(noticeSupported&&settingsHost&&!document.getElementById('np-reminder-notice-settings')){
    const settings=document.createElement('button');
    settings.id='np-reminder-notice-settings';settings.type='button';settings.textContent='Уведомления NPCore на этом устройстве';
    settings.onclick=()=>{if(noticeAccount())try{window.prompt('NPCore:reminder-notify:v1','settings');}catch(_){}};
    settingsHost.append(settings);
  }
  window.NPCoreNativeQuick=Object.freeze({begin,chunk,finish,reset,reminderNotice});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)reset();});
})();

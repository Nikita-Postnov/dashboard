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
  window.NPCoreNativeQuick=Object.freeze({begin,chunk,finish,reset});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)reset();});
})();

/* Android owner-only Telegram UI. No message content is persisted in browser storage. */
(() => {
  'use strict';
  if (!Number.isSafeInteger(window.NPCoreAndroidUid) || window.NPCoreAndroidUid <= 0) return;
  const MAX_FILE=8*1024*1024,MAX_PREVIEW=2*1024*1024,MEDIA_BUDGET=32*1024*1024;
  const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  const action=(text,fn)=>{const b=el('button',text,'nt-action');b.type='button';b.addEventListener('click',fn);return b;};
  const style=el('style');
  style.textContent='.nt-dialog{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;box-sizing:border-box;margin:0;padding:12px;border:0;background:var(--bg,#18202a);color:var(--text,#eee);font:inherit}.nt-dialog[open]{display:flex;flex-direction:column;gap:8px}.nt-dialog::backdrop{background:#000}.nt-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.nt-title{font-size:18px;font-weight:700;flex:1;overflow-wrap:anywhere}.nt-action{min-height:44px;padding:8px 12px;border-radius:10px;border:1px solid var(--border,#667);background:var(--card,#303948);color:var(--text,#fff);font:inherit;cursor:pointer}.nt-action:disabled{opacity:.5}.nt-list{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain}.nt-chat{display:flex;flex-direction:column;gap:8px}.nt-item{display:flex;flex-direction:column;gap:4px;padding:10px;border-bottom:1px solid var(--border,#667);overflow-wrap:anywhere}.nt-item button{align-self:flex-start}.nt-message{padding:10px;max-width:85%;border-radius:12px;align-self:flex-start;background:var(--card,#303948);white-space:pre-wrap;overflow-wrap:anywhere}.nt-message.out{align-self:flex-end;background:var(--accent,#5261a4);color:#fff}.nt-meta{font-size:11px;opacity:.8}.nt-input{box-sizing:border-box;width:100%;min-height:44px;padding:8px;color:inherit;background:var(--card,#303948);border:1px solid var(--border,#667);border-radius:9px;font:inherit}.nt-status{font-size:12px;min-height:16px;overflow-wrap:anywhere}.nt-entry{display:block;width:calc(100% - 16px);margin:8px}.nt-composer{display:flex;flex-direction:column;gap:6px}.nt-file{max-width:100%}.nt-attachment{display:flex;flex-direction:column;gap:6px;margin:6px 0}.nt-attachment img,.nt-attachment video{display:block;max-width:100%;max-height:320px;object-fit:contain;border-radius:8px}.nt-attachment audio{width:100%;max-width:260px}.nt-attachment img{min-height:32px}.nt-attachment .nt-action{align-self:flex-start}';
  style.textContent+='.nt-viewer{position:fixed;inset:0;z-index:10;background:#090909;color:#fff;display:flex;flex-direction:column;justify-content:center;align-items:center;padding:12px;gap:12px}.nt-viewer img{max-width:100%;max-height:85%;object-fit:contain;min-height:0}.nt-viewer .nt-action{align-self:flex-end}.nt-message.nt-album-part{margin-top:-6px;border-radius:4px 4px 12px 12px}.nt-album-label{font-size:11px;opacity:.8;margin-bottom:4px}.nt-thumb{max-width:100%;max-height:180px;object-fit:contain;cursor:zoom-in}.nt-attachment img{cursor:zoom-in}';
  document.head.append(style);
  const dialog=el('dialog',undefined,'nt-dialog');
  const top=el('div',undefined,'nt-row'), title=el('div','Telegram','nt-title');
  const back=action('‹',()=>showList()), settings=action('Настройки',()=>showSettings()), close=action('Закрыть',()=>dialog.close());
  top.append(back,title,settings,close);
  const status=el('div','','nt-status');status.setAttribute('role','status');
  const body=el('div',undefined,'nt-list');
  const composer=el('div',undefined,'nt-composer');
  dialog.append(top,status,body,composer);document.body.append(dialog);
  let mode='',peer=null,epoch=0,busy=false,timer=null,rows=new Map(),oldest=0,reply=null,editing=null,search='',recording=null;
  const drafts=new Map();
  async function rpc(op,args={}){
    const res=await fetch('/api/android/telegram/command',{method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({op,...args})});
    if(!res.ok)throw Error(res.status===401?'Подключи NPCore заново':res.status===403?'Доступ запрещён':res.status===413?'Файл слишком большой':res.status===422?'Некорректные данные или неподдерживаемый файл':'Telegram временно недоступен');
    return await res.json();
  }
  function report(error){status.textContent=error?.message||'Ошибка Telegram';}
  function stopRecording(){if(recording){const r=recording;recording=null;r.cancel=true;try{if(r.rec.state!=='inactive')r.rec.stop();}catch(_){}r.stream.getTracks().forEach(t=>t.stop());}}
  function change(next){epoch++;clearMedia();mode=next;peer=null;body.replaceChildren();body.className='nt-list';composer.replaceChildren();status.textContent='';stopRecording();back.hidden=next==='list';settings.hidden=next==='settings';return epoch;}
  function active(gen){return dialog.open&&epoch===gen;}
  async function lists(){const s=await rpc('list');const c=await rpc('catalog');return [s.selected,c.dialogs];}
  async function showList(){
    const gen=change('list');title.textContent='Telegram';status.textContent='Загрузка…';
    try{const [selected,catalog]=await lists();if(!active(gen))return;
      const map=new Map(catalog.map(c=>[c.peer_id,c]));body.replaceChildren();
      for(const item of selected){const chat=map.get(item.peer_id),row=el('div',undefined,'nt-item');
        row.append(action(chat?chat.title+' · '+chat.unread+' непрочитанных':'Чат недоступен',()=>chat&&showChat(chat)));
        body.append(row);
      }
      if(!selected.length)body.append(el('p','Добавь нужные диалоги через настройки.'));
      status.textContent='';
    }catch(e){if(active(gen))report(e);}
  }
  async function showSettings(){
    const gen=change('settings');title.textContent='Настройки Telegram';status.textContent='Загрузка…';
    try{const [selected,catalog]=await lists();if(!active(gen))return;
      const map=new Map(selected.map(x=>[x.peer_id,x]));
      const find=el('input');find.className='nt-input';find.placeholder='Найти чат';find.type='search';
      const list=el('div');
      function draw(){
        list.replaceChildren();const q=find.value.toLocaleLowerCase();
        const all=[...catalog,...selected.filter(s=>!catalog.some(c=>c.peer_id===s.peer_id)).map(s=>({peer_id:s.peer_id,title:'Недоступный чат '+s.peer_id}))];
        for(const c of all.filter(x=>x.title.toLocaleLowerCase().includes(q))){
          const row=el('div',undefined,'nt-item'), chosen=map.get(c.peer_id);row.append(el('strong',c.title));
          const controls=el('div',undefined,'nt-row');
          controls.append(action(chosen?'Убрать':'Добавить',async ev=>{
            const b=ev.currentTarget;b.disabled=true;
            try{await rpc(chosen?'remove':'add',{peer:c.peer_id});if(!active(gen))return;
              if(chosen)map.delete(c.peer_id);else map.set(c.peer_id,{peer_id:c.peer_id,notifications:true});draw();
            }catch(e){if(active(gen)){report(e);b.disabled=false;}}
          }));
          if(chosen){const lab=el('label',' Уведомления');const cb=el('input');cb.type='checkbox';cb.checked=chosen.notifications;lab.prepend(cb);controls.append(lab);
            cb.addEventListener('change',async()=>{cb.disabled=true;const wanted=cb.checked;try{await rpc('notifications',{peer:c.peer_id,enabled:wanted});chosen.notifications=wanted;}catch(e){cb.checked=!wanted;report(e);}finally{cb.disabled=false;}});
          }
          row.append(controls);list.append(row);
        }
      }
      find.addEventListener('input',draw);
      const native=el('div',undefined,'nt-row');
      if(/\bNPCoreAndroidTelegram\/1\b/.test(navigator.userAgent)){
        native.append(action('Включить фоновые уведомления',()=>{const result=prompt('NPCore:telegram-notify:v1','on');status.textContent=result==='ok'?'Фоновая проверка включена (обычно от 15 минут).':result==='permission'?'Подтверди разрешение Android.':'Разреши уведомления в настройках Android.';}),
        action('Выключить фоновые уведомления',()=>{prompt('NPCore:telegram-notify:v1','off');status.textContent='Фоновые уведомления выключены.';}));
      }else native.append(el('p','Для фоновых уведомлений требуется новая версия APK.'));
      body.append(native,find,list);draw();status.textContent='Убрать чат из NPCore — не значит удалить его в Telegram.';
    }catch(e){if(active(gen))report(e);}
  }
  let input, context, messages, more, file;
  function refreshContext(){context.textContent=editing?'Редактирование #'+editing:reply?'Ответ на #'+reply:'';}
  const mediaEntries=new Map();
  let mediaQueue=Promise.resolve(),viewer=null,mediaBytes=0;
  function closeViewer(){if(!viewer)return;viewer.remove();viewer=null;}
  function openViewer(url,name,state){closeViewer();if(state.dead)return;const overlay=el('div',undefined,'nt-viewer');overlay.setAttribute('role','dialog');overlay.setAttribute('aria-label','Просмотр изображения');const img=el('img');img.src=url;img.alt=name;overlay.append(action('Закрыть фото',closeViewer),img);viewer=overlay;dialog.append(overlay);}
  function releaseSlot(state,key){if(state[key]){URL.revokeObjectURL(state[key]);mediaBytes-=state[key+'Bytes']||0;state[key]=null;state[key+'Bytes']=0;}}
  function allocate(state,key,data,type){if(mediaBytes+data.byteLength>MEDIA_BUDGET)throw Error('Закрой чат и открой снова для просмотра других вложений.');const url=URL.createObjectURL(new Blob([data],{type}));state[key]=url;state[key+'Bytes']=data.byteLength;mediaBytes+=data.byteLength;return url;}
  const safeMime=new Set(['image/jpeg','image/png','image/gif','image/webp','video/mp4','video/webm','audio/ogg','audio/mpeg','audio/mp4','audio/wav','audio/webm']);
  function mediaType(bytes, declared){
    const type=String(declared||'').toLowerCase().split(';')[0].trim();
    if(!safeMime.has(type))return '';
    const starts=(...xs)=>xs.every((v,i)=>bytes[i]===v);
    const ascii=(offset,value)=>[...value].every((v,i)=>bytes[offset+i]===v.charCodeAt(0));
    if(type==='image/jpeg'&&starts(255,216,255))return type;
    if(type==='image/png'&&starts(137,80,78,71,13,10,26,10))return type;
    if(type==='image/gif'&&(ascii(0,'GIF87a')||ascii(0,'GIF89a')))return type;
    if(type==='image/webp'&&ascii(0,'RIFF')&&ascii(8,'WEBP'))return type;
    if((type==='video/mp4'||type==='audio/mp4')&&ascii(4,'ftyp'))return type;
    if((type==='video/webm'||type==='audio/webm')&&starts(26,69,223,163))return type;
    if(type==='audio/ogg'&&ascii(0,'OggS'))return type;
    if(type==='audio/wav'&&ascii(0,'RIFF')&&ascii(8,'WAVE'))return type;
    if(type==='audio/mpeg'&&(ascii(0,'ID3')||(bytes[0]===255&&(bytes[1]&224)===224)))return type;
    return '';
  }
  function dropMedia(node){
    const state=mediaEntries.get(node);
    if(!state)return;
    state.dead=true;state.observer?.disconnect();
    if(viewer&&viewer.querySelector('img')?.src===state.url)closeViewer();
    if(viewer&&viewer.querySelector('img')?.src===state.thumb)closeViewer();
    releaseSlot(state,'url');releaseSlot(state,'thumb');
    mediaEntries.delete(node);
  }
  function clearMedia(){closeViewer();for(const node of [...mediaEntries.keys()])dropMedia(node);}
  function attachmentView(m,node){
    const a=m.attachment||{name:m.file_name,size:m.file_size,mime:''};
    const name=a.name||'Вложение';
    const panel=el('div',undefined,'nt-attachment');
    const mime=String(a.mime||'').toLowerCase().split(';')[0].trim();
    const isImage=mime.startsWith('image/')&&safeMime.has(mime);
    const playable=(mime.startsWith('audio/')||mime.startsWith('video/'))&&safeMime.has(mime);
    const allowed=!(Number.isFinite(a.size)&&a.size>MAX_FILE);
    const note=el('div',name+(Number.isFinite(a.size)&&a.size>0?' · '+Math.ceil(a.size/1024)+' КиБ':''),'nt-meta');
    const place=el('div');
    const state={dead:false,url:null,thumb:null,observer:null,loading:false,thumbLoading:false};
    mediaEntries.set(node,state);
    const g=epoch,p=peer;
    const live=()=>active(g)&&!state.dead&&node.isConnected;
    async function bytes(preview=false){
      const limit=preview?MAX_PREVIEW:MAX_FILE;
      const r=await rpc(preview?'preview':'download',{peer:p,message_id:m.id});
      if(!live())return null;
      if(typeof r.base64!=='string'||r.base64.length>Math.ceil(limit/3)*4)throw Error('Размер вложения превышает 8 МиБ.');
      const raw=atob(r.base64);
      if(!raw.length||raw.length>limit)throw Error('Вложение недоступно.');
      return {data:Uint8Array.from(raw,c=>c.charCodeAt(0)),name:r.name||name,mime:r.mime||mime};
    }
    const show=action(isImage?'Показать фото':'Воспроизвести',()=>{
      if(state.loading||state.url||!allowed||!live())return;
      state.loading=true;show.disabled=true;show.textContent='Загрузка…';
      mediaQueue=mediaQueue.catch(()=>{}).then(async()=>{
        if(!live())return;
        try{
          const r=await bytes();if(!r||!live())return;
          const type=mediaType(r.data,r.mime);
          if(!type)throw Error('Предпросмотр недоступен. Можно сохранить файл.');
          allocate(state,'url',r.data,type);
          const media=el(type.startsWith('image/')?'img':type.startsWith('video/')?'video':'audio');
          if(media.tagName==='IMG'){media.alt=name;media.addEventListener('click',()=>openViewer(state.url,name,state));media.tabIndex=0;media.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openViewer(state.url,name,state);}});}else{media.controls=true;media.preload='metadata';media.playsInline=true;}
          media.addEventListener('error',()=>{if(live()){releaseSlot(state,'url');place.replaceChildren();show.hidden=false;show.textContent='Повторить просмотр';show.disabled=false;}});
          media.src=state.url;place.replaceChildren(media);releaseSlot(state,'thumb');thumb.hidden=true;show.hidden=true;
        }catch(e){if(live()){show.textContent='Повторить просмотр';report(e);}}
        finally{state.loading=false;if(live())show.disabled=false;}
      });
    });
    const save=action('Сохранить '+name,async()=>{
      if(!allowed||!live())return;save.disabled=true;
      try{
        const r=await bytes();if(!r||!live())return;
        const url=URL.createObjectURL(new Blob([r.data],{type:'application/octet-stream'}));
        const link=el('a');link.href=url;link.download=r.name;dialog.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
      }catch(e){if(live())report(e);}finally{if(live())save.disabled=false;}
    });
    const thumb=action('Показать миниатюру',()=>{
      if(state.thumbLoading||state.thumb||state.url||!live())return;
      state.thumbLoading=true;thumb.disabled=true;
      mediaQueue=mediaQueue.catch(()=>{}).then(async()=>{
        if(!live()||state.url)return;
        try{
          const r=await bytes(true);if(!r||!live()||state.url)return;
          const type=mediaType(r.data,r.mime);
          if(!type.startsWith('image/'))throw Error('Миниатюра недоступна');
          allocate(state,'thumb',r.data,type);
          const img=el('img',undefined,'nt-thumb');img.alt='Миниатюра '+name;
          img.addEventListener('click',()=>openViewer(state.thumb,img.alt,state));
          img.addEventListener('error',()=>{if(live()){releaseSlot(state,'thumb');place.replaceChildren();thumb.hidden=false;}});
          img.src=state.thumb;place.replaceChildren(img);thumb.hidden=true;
        }catch(e){if(live())thumb.textContent='Миниатюра недоступна — повторить';}
        finally{state.thumbLoading=false;if(live())thumb.disabled=false;}
      });
    });
    const supportsThumb=isImage||mime.startsWith('video/')||mime==='application/x-tgsticker';
    panel.append(note,place);
    if(isImage&&allowed||playable&&allowed)panel.append(show);
    if(supportsThumb&&(a.size===null||a.size>MAX_PREVIEW||!isImage))panel.append(thumb);
    if(allowed)panel.append(save);
    else panel.append(el('div','Файл превышает лимит 8 МиБ. Оригинал можно открыть в Telegram.','nt-meta'));
    if(supportsThumb&&typeof IntersectionObserver==='function'){
      state.observer=new IntersectionObserver(entries=>{
        if(entries.some(entry=>entry.isIntersecting)&&live()){
          state.observer.disconnect();
          if(isImage&&allowed&&Number.isFinite(a.size)&&a.size<=MAX_PREVIEW)show.click();
          else thumb.click();
        }
      },{root:body,rootMargin:'100px'});
      state.observer.observe(panel);
    }
    return panel;
  }
  function makeMessage(m){
    const n=el('div',undefined,'nt-message'+(m.out?' out':''));
    if(typeof m.group_id==='string'&&/^-?[0-9]{1,20}$/.test(m.group_id))n.dataset.album=m.group_id;
    if(m.reply_to)n.append(el('div','Ответ на #'+m.reply_to,'nt-meta'));
    if(m.sender_id&&!m.out)n.append(el('div','Отправитель: '+m.sender_id,'nt-meta'));
    if(m.text)n.append(el('div',m.text));
    else if(!m.media)n.append(el('div','Сообщение'));
    if(m.media&&(m.attachment||m.file_name||m.file_size))n.append(attachmentView(m,n));
    else if(m.media)n.append(el('div','Вложение недоступно для просмотра в NPCore.','nt-meta'));
    n.append(el('div',(m.date?new Date(m.date).toLocaleString('ru-RU'):'')+' · #'+m.id,'nt-meta'));
    const controls=el('div',undefined,'nt-row');
    controls.append(action('Ответить',()=>{reply=m.id;editing=null;refreshContext();input.focus();}));
    if(m.out){
      if(m.text&&!m.media)controls.append(action('Изменить',()=>{editing=m.id;reply=null;input.value=m.text;refreshContext();input.focus();}));
      controls.append(action('Удалить',async()=>{if(!confirm('Удалить это сообщение в Telegram у всех?'))return;await mutate('delete',{message_id:m.id,confirm:true});}));
    }
    n.append(controls);return n;
  }
  function labelAlbums(){
    let previous='';
    for(const node of messages.children){
      const group=node.dataset.album||'';
      const part=Boolean(group&&group===previous);
      node.classList.toggle('nt-album-part',part);
      let label=node.querySelector('.nt-album-label');
      if(group&&!part){if(!label){label=el('div','Альбом','nt-album-label');node.prepend(label);}}
      else label?.remove();
      previous=group;
    }
  }
  function mergeMessages(items,replace=false,prepend=false){
    const before=body.scrollHeight,scroll=body.scrollTop,near=before-scroll-body.clientHeight<100;
    if(replace){clearMedia();rows.clear();messages.replaceChildren();}
    for(const m of items){
      if(!Number.isSafeInteger(m.id)||m.id<=0)continue;
      const prior=rows.get(m.id),signature=JSON.stringify(m);
      if(prior?.signature===signature)continue;
      const node=makeMessage(m);
      if(prior){dropMedia(prior.node);prior.node.replaceWith(node);}
      else{const following=[...rows.keys()].filter(id=>id>m.id).sort((a,b)=>a-b)[0];messages.insertBefore(node,following?rows.get(following).node:null);}
      rows.set(m.id,{node,signature});
    }
    labelAlbums();
    if(prepend)body.scrollTop=scroll+body.scrollHeight-before;
    else if(replace||near)body.scrollTop=body.scrollHeight;
  }
  async function history({older=false,replace=false}={}){
    if(mode!=='chat'||busy||document.hidden)return;
    const g=epoch,p=peer;busy=true;
    try{const r=await rpc(search?'search':'history',{peer:p,limit:30,offset:older?oldest:0,...(search?{query:search}:{})});
      if(!active(g))return;
      if(replace)oldest=0;
      if(older||!oldest){const ids=r.messages.map(m=>m.id);if(ids.length)oldest=Math.min(...ids);more.hidden=ids.length<30;}
      if(!older&&!replace&&!search&&r.messages.length){const min=Math.min(...r.messages.map(m=>m.id));const fresh=new Set(r.messages.map(m=>m.id));for(const [id,v] of rows){if(id>=min&&!fresh.has(id)){dropMedia(v.node);v.node.remove();rows.delete(id);}}}
      mergeMessages(r.messages,replace,older);status.textContent='';
    }catch(e){if(active(g))report(e);}finally{busy=false;}
  }
  async function mutate(op,args){if(busy||mode!=='chat')return false;const g=epoch,p=peer;busy=true;let ok=false;
    try{await rpc(op,{peer:p,...args});ok=true;if(active(g)){status.textContent='';if(op==='delete'){const v=rows.get(args.message_id);if(v){dropMedia(v.node);v.node.remove();}rows.delete(args.message_id);}}}
    catch(e){if(active(g))report(e);}finally{busy=false;}if(ok&&active(g))await history();return ok;
  }
  async function upload(f,voice=false){if(!f||f.size===0||f.size>MAX_FILE){status.textContent='Размер файла должен быть от 1 байта до 8 МиБ.';return;}
    const g=epoch,buf=new Uint8Array(await f.arrayBuffer());if(!active(g))return;
    let binary='';for(let i=0;i<buf.length;i+=16384)binary+=String.fromCharCode(...buf.subarray(i,i+16384));
    if(await mutate('upload',{name:f.name,base64:btoa(binary),text:input.value,voice,...(reply?{reply_to:reply}:{})})&&active(g)){input.value='';drafts.delete(peer);reply=null;refreshContext();file.value='';}
  }
  function showChat(chat){
    const g=change('chat');peer=chat.peer_id;title.textContent=chat.title;rows=new Map();oldest=0;reply=null;editing=null;search='';
    const searchBox=el('input');searchBox.className='nt-input';searchBox.type='search';searchBox.placeholder='Поиск в переписке';
    const sr=el('div',undefined,'nt-row');sr.append(searchBox,action('Найти',()=>{if(!busy){search=searchBox.value.trim();history({replace:true});}}),action('Прочитано',()=>{const ids=[...rows.keys()];if(ids.length)mutate('read',{message_id:Math.max(...ids)});}));
    more=action('Загрузить предыдущие',()=>history({older:true}));more.hidden=true;
    messages=el('div',undefined,'nt-chat');body.append(sr,more,messages);
    context=el('div','','nt-meta');input=el('textarea');input.className='nt-input';input.rows=2;input.maxLength=4096;input.placeholder='Сообщение';input.value=drafts.get(peer)||'';
    input.addEventListener('input',()=>{if(!editing)drafts.set(peer,input.value);});
    file=el('input');file.type='file';file.className='nt-file';file.setAttribute('aria-label','Выбрать вложение');
    const actions=el('div',undefined,'nt-row');
    actions.append(action('Отправить',async()=>{const value=input.value;if(!value.trim())return;const was=editing;
      if(await mutate(was?'edit':'send',{text:value,...(was?{message_id:was}:reply?{reply_to:reply}:{})})&&active(g)){input.value='';drafts.delete(peer);editing=null;reply=null;refreshContext();}}),
      action('Отправить файл',()=>upload(file.files[0])),
      action('Отмена ответа / правки',()=>{if(editing)input.value=drafts.get(peer)||'';reply=null;editing=null;refreshContext();}));
    if(window.MediaRecorder&&navigator.mediaDevices?.getUserMedia){
      const record=action('Записать аудио',async()=>{
        if(recording){recording.rec.stop();return;}
        try{const stream=await navigator.mediaDevices.getUserMedia({audio:true});if(!active(g)){stream.getTracks().forEach(t=>t.stop());return;}
          const mime=['audio/ogg;codecs=opus','audio/webm;codecs=opus','audio/mp4'].find(x=>MediaRecorder.isTypeSupported(x));
          const rec=new MediaRecorder(stream,mime?{mimeType:mime}:{}), chunks=[];const state={stream,rec,cancel:false};recording=state;
          let total=0;rec.ondataavailable=e=>{total+=e.data.size;if(total>MAX_FILE){state.cancel=true;if(rec.state!=='inactive')rec.stop();}else chunks.push(e.data);};
          rec.onstop=()=>{stream.getTracks().forEach(t=>t.stop());if(recording===state)recording=null;record.textContent='Записать аудио';if(state.cancel||!active(g))return;
            const type=rec.mimeType||'',ext=type.includes('ogg')?'ogg':type.includes('mp4')?'m4a':'webm';
            if(confirm('Отправить записанное аудио в этот чат?'))upload(new File(chunks,'voice.'+ext,{type}),ext==='ogg');
          };rec.start(1000);record.textContent='Остановить запись';
        }catch(e){if(recording)stopRecording();report(Error('Микрофон недоступен'));}
      });actions.append(record);
    }
    composer.append(context,input,file,actions);history({replace:true});
  }
  function open(){
    if(dialog.open)return;
    dialog.showModal();
    // This dialog is outside the normal tab switcher. Record only a real open.
    try{
      window.NPMiniappNext?.recordTabVisit?.('android-telegram');
      window.NPMiniappNext?.refreshContinue?.();
    }catch(_){}
    showList();timer=setInterval(()=>{if(dialog.open&&!document.hidden&&mode==='chat'&&!search&&!busy&&!editing)history({replace:rows.size===0});},8000);}
  window.NPCoreTelegramBack=()=>{if(!dialog.open)return false;if(viewer){closeViewer();return true;}if(mode==='list')dialog.close();else showList();return true;};
  dialog.addEventListener('close',()=>{epoch++;clearInterval(timer);stopRecording();clearMedia();rows.clear();drafts.clear();body.replaceChildren();composer.replaceChildren();status.textContent='';mode='';peer=null;});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stopRecording();});
  const entry=action('',open);entry.classList.add('nt-entry');entry.id='np-android-telegram-entry';
  entry.dataset.tab='android-telegram';entry.dataset.searchAliases='Telegram Телеграм чаты чат переписка сообщения мессенджер telegram chats';
  const entryIcon=el('span','💬','tab-icon');entryIcon.setAttribute('aria-hidden','true');
  entry.append(entryIcon,el('span',' Telegram — выбранные чаты','tab-label'));
  const anchor=document.querySelector('.tabs');if(anchor)anchor.after(entry);else document.body.prepend(entry);
})();

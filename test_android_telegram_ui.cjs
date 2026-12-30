const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const code=fs.readFileSync('android_telegram_ui.js','utf8');
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));

function setup(owner=true,attachments=[],options={}){
  const dom=new JSDOM('<!doctype html><html><head></head><body><div class="tabs"></div></body></html>',{url:'https://test.invalid/android/app',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,calls=[];
  if(options.nativePrivacy)Object.defineProperty(w.navigator,'userAgent',{value:'NPCoreAndroidPrivacy/1'});
  const nativePrompts=[];if(options.nativePrivacy)w.prompt=(name,value)=>{nativePrompts.push([name,value]);return 'ok';};
  if(options.outgoing){Object.defineProperty(w.crypto,'subtle',{value:require('node:crypto').webcrypto.subtle});w.TextEncoder=TextEncoder;}
  let privacy={read_lock:false,hide_previews:false,notifications:'hidden',...(options.privacy||{})};
  let revision='a'.repeat(32),watchPending=null,failOnce=!!options.failOnce,failUploadOnce=!!options.failUploadOnce;const receipts=new Set();
  function updateRevision(){revision=revision==='a'.repeat(32)?'b'.repeat(32):'a'.repeat(32);if(watchPending){const resolve=watchPending;watchPending=null;resolve({revision});}}
  let listUnread=options.initialUnread??(options.listRead?3:1),listLastId=options.listRead?250:10,manualUnread=false;
  let forumUnread=options.forumUnread??2;
  const forumTopics=options.forumRows||[{id:1,title:'Общее',unread:0,last_id:31},{id:10,title:'Задачи',unread:2,last_id:12},{id:20,title:'Документы',unread:1,last_id:21}];
  const savedDrafts={},archived=new Set();let selected=[], messages=[{id:10,text:'<img src=x onerror=alert(1)>',out:false,date:'2026-12-11T12:00:00Z',sender_id:'11',media:false},...attachments];
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
  w.confirm=()=>true;
  w.matchMedia=()=>({matches:false});
  const clipboard=[];Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async text=>clipboard.push(text)}});
  const urls=[],revoked=[];w.URL.createObjectURL=blob=>{urls.push(blob);return 'blob:https://test.invalid/'+urls.length;};w.URL.revokeObjectURL=url=>revoked.push(url);
  if(owner)w.NPCoreAndroidUid=42;
  if(options.userChats)w.NPCoreUserTelegram=true;
  let linkState=options.linkState||'disconnected';
  w.fetch=async (url,fetchOptions)=>{
    assert.equal(url,options.userChats?'/api/android/user-telegram/command':'/api/android/telegram/command');
    assert.equal(fetchOptions.credentials,'same-origin');
    assert.equal(fetchOptions.cache,'no-store');
    const req=JSON.parse(fetchOptions.body);calls.push(req);let data={};
    if(req.op==='link_begin')linkState='pending';
    if(req.op==='link_cancel'||req.op==='link_disconnect')linkState='disconnected';
    if(req.op.startsWith('link_'))return {ok:true,json:async()=>({state:linkState,...(linkState==='pending'?{qr:Array(25).fill('1'.repeat(25)),ttl_ms:options.qrTTL??30000}:{})})};
    if(req.op==='list')data={selected,...(options.forum?{forum_topics:true}:{}),...(options.manualOffline?{manual_offline:true}:{}),...(options.watch?{watch:true}:{}),...((options.outgoing||options.userChats)?{outgoing_ids:true}:{}),...(options.privacy?{privacy}:{}),...(options.chats3?{chats3:true,archived:[...archived]}:{}),...(options.chats8?{chats8:true}:{})};
    if(req.op==='set_offline'){assert.deepEqual(req,{op:'set_offline',confirm:true});if(options.beforeOffline)await options.beforeOffline();if(options.failOffline)return {ok:false,status:503};data={owner:options.offlineOwner??42,ok:options.offlineOk??true};}
    if(req.op==='archive'){if(req.enabled)archived.add(req.peer);else archived.delete(req.peer);}
    if(req.op==='search_selected')data={matches:req.peers.map(peer_id=>({peer_id,id:10,text:'synthetic search',date:'2026-12-11T12:00:00Z'})),failed:[],capped:[]};
    if(req.op==='transcribe')data={text:'synthetic voice',pending:false};
    if(req.op==='set_privacy'){privacy={read_lock:req.read_lock,hide_previews:req.hide_previews,notifications:req.notifications};data=privacy;}
    if(req.op==='watch'){
      if(req.since!==revision)data={revision};else data=await new Promise(resolve=>{watchPending=resolve;fetchOptions.signal?.addEventListener?.('abort',()=>resolve({revision}));});
    }
    if(req.op==='drafts')data={drafts:savedDrafts};
    if(req.op==='save_draft'){if(req.text)savedDrafts[req.peer]=req.text;else delete savedDrafts[req.peer];}
    if(req.op==='catalog')data={...(Object.hasOwn(options,'selfPresence')?{owner:options.selfOwner??42,self_presence:options.selfPresence}:{}),dialogs:[{peer_id:'42',title:'Избранное',unread:0,is_saved:true},{peer_id:'11',title:'Test chat',unread:listUnread,...(manualUnread?{unread_mark:true}:{}),last_id:options.listRead?listLastId:Math.max(...messages.map(m=>m.id)),...(selected.some(x=>x.peer_id==='11')?{avatar_key:'123',...(options.presence?{presence:options.presence}: {})}:{})},{peer_id:'12',title:'Other chat',unread:0}]};
    if(req.op==='catalog'&&options.forum)data.dialogs.push({peer_id:'-1000000000100',title:'Рабочая группа',unread:forumUnread,last_id:12,...(selected.some(x=>x.peer_id==='-1000000000100')?{forum:true,last_topic_id:10,kind:'group'}:{})});
    if(req.op==='forum'){
      assert.equal(req.peer,'-1000000000100');
      const topics=forumTopics;
      if(req.action==='list')data={topics,cursor:null,manage:true,group_unread:forumUnread};
      else if(req.action==='resolve'){
        if(req.topic_id!==10||req.message_id!==12)return {ok:false,status:403};
        data={topic:topics[1],manage:true};
      }else if(req.action==='history'){
        const topic=topics.find(t=>t.id===req.topic_id);assert.ok(topic);
        data={topic,messages:[{id:topic.last_id,text:'Текст '+topic.title,out:false,date:null}],next_offset:0};
      }else if(req.action==='send'){assert.ok(/^[0-9a-f]{32}$/.test(req.request_id));data={ok:true};}
      else if(req.action==='read'){assert.equal(req.confirm,true);data={ok:true};}
      else if(req.action==='read_all'){assert.equal(req.confirm,true);if(privacy.read_lock)return {ok:false,status:403};if(options.forumPartial)data={ok:false,partial:true,read_topics:0,failed_topics:1};else{forumUnread=0;topics.forEach(t=>{t.unread=0;t.unread_unknown=false;});data={ok:true,partial:false,read_topics:2,failed_topics:0};}}
      else data={ok:true};
    }
    if(req.op==='add')selected.push({peer_id:req.peer,notifications:true});
    if(req.op==='remove')selected=selected.filter(x=>x.peer_id!==req.peer);
    if(req.op==='notifications'){if(options.failNotification)return {ok:false,status:503};selected.find(x=>x.peer_id===req.peer).notifications=req.enabled;data={ok:true};}
    if(req.op==='history'||req.op==='search'){if(options.beforeHistory)await options.beforeHistory(req);data={messages:options.historyWindows?messages.filter(m=>!req.offset||m.id<req.offset).sort((a,b)=>a.id-b.id).slice(-(req.limit||30)):messages,read_outbox_max_id:11,read_inbox_max_id:9,...(Object.hasOwn(options,'presence')?{presence:options.presence}:{})};}
    if(req.op==='activity'){assert.ok(selected.some(x=>x.peer_id===req.peer));data={activity:options.activity||null};}
    if(req.op==='mark_unread'){assert.equal(req.confirm,true);assert.ok(selected.some(x=>x.peer_id===req.peer));manualUnread=true;data={ok:true};}
    if(req.op==='pinned_messages'){assert.equal(req.peer,'11');data={messages:[{id:10,text:'<img src=x onerror=alert(1)>',date:'2026-12-11T12:00:00Z'}],more:false};}
    if(req.op==='peer_profile'){assert.equal(req.peer,'11');data={title:'Synthetic profile',kind:'private',username:'test_user',verified:true,presence:{kind:'recently'}};}
    if(req.op==='read'){
      assert.equal(req.peer,'11');assert.equal(req.message_id,options.listRead?listLastId:Math.max(...messages.map(m=>m.id)));
      if(options.beforeRead)await options.beforeRead(req);
      if(options.failRead||privacy.read_lock)return {ok:false,status:403};
      manualUnread=false;listUnread=options.newUnreadAfterRead?1:0;if(options.newUnreadAfterRead)listLastId++;
      data={ok:true};updateRevision();
    }
    if(req.op==='first_unread')data={message_id:10};
    if(req.op==='react'){messages=messages.map(m=>m.id===req.message_id?{...m,reactions:req.emoji?[{emoji:req.emoji,count:1,chosen:true}]:[]}:m);}
    if(req.op==='pin'){messages=messages.map(m=>m.id===req.message_id?{...m,pinned:req.enabled}:m);}
    if(req.op==='album'){let mid=Math.max(...messages.map(x=>x.id));const fresh=req.files.map((f,i)=>({id:++mid,text:i===0?req.text:'',out:true,date:null,media:true,group_id:'123',attachment:{name:f.name,size:4,mime:'image/jpeg'},base64:f.base64}));messages=[...messages,...fresh];data={messages:fresh};}
    if(req.op==='avatar'){assert.ok(selected.some(x=>x.peer_id===req.peer));assert.equal(req.peer,'11');data={mime:'image/jpeg',base64:'/9j/2Q=='};}
    if(req.op==='download'||req.op==='preview'){const m=messages.find(x=>x.id===req.message_id);data={name:m.attachment.name,mime:req.op==='preview'?'image/jpeg':m.attachment.mime,base64:req.op==='preview'?'/9j/2Q==':m.base64};}
    if(req.op==='send'&&req.request_id&&receipts.has(req.request_id))return {ok:true,json:async()=>({ok:true,deduplicated:true})};
    if(req.op==='send'){if(req.request_id)receipts.add(req.request_id);const mid=Math.max(...messages.map(x=>x.id))+1;const original=messages.find(x=>x.id===req.reply_to);messages=[...messages,{id:mid,text:req.text,out:true,date:null,media:false,reply_to:req.reply_to,reply_preview:original?{id:original.id,text:original.text,out:original.out}:undefined}];}
    if(req.op==='send'&&failOnce){failOnce=false;return {ok:false,status:503};}
    if(req.op==='send'){if(options.beforeSendAck)await options.beforeSendAck(req);if(options.sendAck)data={message:messages.at(-1)};}
    if(req.op==='upload'&&req.request_id&&receipts.has(req.request_id))return {ok:true,json:async()=>({ok:true,deduplicated:true})};
    if(req.op==='upload'){if(req.request_id)receipts.add(req.request_id);messages=[...messages,{id:Math.max(...messages.map(x=>x.id))+1,text:req.text,out:true,date:null,media:true,attachment:{name:req.name,size:3,mime:'application/octet-stream'},base64:req.base64}];if(failUploadOnce){failUploadOnce=false;return {ok:false,status:503};}}
    if(req.op==='edit'){messages=messages.map(x=>x.id===req.message_id?{...x,text:req.text}:x);}
    if(req.op==='delete'){messages=messages.filter(x=>x.id!==req.message_id);}
    return {ok:true,json:async()=>JSON.parse(JSON.stringify(data))};
  };
  w.XMLHttpRequest=class{
    constructor(){this.upload={};this.status=0;}
    open(method,url){assert.equal(method,'POST');this.url=url;}
    setRequestHeader(name,value){assert.equal(name,'Content-Type');assert.equal(value,'application/json');}
    send(body){
      assert.equal(this.withCredentials,true);
      this.upload.onprogress?.({lengthComputable:true,loaded:50,total:100});
      Promise.resolve().then(async()=>{
        if(options.beforeUpload)await options.beforeUpload();
        this.upload.onload?.();
        const response=await w.fetch(this.url,{method:'POST',credentials:'same-origin',cache:'no-store',body});
        this.status=response.status||(response.ok?200:500);
        this.responseText=response.ok?JSON.stringify(await response.json()):'';
        this.onload?.();
      }).catch(()=>this.onerror?.());
    }
  };
  if(options.recording){
    Object.defineProperty(w.navigator,'userAgent',{value:'NPCoreAndroidMedia/1'});
    w.prompt=(name,value)=>{nativePrompts.push([name,value]);return options.permission||'ok';};
    const track={stop(){options.recording.stopped++;}};
    const stream={getTracks:()=>[track]};
    Object.defineProperty(w.navigator,'mediaDevices',{value:{getUserMedia:async constraints=>{
      options.recording.constraints.push(constraints);
      if(options.recording.error)throw Object.assign(Error('synthetic'),{name:options.recording.error});
      if(options.recording.wait)await options.recording.wait;
      return stream;
    }}});
    w.HTMLMediaElement.prototype.play=()=>Promise.resolve();
    w.MediaRecorder=class{
      static isTypeSupported(){return true;}
      constructor(stream,opts){this.mimeType=opts.mimeType;this.state='inactive';}
      start(){this.state='recording';}
      stop(){this.state='inactive';this.ondataavailable?.({data:new w.Blob(['synthetic'],{type:this.mimeType})});this.onstop?.();}
    };
  }
  if(options.nativeRecording){
    Object.defineProperty(w.navigator,'userAgent',{value:'NPCoreAndroidMedia/1 NPCoreAndroidNativeRecord/1'});
    const id='12345678-1234-1234-1234-123456789abc';
    w.prompt=(name,value)=>{
      nativePrompts.push([name,value]);
      if(name==='NPCore:media-permissions:v1')return options.permission||'ok';
      assert.equal(name,'NPCore:chat-record:v1');
      if(value.startsWith('begin:'))return 'ok:'+id;
      if(value==='state:'+id)return options.nativeRecording.state||'ready:9';
      if(value==='read:'+id+':0')return w.btoa('synthetic');
      if(value==='cancel:'+id)return 'ok';
      throw Error('Unexpected native call');
    };
    Object.defineProperty(w.navigator,'mediaDevices',{value:{getUserMedia(){throw Error('WebView capture must not be used');}}});
  }
  if(options.configureWindow)options.configureWindow(w);
  if(options.seedStorage)for(const [k,v] of Object.entries(options.seedStorage))w.localStorage.setItem(k,JSON.stringify(v));
  w.eval(options.testMediaBudget?code.replace('MEDIA_BUDGET=32*1024*1024','MEDIA_BUDGET='+options.testMediaBudget):code);
  const find=(text,scope=w.document)=>[...scope.querySelectorAll('button')].find(x=>x.textContent===text||x.getAttribute('aria-label')===text);
  const press=async(text,scope)=>{const b=find(text,scope);assert.ok(b,'missing '+text);b.click();for(let i=0;i<5;i++)await tick();};
  return {dom,w,calls,find,press,urls,revoked,clipboard,savedDrafts,updateRevision,nativePrompts};
}

test('no UI if Android identity absent',()=>{const {dom,w}=setup(false);try{assert.equal(w.document.querySelector('.nt-entry'),null);}finally{dom.window.close();}});

test('selected chat lifecycle, plain-text rendering, send/edit/delete/read',async()=>{
  const {dom,w,calls,press,find}=setup();try{
    await press('💬 Чаты');assert.ok(w.document.querySelector('dialog').open);
    await press('Настройки');
    const row=[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat'));
    await press('Добавить',row);
    assert.ok(calls.some(x=>x.op==='add'&&x.peer==='11'));
    await press('Назад');await press('Test chat · 1 непрочитанных');
    assert.equal(w.document.querySelector('.nt-message img'),null);
    assert.ok(w.document.querySelector('.nt-message').textContent.includes('<img src=x'));
    const input=w.document.querySelector('textarea');input.value='new text';input.dispatchEvent(new w.Event('input'));
    await press('Отправить');
    assert.ok(calls.some(x=>x.op==='send'&&x.text==='new text'));
    assert.equal(input.value,'');
    await press('Меню чата');await press('Пометить как прочитанное');assert.ok(calls.some(x=>x.op==='read'&&x.message_id===11));
    const own=w.document.querySelector('.nt-message.out');assert.equal(own.querySelector('.nt-check').getAttribute('aria-label'),'Прочитано');assert.equal(own.querySelectorAll('.nt-check svg').length,1);own.click();await press('Изменить');
    assert.equal(input.value,'new text');input.value='corrected';input.dispatchEvent(new w.Event('input'));await press('Отправить');
    assert.ok(calls.some(x=>x.op==='edit'&&x.message_id===11&&x.text==='corrected'));
    w.document.querySelector('.nt-message.out').click();await press('Удалить');
    assert.ok(calls.some(x=>x.op==='delete'&&x.confirm===true));
    await press('Меню чата');await press('Настройки Telegram');
    const selected=[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat'));
    const cb=selected.querySelector('input');cb.click();await tick();
    assert.ok(calls.some(x=>x.op==='notifications'&&x.enabled===false));
    await press('Убрать',selected);
    assert.ok(calls.some(x=>x.op==='remove'&&x.peer==='11'));
    await press('Закрыть');assert.equal(w.document.querySelector('.nt-message'),null);
  }finally{dom.window.close();}
});


test('safe photo preview and media cleanup; oversized and active content never previewed',async()=>{
  const photos=[
    {id:20,text:'Photo caption',out:false,media:true,group_id:'9007199254740993',attachment:{name:'pic.jpg',mime:'image/jpeg',size:4},base64:'/9j/2Q=='},
    {id:21,text:'',out:false,media:true,group_id:'9007199254740993',attachment:{name:'voice.ogg',mime:'audio/ogg',size:4},base64:'T2dnUw=='},
    {id:22,text:'',out:false,media:true,attachment:{name:'large.mp4',mime:'video/mp4',size:9*1024*1024},base64:''},
    {id:23,text:'',out:false,media:true,attachment:{name:'evil.html',mime:'text/html',size:5},base64:'PGI+eD4='},
    {id:24,text:'',out:false,media:true,attachment:{name:'fake.jpg',mime:'image/jpeg',size:5},base64:'PGI+eD4='}
  ];
  const {dom,w,calls,press,urls,revoked}=setup(true,photos);try{
    await press('💬 Чаты');await press('Настройки');
    await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat')));
    await press('Назад');await press('Test chat · 1 непрочитанных');
    const card=name=>[...w.document.querySelectorAll('.nt-attachment')].find(x=>x.textContent.includes(name));
    await press('Показать фото',card('pic.jpg'));
    assert.equal(card('pic.jpg').querySelector('img').alt,'pic.jpg');
    assert.equal(urls[0].type,'image/jpeg');
    assert.equal(w.document.querySelectorAll('.nt-album-label').length,1);
    assert.equal(w.document.querySelectorAll('.nt-album-part').length,1);
    card('pic.jpg').querySelector('img').click();
    assert.ok(w.document.querySelector('.nt-viewer img'));
    assert.equal(w.NPCoreTelegramBack(),true);
    assert.equal(w.document.querySelector('.nt-viewer'),null);
    await press('Воспроизвести',card('voice.ogg'));
    assert.equal(card('voice.ogg').querySelector('audio').controls,true);
    assert.ok(card('large.mp4').textContent.includes('лимит 8 МиБ'));
    assert.equal(card('large.mp4').querySelectorAll('button').length,1);
    await press('Показать миниатюру',card('large.mp4'));
    assert.ok(card('large.mp4').querySelector('img.nt-thumb'));
    assert.ok(calls.some(x=>x.op==='preview'&&x.message_id===22));
    assert.equal(card('evil.html').querySelectorAll('button').length,1);
    await press('Показать фото',card('fake.jpg'));
    assert.equal(card('fake.jpg').querySelector('img'),null);
    assert.equal(urls.length,3);
    assert.ok(!calls.some(x=>x.op==='download'&&[22,23].includes(x.message_id)));
    await press('Меню чата');await press('Закрыть Telegram');
    assert.equal(revoked.length,3);
  }finally{dom.window.close();}
});

test('Telegram-style composer and context menu keep message actions compact',async()=>{
  const {dom,w,calls,press,clipboard}=setup();try{
    await press('💬 Чаты');await press('Настройки');
    await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat')));
    await press('Назад');await press('Test chat · 1 непрочитанных');
    const incoming=w.document.querySelector('.nt-message'),input=w.document.querySelector('textarea');
    assert.equal(incoming.querySelectorAll('button').length,0);
    assert.ok(!incoming.textContent.includes('Отправитель:'));
    assert.equal(w.document.querySelector('.nt-search').hidden,true);
    incoming.click();assert.ok(w.document.querySelector('.nt-overlay'));await press('Копировать текст');
    assert.equal(clipboard[0],'<img src=x onerror=alert(1)>');
    incoming.click();await press('Переслать');await press('Test chat');
    assert.ok(calls.some(x=>x.op==='forward'&&x.peer==='11'&&x.target_peer==='11'&&x.confirm===true&&x.message_id===10));
    incoming.click();await press('Ответить');assert.equal(w.document.querySelector('.nt-compose-context').hidden,false);
    assert.ok(w.document.querySelector('.nt-compose-context').textContent.includes('<img src=x'));
    input.value='reply';input.dispatchEvent(new w.Event('input'));await press('Отправить');
    assert.ok(calls.some(x=>x.op==='send'&&x.reply_to===10&&x.text==='reply'));
    const out=w.document.querySelector('.nt-message.out');
    assert.ok(out.querySelector('.nt-quote').textContent.includes('<img src=x'));
    assert.equal(w.document.querySelector('.nt-compose-context').hidden,true);
    input.value='saved draft';input.dispatchEvent(new w.Event('input'));
    out.click();await press('Изменить');assert.equal(input.value,'reply');
    await press('Отменить ответ или правку');assert.equal(input.value,'saved draft');
    await press('Поиск');assert.equal(w.document.querySelector('.nt-search').hidden,false);
    const search=w.document.querySelector('.nt-search input');search.value='reply';
    await press('Найти');assert.ok(calls.some(x=>x.op==='search'&&x.query==='reply'));
    await press('Закрыть поиск');
    assert.equal(w.document.querySelector('.nt-search').hidden,true);
    const file=w.document.querySelector('input[type=file]');
    Object.defineProperty(file,'files',{value:[{name:'a.txt',size:3,arrayBuffer:async()=>new Uint8Array([97,98,99]).buffer}],configurable:true});
    file.dispatchEvent(new w.Event('change'));assert.ok(w.document.querySelector('.nt-file-chip').textContent.includes('a.txt'));
    await press('Отправить файл');assert.ok(calls.some(x=>x.op==='upload'&&x.name==='a.txt'&&x.base64==='YWJj'&&x.text==='saved draft'));
    assert.equal(w.document.querySelector('.nt-file-chip').hidden,true);
    await press('Назад');await press('Test chat · 1 непрочитанных');assert.equal(w.document.querySelector('textarea').value,'');
    assert.ok(w.document.querySelector('.nt-date'));
  }finally{dom.window.close();}
});

test('Saved Messages can be selected and attachment-only sends need no caption',async()=>{
  const {dom,w,calls,press,find}=setup();try{
    await press('💬 Чаты');await press('Настройки');
    const saved=[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Избранное'));
    await press('Добавить',saved);
    assert.ok(calls.some(x=>x.op==='add'&&x.peer==='42'));
    await press('Назад');await press('Избранное · 0 непрочитанных');
    const file=w.document.querySelector('input[type=file]'),input=w.document.querySelector('textarea');
    assert.equal(input.value,'');
    assert.equal(find('Отправить').disabled,true);
    const f=new w.File(['abc'],'empty-caption.txt',{type:'text/plain'});
    Object.defineProperty(file,'files',{value:[f],configurable:true});
    file.dispatchEvent(new w.Event('change'));
    const send=find('Отправить файл');assert.equal(send.hidden,false);assert.equal(send.disabled,false);
    assert.equal(input.placeholder,'Подпись (необязательно)');
    await press('Отправить файл');
    const uploads=calls.filter(x=>x.op==='upload');
    assert.equal(uploads.length,1);assert.equal(uploads[0].peer,'42');assert.equal(uploads[0].text,'');assert.equal(uploads[0].base64,'YWJj');
    assert.equal(w.document.querySelector('.nt-file-chip').hidden,true);
    assert.equal(input.placeholder,'Сообщение');
    assert.ok(w.document.querySelector('.nt-message.out').textContent.includes('empty-caption.txt'));
  }finally{dom.window.close();}
});

test('visual refresh uses owner-selected lazy avatars, Saved Messages icon and memory-only cache',async()=>{
  const {dom,w,calls,press,find}=setup();try{
    await press('💬 Чаты');await press('Настройки');
    const settings=[...w.document.querySelectorAll('.nt-item')];
    await press('Добавить',settings.find(x=>x.textContent.includes('Избранное')));
    await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat')));
    assert.equal(calls.filter(x=>x.op==='avatar').length,0);
    await press('Назад');
    const dialog=w.document.getElementById('npcore-telegram-dialog');
    assert.ok(dialog.classList.contains('nt-dark'));
    const saved=find('Избранное · 0 непрочитанных'),normal=find('Test chat · 1 непрочитанных');
    assert.ok(saved.querySelector('.nt-avatar[data-saved="1"] svg'));
    assert.equal(saved.querySelector('.nt-avatar img'),null);
    assert.ok(normal.querySelector('.nt-avatar img').src.startsWith('data:image/jpeg;base64,'));
    assert.equal(calls.filter(x=>x.op==='avatar').length,1);
    await press('Test chat · 1 непрочитанных');
    assert.ok(dialog.querySelector('.nt-top .nt-avatar img'));
    assert.equal(calls.filter(x=>x.op==='avatar').length,1);
    assert.ok(dialog.querySelector('.nt-list').classList.contains('nt-enter-chat'));
    assert.equal(calls.filter(x=>x.op==='read').length,0);
    await press('Назад');
    assert.ok(dialog.querySelector('.nt-list').classList.contains('nt-enter-list'));
    assert.equal(calls.filter(x=>x.op==='avatar').length,1);
    await press('Избранное · 0 непрочитанных');
    assert.ok(dialog.querySelector('.nt-top .nt-avatar[data-saved="1"] svg'));
    await press('Меню чата');await press('Закрыть Telegram');
    assert.equal(dialog.querySelector('.nt-avatar img'),null);
    assert.equal([...Array(w.localStorage.length)].map((_,i)=>w.localStorage.key(i)).filter(k=>/avatar/i.test(k)).length,0);
    await press('💬 Чаты');
    assert.equal(calls.filter(x=>x.op==='avatar').length,2);
  }finally{dom.window.close();}
});

test('Chats 2.0: pin and filter, unread boundary and no implicit read, reactions and bulk forwarding',async()=>{
  const {dom,w,calls,press,find}=setup();try{
    await press('💬 Чаты');await press('Настройки');
    for(const title of ['Test chat','Other chat']){
      const row=[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes(title));await press('Добавить',row);
    }
    await press('Назад');
    const other=find('Other chat · 0 непрочитанных');other.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
    await press('Закрепить чат');assert.ok(w.document.querySelector('.nt-chat-row').textContent.includes('Other chat'));
    await press('Непрочитанные');assert.equal(find('Other chat · 0 непрочитанных').hidden,true);
    await press('Все');await press('Test chat · 1 непрочитанных');
    assert.ok(w.document.querySelector('.nt-unread-line'));
    await press('Меню чата');await press('К первому непрочитанному');
    assert.ok(calls.some(x=>x.op==='first_unread'&&x.peer==='11'));
    w.document.querySelector('.nt-message').click();await press('Реакция');await press('👍');
    assert.ok(calls.some(x=>x.op==='react'&&x.emoji==='👍'));
    assert.match(w.document.querySelector('.nt-reactions').textContent,/👍/);
    w.document.querySelector('.nt-message').click();await press('Закрепить сообщение');
    assert.ok(calls.some(x=>x.op==='pin'&&x.enabled===true&&x.confirm===true));
    w.document.querySelector('.nt-message').click();await press('Выделить');
    assert.ok(w.document.querySelector('.nt-selected'));
    await press('Меню чата');await press('Переслать выбранные (1)');await press('Other chat');
    assert.ok(calls.some(x=>x.op==='forward_many'&&x.target_peer==='12'&&x.message_ids[0]===10));
    assert.equal(calls.filter(x=>x.op==='read').length,0);
  }finally{dom.window.close();}
});

test('Chats 2.0: captionless album, drafts and plain-text safety',async()=>{
  const {dom,w,calls,press,savedDrafts}=setup();try{
    await press('💬 Чаты');await press('Настройки');await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat')));
    await press('Назад');await press('Test chat · 1 непрочитанных');
    const file=w.document.querySelector('input[type=file]'),input=w.document.querySelector('textarea');
    const files=['one.jpg','two.jpg'].map(name=>new w.File([new Uint8Array([255,216,255,217])],name,{type:'image/jpeg'}));
    Object.defineProperty(file,'files',{value:files,configurable:true});
    file.dispatchEvent(new w.Event('change'));assert.match(w.document.querySelector('.nt-file-chip').textContent,/2 фото/);
    await press('Отправить файл');assert.ok(calls.some(x=>x.op==='album'&&x.files.length===2&&x.text===''));
    assert.equal(w.document.querySelector('.nt-file-chip').hidden,true);
    input.value='черновик';input.dispatchEvent(new w.Event('input'));
    await press('Назад');assert.equal(savedDrafts['11'],'черновик');
    await press('Закрыть');await press('💬 Чаты');await press('Test chat · 1 непрочитанных');
    assert.equal(w.document.querySelector('textarea').value,'черновик');
    assert.equal(w.document.querySelector('.nt-text img'),null);
    assert.equal(calls.filter(x=>x.op==='read').length,0);
  }finally{dom.window.close();}
});


test('privacy controls hide previews and disable manual read',async()=>{
  const {dom,w,calls,press,find}=setup(true,[],{privacy:{}});try{
    await press('💬 Чаты');await press('Настройки');
    await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat')));
    const panel=[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Конфиденциальность NPCore'));
    const controls=panel.querySelectorAll('input[type=checkbox]');
    controls[0].click();for(let i=0;i<5;i++)await tick();
    controls[1].click();for(let i=0;i<5;i++)await tick();
    assert.ok(calls.some(x=>x.op==='set_privacy'&&x.read_lock&&x.hide_previews));
    await press('Назад');
    assert.equal(w.document.querySelector('.nt-chat-preview').textContent,'Содержимое скрыто');
    await press('Test chat · 1 непрочитанных');await press('Меню чата');
    assert.ok(find('Пометить как прочитанное'));
    await press('Пометить как прочитанное');
    assert.ok(find('Открыть настройки конфиденциальности'));
    await press('Открыть настройки конфиденциальности');
    assert.equal(w.document.querySelector('[data-read-lock]').checked,true);
    assert.match(w.document.querySelector('.nt-status').textContent,/отключи запрет/);
    assert.ok(!calls.some(x=>x.op==='read'));
  }finally{dom.window.close();}
});

test('outgoing request ID reused after a lost response and draft preserved',async()=>{
  const {dom,w,calls,press}=setup(true,[],{outgoing:true,failOnce:true});try{
    await press('💬 Чаты');await press('Настройки');
    await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat')));
    await press('Назад');await press('Test chat · 1 непрочитанных');
    const input=w.document.querySelector('textarea');input.value='retry safely';input.dispatchEvent(new w.Event('input'));
    await press('Отправить');
    for(let i=0;i<20&&!calls.some(x=>x.op==='send');i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(input.value,'retry safely');
    await press('Отправить');
    for(let i=0;i<20&&input.value;i++)await new Promise(r=>setTimeout(r,5));
    const sent=calls.filter(x=>x.op==='send');
    assert.equal(sent.length,2);assert.match(sent[0].request_id,/^[a-f0-9]{32}$/);
    assert.equal(sent[0].request_id,sent[1].request_id);
    assert.equal(input.value,'');
    assert.equal([...w.document.querySelectorAll('.nt-message.out')].filter(n=>n.textContent.includes('retry safely')).length,1);
  }finally{dom.window.close();}
});

test('revision change refreshes without implicit read and preserves composer',async()=>{
  const {dom,w,calls,press,updateRevision}=setup(true,[],{watch:true});try{
    await press('💬 Чаты');await press('Настройки');
    await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat')));
    await press('Назад');await press('Test chat · 1 непрочитанных');
    const input=w.document.querySelector('textarea');input.value='unsent';input.dispatchEvent(new w.Event('input'));
    await new Promise(r=>setTimeout(r,900));
    const n=calls.filter(x=>x.op==='history').length;
    updateRevision();
    for(let i=0;i<30&&calls.filter(x=>x.op==='history').length===n;i++)await new Promise(r=>setTimeout(r,20));
    assert.ok(calls.filter(x=>x.op==='history').length>n);
    assert.equal(w.document.querySelector('textarea'),input);
    assert.equal(input.value,'unsent');assert.ok(!calls.some(x=>x.op==='read'));
    await press('Меню чата');await press('Закрыть Telegram');
    assert.equal(w.document.querySelector('.nt-message'),null);
  }finally{dom.window.close();}
});


test('native privacy controls only invoke supported owner APK bridge',async()=>{
  for(const nativePrivacy of [false,true]){
    const {dom,w,press,find,nativePrompts}=setup(true,[],{privacy:{},nativePrivacy});
    try{
      await press('💬 Чаты');await press('Настройки');
      if(nativePrivacy){
        await press('Блокировка приложения и защита экрана');
        assert.deepEqual(nativePrompts,[['NPCore:privacy:v1','settings']]);
      }else{
        assert.equal(find('Блокировка приложения и защита экрана'),undefined);
        assert.ok(w.document.body.textContent.includes('NPCore 0.2.16'));
      }
    }finally{dom.window.close();}
  }
});


test('Chats 3: local archive is reversible without deleting selected chat',async()=>{
  const {dom,w,press,calls}=setup(true,[],{chats3:true});try{
    await press('💬 Чаты');await press('Настройки');
    await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat')));
    await press('Назад');
    let row=w.document.querySelector('.nt-chat-row');row.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
    await press('В архив NPCore');assert.equal(w.document.querySelector('.nt-chat-row').hidden,true);
    await press('Архив');row=w.document.querySelector('.nt-chat-row');assert.equal(row.hidden,false);
    row.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
    await press('Вернуть из архива');await press('Все');assert.equal(w.document.querySelector('.nt-chat-row').hidden,false);
    assert.deepEqual(calls.filter(x=>x.op==='archive').map(x=>x.enabled),[true,false]);
    assert.ok(!calls.some(x=>x.op==='remove'||x.op==='delete'||x.op==='read'));
  }finally{dom.window.close();}
});

test('Chats 3: global search and notification target only selected peers',async()=>{
  const {dom,w,press,calls}=setup(true,[],{chats3:true});try{
    await press('💬 Чаты');await press('Настройки');
    await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat')));
    await press('Назад');await press('Поиск сообщений');
    w.document.querySelector('.nt-list input[type=search]').value='word';await press('Найти');
    assert.deepEqual(calls.find(x=>x.op==='search_selected').peers,['11']);
    const result=[...w.document.querySelectorAll('.nt-list button')].find(x=>x.textContent.includes('synthetic search'));
    assert.ok(result);result.click();for(let i=0;i<8;i++)await tick();
    assert.ok(w.document.querySelector('.nt-message'));
    assert.equal(w.NPCoreTelegramOpenPeer('99'),true);
    for(let i=0;i<8;i++)await tick();
    assert.ok(!calls.some(x=>x.op==='history'&&x.peer==='99'));
    assert.ok(!calls.some(x=>x.op==='read'));
  }finally{dom.window.close();}
});

test('Chats 3: confirmed voice transcription and explicit record draft',async()=>{
  const {dom,w,press,calls}=setup(true,[{id:20,text:'',voice:true,out:false,media:false}],{chats3:true});try{
    const received=[];w.NPCoreNativeQuick={begin:value=>{received.push(value);return true;},finish:()=>true};
    await press('💬 Чаты');await press('Настройки');
    await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat')));
    await press('Назад');await press('Test chat · 1 непрочитанных');
    const nodes=w.document.querySelectorAll('.nt-message');nodes[nodes.length-1].click();await press('Расшифровать голосовое');
    assert.ok(calls.some(x=>x.op==='transcribe'&&x.confirm===true&&x.message_id===20));
    assert.match(w.document.querySelector('.nt-transcript').textContent,/synthetic voice/);
    w.document.querySelector('.nt-message').click();await press('Создать задачу');
    assert.equal(received[0].mode,'todo');assert.match(received[0].text,/<img src=x/);
    assert.equal(w.document.querySelector('dialog').open,false);
    assert.ok(!calls.some(x=>x.op==='read'||x.op==='send'));
  }finally{dom.window.close();}
});


async function openRecordingChat(ctx){
  const {w,press}=ctx;
  await press('💬 Чаты');await press('Настройки');
  await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat')));
  await press('Назад');await press('Test chat · 1 непрочитанных');
}
test('recorded voice and video preview before explicit send',async()=>{
  for(const [label,kind,tag] of [['Записать голосовое','audio','audio'],['Записать видео','video','video']]){
    const recording={stopped:0,constraints:[]};
    const ctx=setup(true,[],{recording});
    const {dom,w,press,calls}=ctx;
    try{
      await openRecordingChat(ctx);await press(label);
      assert.equal(recording.constraints[0].audio,true);
      assert.equal(Boolean(recording.constraints[0].video),kind==='video');
      await press('Остановить запись');
      assert.ok(w.document.querySelector('.nt-file-chip '+tag));
      assert.ok(!calls.some(x=>x.op==='upload'));
      assert.ok(recording.stopped>0);
      await press(kind==='audio'?'Отправить голосовое':'Отправить видеосообщение');
      assert.equal(calls.find(x=>x.op==='upload').capture,kind);
      assert.equal(w.document.querySelector('.nt-file-chip').hidden,true);
    }finally{w.NPCoreTelegramSuspendRecording();dom.window.close();}
  }
});
test('permission preflight and cancellation never open hardware without permission',async()=>{
  const recording={stopped:0,constraints:[]},ctx=setup(true,[],{recording,permission:'permission'});
  const {dom,w,press,calls}=ctx;
  try{
    await openRecordingChat(ctx);await press('Записать видео');
    assert.match(w.document.querySelector('.nt-status').textContent,/Подтверди разрешения/);
    assert.equal(recording.constraints.length,0);
    assert.ok(!calls.some(x=>x.op==='upload'));
  }finally{w.NPCoreTelegramSuspendRecording();dom.window.close();}
});
test('recording permission errors distinguish busy hardware from denied access',async()=>{
  for(const [error,expected] of [['NotReadableError',/занято/],['NotAllowedError',/доступ отклонён/]]){
    const recording={stopped:0,constraints:[],error},ctx=setup(true,[],{recording});
    const {dom,w,press}=ctx;
    try{await openRecordingChat(ctx);await press('Записать голосовое');assert.match(w.document.querySelector('.nt-status').textContent,expected);}
    finally{w.NPCoreTelegramSuspendRecording();dom.window.close();}
  }
});
test('pending microphone request cancelled on leave stops late stream and never sends',async()=>{
  let resolve;const recording={stopped:0,constraints:[],wait:new Promise(r=>resolve=r)},ctx=setup(true,[],{recording});
  const {dom,w,press,calls}=ctx;
  try{
    await openRecordingChat(ctx);await press('Записать голосовое');await press('Отменить запись');
    resolve();for(let i=0;i<5;i++)await tick();
    assert.equal(recording.stopped,1);
    assert.ok(!calls.some(x=>x.op==='upload'));
    assert.equal(w.document.querySelector('.nt-file-chip').hidden,true);
  }finally{w.NPCoreTelegramSuspendRecording();dom.window.close();}
});

test('native recording uses Android bridge without WebView media and requires explicit send',async()=>{
  for(const [label,kind,tag] of [['Записать голосовое','audio','audio'],['Записать видео','video','video']]){
    const ctx=setup(true,[],{nativeRecording:{}});const {dom,w,press,calls,nativePrompts}=ctx;
    try{
      await openRecordingChat(ctx);await press(label);
      assert.ok(nativePrompts.some(x=>x[1]==='begin:'+kind));
      assert.ok(w.document.querySelector('.nt-file-chip '+tag));
      assert.ok(!calls.some(x=>x.op==='upload'));
      assert.ok(nativePrompts.some(x=>x[1].startsWith('cancel:')));
      await press(kind==='audio'?'Отправить голосовое':'Отправить видеосообщение');
      assert.equal(calls.find(x=>x.op==='upload').capture,kind);
    }finally{w.NPCoreTelegramSuspendRecording();dom.window.close();}
  }
});
test('native recording cancellation discards pending capture without upload',async()=>{
  const ctx=setup(true,[],{nativeRecording:{state:'pending'}});const {dom,w,press,calls,nativePrompts}=ctx;
  try{
    await openRecordingChat(ctx);await press('Записать голосовое');await press('Отменить запись');
    assert.ok(nativePrompts.some(x=>x[1].startsWith('cancel:')));
    assert.ok(!calls.some(x=>x.op==='upload'));
    assert.equal(w.document.querySelector('.nt-file-chip').hidden,true);
  }finally{w.NPCoreTelegramSuspendRecording();dom.window.close();}
});

test('native recording permission denial and native errors never upload or fall back to WebView',async()=>{
  for(const [options,message] of [
    [{nativeRecording:{},permission:'permission'},/Подтверди разрешения/],
    [{nativeRecording:{state:'error:prepare'}},/нативный кодек/],
    [{nativeRecording:{state:'ready:8388609'}},/Неверный размер/],
  ]){
    const ctx=setup(true,[],options);const {dom,w,press,calls}=ctx;
    try{
      await openRecordingChat(ctx);await press('Записать голосовое');
      assert.match(w.document.querySelector('.nt-status').textContent,message);
      assert.ok(!calls.some(x=>x.op==='upload'));
      assert.equal(w.document.querySelector('.nt-file-chip').hidden,true);
    }finally{w.NPCoreTelegramSuspendRecording();dom.window.close();}
  }
});

test('user chats first launch requires explicit consent and never calls owner endpoint',async()=>{
  const {dom,w,calls,press,find}=setup(true,[],{userChats:true});
  try{
    await press('💬 Чаты');
    assert.deepEqual(calls.map(x=>x.op),['link_status']);
    assert.ok(find('Подключить Telegram').disabled);
    const consent=w.document.querySelector('dialog input[type=checkbox]');
    consent.click();await press('Подключить Telegram');
    assert.deepEqual(calls.at(-1),{op:'link_begin',confirm:true});
    assert.ok(w.document.querySelector('svg[aria-label="QR-код авторизации Telegram"]'));
    await press('Отменить подключение');
    assert.equal(calls.at(-1).op,'link_cancel');
    assert.ok(find('Подключить Telegram').disabled);
    assert.ok(!calls.some(x=>x.op==='catalog'));
  }finally{dom.window.close();}
});
test('connected user can select own chats, send and disconnect through user gateway',async()=>{
  const {dom,w,calls,press}=setup(true,[],{userChats:true,linkState:'connected',chats3:true});
  try{
    await press('💬 Чаты');assert.equal(calls[0].op,'link_status');
    await press('Настройки');
    const row=[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat'));
    await press('Добавить',row);
    await press('Назад');await press('Test chat · 1 непрочитанных');
    const input=w.document.querySelector('textarea');input.value='own message';input.dispatchEvent(new w.Event('input'));
    await press('Отправить');const sent=calls.find(x=>x.op==='send'&&x.text==='own message');assert.ok(sent);assert.match(sent.request_id,/^[a-f0-9]{32}$/);assert.equal(input.value,'');
    await press('Меню чата');await press('Настройки Telegram');
    await press('Отключить Telegram');
    assert.ok(calls.some(x=>x.op==='link_disconnect'&&x.confirm===true));
    assert.match(w.document.querySelector('dialog').textContent,/Подключить личные чаты/);
  }finally{dom.window.close();}
});

test('user login does not render an expiring or expired QR',async()=>{
  const {dom,w,press,find}=setup(true,[],{userChats:true,qrTTL:1000});
  try{
    await press('💬 Чаты');
    w.document.querySelector('dialog input[type=checkbox]').click();
    await press('Подключить Telegram');
    assert.equal(w.document.querySelector('svg[aria-label="QR-код авторизации Telegram"]'),null);
    assert.match(w.document.querySelector('dialog').textContent,/Обновляем QR-код/);
    await press('Отменить подключение');
    assert.ok(find('Подключить Telegram').disabled);
  }finally{dom.window.close();}
});

test('user outgoing text uses secure request ID without SubtleCrypto and preserves retry ID',async()=>{
  const {dom,w,press,calls}=setup(true,[],{userChats:true,linkState:'connected',chats3:true,failOnce:true});
  try{
    assert.equal(w.crypto.subtle,undefined);
    await press('💬 Чаты');await press('Настройки');
    const row=[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat'));
    await press('Добавить',row);await press('Назад');await press('Test chat · 1 непрочитанных');
    const input=w.document.querySelector('textarea');input.value='retry safely';input.dispatchEvent(new w.Event('input'));
    await press('Отправить');assert.equal(input.value,'retry safely');
    await press('Отправить');const sent=calls.filter(x=>x.op==='send');
    assert.equal(sent.length,2);assert.match(sent[0].request_id,/^[a-f0-9]{32}$/);assert.equal(sent[0].request_id,sent[1].request_id);
    assert.equal(input.value,'');const receipt=w.document.querySelector('.nt-message.out .nt-check');
    assert.equal(receipt.querySelectorAll('svg').length,1);assert.equal(receipt.getAttribute('aria-label'),'Прочитано');
    assert.equal(w.document.querySelectorAll('.nt-message:not(.out) .nt-check').length,0);
  }finally{dom.window.close();}
});

test('confirmed text clears before delayed history and newer drafts survive for both Android variants',async()=>{
  for(const userChats of [false,true]){
    let holdHistory=false,holdSend=false,historyRelease=null,sendRelease=null;
    const options={userChats,linkState:'connected',chats3:true,outgoing:true,sendAck:true,
      beforeHistory:()=>holdHistory?new Promise(r=>{historyRelease=r;}):undefined,
      beforeSendAck:()=>holdSend?new Promise(r=>{sendRelease=r;}):undefined};
    const {dom,w,press,calls}=setup(true,[],options);
    try{
      await press('💬 Чаты');await press('Настройки');
      const row=[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat'));
      await press('Добавить',row);await press('Назад');await press('Test chat · 1 непрочитанных');
      const input=w.document.querySelector('textarea');
      const type=text=>{input.value=text;input.dispatchEvent(new w.Event('input'));};
      type('first confirmed message');holdHistory=true;
      await press('Отправить');
      assert.ok(historyRelease,'history request should still be pending');
      assert.equal(input.value,'','acknowledged message must already be cleared');
      assert.ok(w.document.querySelector('.nt-message.out').textContent.includes('first confirmed message'));
      type('new draft while history loads');
      holdHistory=false;historyRelease();historyRelease=null;
      for(let i=0;i<5;i++)await tick();
      assert.equal(input.value,'new draft while history loads');
      holdSend=true;holdHistory=true;
      await press('Отправить');assert.ok(sendRelease);
      type('new text while send is pending');holdSend=false;sendRelease();sendRelease=null;
      for(let i=0;i<5;i++)await tick();
      assert.ok(historyRelease);
      assert.equal(input.value,'new text while send is pending');
      holdHistory=false;historyRelease();historyRelease=null;
      for(let i=0;i<5;i++)await tick();
      assert.equal(input.value,'new text while send is pending');
      assert.equal(calls.filter(x=>x.op==='send').length,2);
    }finally{holdHistory=false;holdSend=false;historyRelease?.();sendRelease?.();dom.window.close();}
  }
});

test('native recording trim previews and sends only the chosen interval for both accounts',async()=>{
  for(const userChats of [false,true])for(const kind of ['audio','video']){
    const ctx=setup(true,[],{nativeRecording:{},userChats,linkState:'connected',chats3:true,outgoing:true});
    const {dom,w,press,calls}=ctx;
    try{
      await openRecordingChat(ctx);
      await press(kind==='audio'?'Записать голосовое':'Записать видео');
      const media=w.document.querySelector('.nt-file-chip '+kind);
      Object.defineProperty(media,'duration',{value:12});
      let played=0,paused=0;media.play=()=>{played++;return Promise.resolve();};media.pause=()=>{paused++;};
      media.dispatchEvent(new w.Event('loadedmetadata'));
      const editor=w.document.querySelector('.nt-trim-editor');
      assert.equal(editor.hidden,false);
      const start=editor.querySelector('[aria-label="Начало обрезки"]'),end=editor.querySelector('[aria-label="Конец обрезки"]');
      const track=editor.querySelector('.nt-trim-track'),rail=editor.querySelector('.nt-trim-rail');track.getBoundingClientRect=()=>({left:20,width:120});
      const pointer=(target,type,x)=>{const event=new w.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x});Object.defineProperty(event,'pointerId',{value:1});target.dispatchEvent(event);};
      const adjust=(field,value)=>{pointer(field,'pointerdown',20+Number(field.getAttribute('aria-valuenow'))/100);pointer(rail,'pointermove',20+value/100);pointer(rail,'pointerup',20+value/100);};
      adjust(start,2100);adjust(end,8300);
      assert.match(editor.textContent,/0:06\.2/);assert.equal(start.getAttribute('aria-valuenow'),'2100');assert.equal(end.getAttribute('aria-valuenow'),'8300');
      await press(kind==='audio'?'Прослушать фрагмент':'Просмотреть фрагмент');
      assert.equal(media.currentTime,2.1);assert.equal(played,1);
      media.currentTime=8.31;media.dispatchEvent(new w.Event('timeupdate'));
      assert.equal(paused,1);assert.equal(media.currentTime,2.1);
      assert.ok(!calls.some(x=>x.op==='upload'));
      await press('Сбросить обрезку');assert.equal(start.getAttribute('aria-valuenow'),'0');assert.equal(end.getAttribute('aria-valuenow'),'12000');
      adjust(start,2500);adjust(end,7500);
      await press(kind==='audio'?'Отправить голосовое':'Отправить видеосообщение');
      const uploaded=calls.filter(x=>x.op==='upload');assert.equal(uploaded.length,1);
      assert.equal(uploaded[0].capture,kind);assert.deepEqual(uploaded[0].trim,{start_ms:2500,end_ms:7500});
      assert.equal(w.document.querySelector('.nt-trim-editor'),null);
    }finally{w.NPCoreTelegramSuspendRecording();dom.window.close();}
  }
});
test('recording reset, cancellation and account switch do not upload trimmed drafts',async()=>{
  const ctx=setup(true,[],{nativeRecording:{}});const {dom,w,press,calls}=ctx;
  try{
    await openRecordingChat(ctx);await press('Записать голосовое');
    const media=w.document.querySelector('.nt-file-chip audio');Object.defineProperty(media,'duration',{value:8});
    media.dispatchEvent(new w.Event('loadedmetadata'));
    const start=w.document.querySelector('[aria-label="Начало обрезки"]');
    start.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true,bubbles:true}));
    assert.equal(start.getAttribute('aria-valuenow'),'1000');
    await press('Сбросить обрезку');assert.equal(start.getAttribute('aria-valuenow'),'0');
    await press('Записать заново');assert.ok(w.document.querySelector('.nt-file-chip audio'));
    assert.equal(w.document.querySelector('.nt-trim-editor').hidden,true);
    w.NPCoreAndroidUid=99;w.NPCoreTelegramSuspendRecording();
    assert.ok(!calls.some(x=>x.op==='upload'));assert.equal(w.document.querySelector('.nt-trim-editor'),null);
  }finally{dom.window.close();}
});

test('single trim rail has accessible limits and fine adjustment without crossing handles',async()=>{
  const ctx=setup(true,[],{nativeRecording:{}});const {dom,w,press,calls}=ctx;
  try{
    await openRecordingChat(ctx);await press('Записать голосовое');
    const media=w.document.querySelector('.nt-file-chip audio');Object.defineProperty(media,'duration',{value:3});
    media.dispatchEvent(new w.Event('loadedmetadata'));
    const editor=w.document.querySelector('.nt-trim-editor'),start=editor.querySelector('.nt-trim-start'),end=editor.querySelector('.nt-trim-end');
    const get=handle=>Number(handle.getAttribute('aria-valuenow'));
    assert.equal(editor.querySelectorAll('.nt-trim-track').length,1);
    assert.equal(editor.querySelectorAll('[role=slider]').length,2);
    await press('Начало +0,1 с');assert.equal(get(start),100);
    await press('Конец −0,1 с');assert.equal(get(end),2900);
    start.dispatchEvent(new w.KeyboardEvent('keydown',{key:'End',bubbles:true}));assert.equal(get(start),2400);
    await press('Начало +0,1 с');await press('Конец −0,1 с');assert.equal(get(end)-get(start),500);
    assert.equal(start.getAttribute('aria-valuemax'),'2400');assert.equal(end.getAttribute('aria-valuemin'),'2900');
    await press('Сбросить обрезку');assert.equal(get(start),0);assert.equal(get(end),3000);
    assert.ok(!calls.some(x=>x.op==='upload'));
  }finally{w.NPCoreTelegramSuspendRecording();dom.window.close();}
});

test('recorded media uses an isolated vertical draft layout and ordinary attachments restore normal layout',async()=>{
  for(const kind of ['audio','video']){
    const ctx=setup(true,[],{nativeRecording:{}});const {dom,w,press,calls}=ctx;
    try{
      await openRecordingChat(ctx);await press(kind==='audio'?'Записать голосовое':'Записать видео');
      const chip=w.document.querySelector('.nt-file-chip');
      const media=chip.querySelector(kind);Object.defineProperty(media,'duration',{value:12});
      media.dispatchEvent(new w.Event('loadedmetadata'));
      assert.ok(chip.classList.contains('nt-recording-draft'));
      assert.deepEqual([...chip.children].map(node=>node.className),['nt-recording-header','nt-recording-media','nt-trim-editor']);
      assert.equal(media.parentElement.className,'nt-recording-media');
      assert.ok(chip.querySelector('.nt-recording-header button[aria-label="Убрать вложение"]'));
      assert.equal(w.document.querySelector('.nt-down').hidden,true);
      assert.equal(chip.querySelector('.nt-trim-editor').hidden,false);
      await press('Убрать вложение');
      assert.equal(chip.classList.contains('nt-recording-draft'),false);
      assert.equal(chip.hidden,true);
      const file=w.document.querySelector('input[type=file]');
      Object.defineProperty(file,'files',{value:[new w.File(['ordinary'],'ordinary.txt',{type:'text/plain'})],configurable:true});
      file.dispatchEvent(new w.Event('change'));
      assert.equal(chip.classList.contains('nt-recording-draft'),false);
      assert.equal(chip.querySelector('.nt-recording-header'),null);
      assert.ok(chip.textContent.includes('ordinary.txt'));
      assert.ok(!calls.some(x=>x.op==='upload'));
    }finally{w.NPCoreTelegramSuspendRecording();dom.window.close();}
  }
});

test('Chats 4 right swipe replies, vertical and left gestures do not; double tap uses favorite and recent reaction',async()=>{
  for(const userChats of [false,true]){
    const ctx=setup(true,[],{userChats,linkState:'connected',outgoing:true,chats3:true});const {dom,w,press,calls}=ctx;
    try{
      await openRecordingChat(ctx);
      const current=()=>w.document.querySelector('.nt-message[data-message-id="10"]');
      const gesture=(node,type,x,y)=>{const event=new w.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});Object.defineProperty(event,'pointerId',{value:1});Object.defineProperty(event,'pointerType',{value:'touch'});node.dispatchEvent(event);};
      const swipe=(dx,dy)=>{const n=current();gesture(n,'pointerdown',100,100);gesture(n,'pointermove',100+dx,100+dy);gesture(n,'pointerup',100+dx,100+dy);};
      swipe(18,85);assert.equal(w.document.querySelector('.nt-compose-context').hidden,true);
      swipe(-85,0);assert.equal(w.document.querySelector('.nt-compose-context').hidden,true);
      const n=current();gesture(n,'pointerdown',100,100);gesture(n,'pointermove',180,102);
      assert.ok(n.classList.contains('nt-swiping'));assert.ok(n.querySelector('.nt-swipe-hint'));
      gesture(n,'pointerup',180,102);assert.equal(w.document.querySelector('.nt-compose-context').hidden,false);assert.equal(n.style.transform,'');
      await press('Отменить ответ или правку');
      await press('Меню чата');await press('Любимая реакция: 👍');await press('🔥');
      const tap=()=>{const n=current();gesture(n,'pointerdown',110,110);gesture(n,'pointerup',110,110);};
      tap();tap();for(let i=0;i<15;i++)await tick();
      assert.equal(calls.filter(x=>x.op==='react'&&x.emoji==='🔥').length,1);
      const key='personal_v2:42:android-chat-comfort-v1:'+(userChats?'user':'owner');
      let saved=JSON.parse(w.localStorage.getItem(key));assert.equal(saved.favorite,'🔥');assert.deepEqual(saved.recent,['🔥']);
      current().click();await press('Реакция');assert.equal(w.document.querySelectorAll('.nt-reaction-grid button').length,24);
      await press('🤝');saved=JSON.parse(w.localStorage.getItem(key));assert.deepEqual(saved.recent.slice(0,2),['🤝','🔥']);
      assert.ok(calls.some(x=>x.op==='react'&&x.emoji==='🤝'));
      assert.ok(!calls.some(x=>x.op==='read'));
    }finally{dom.window.close();}
  }
});
test('Chats 4 position is saved as an account scoped anchor and older history is restored without marking read',async()=>{
  const attachments=Array.from({length:40},(_,i)=>({id:i+11,text:'history '+(i+11),out:false,date:'2026-12-11T12:00:00Z',media:false}));
  const ctx=setup(true,attachments,{historyWindows:true});const {dom,w,press,calls}=ctx;
  try{
    await openRecordingChat(ctx);await press('Загрузить предыдущие');
    const body=w.document.querySelector('.nt-list'),key='personal_v2:42:android-chat-comfort-v1:owner';
    Object.defineProperties(body,{clientHeight:{value:300,configurable:true},scrollHeight:{value:2000,configurable:true}});
    body.getBoundingClientRect=()=>({top:100,bottom:400,height:300});
    for(const n of body.querySelectorAll('[data-message-id]')){
      const id=Number(n.dataset.messageId),top=id===10?85:id===11?230:800+id*20;
      n.getBoundingClientRect=()=>({top,bottom:top+120,height:120});
    }
    body.scrollTop=500;
    await press('Назад');
    const saved=JSON.parse(w.localStorage.getItem(key));
    assert.deepEqual({id:saved.positions['11'].id,last:saved.positions['11'].last,offset:saved.positions['11'].offset},{id:10,last:11,offset:-15});
    assert.ok(!JSON.stringify(saved).includes('history '));
    await press('Test chat · 1 непрочитанных');
    assert.ok(calls.some(x=>x.op==='history'&&x.peer==='11'&&x.offset===12));
    assert.ok(w.document.querySelector('[data-message-id="10"]'));
    assert.ok(!calls.some(x=>x.op==='read'));
    w.NPCoreAndroidUid=99;body.dispatchEvent(new w.Event('scroll'));await new Promise(r=>setTimeout(r,300));
    assert.equal(w.localStorage.getItem('personal_v2:99:android-chat-comfort-v1:owner'),null);
  }finally{dom.window.close();}
});
test('Chats 4 retry card uses the same ID and never clears newer input, for both variants',async()=>{
  for(const userChats of [false,true]){
    const ctx=setup(true,[],{userChats,linkState:'connected',outgoing:true,failOnce:true});const {dom,w,press,calls}=ctx;
    try{
      await openRecordingChat(ctx);
      const input=w.document.querySelector('textarea');input.value='original failed message';input.dispatchEvent(new w.Event('input'));
      await press('Отправить');
      const card=w.document.querySelector('.nt-delivery-card[data-delivery="uncertain"]');assert.ok(card);
      assert.ok(card.textContent.includes('original failed message'));assert.equal(input.value,'original failed message');
      input.value='new draft';input.dispatchEvent(new w.Event('input'));
      await press('Повторить безопасно',card);
      const sends=calls.filter(x=>x.op==='send');assert.equal(sends.length,2);assert.equal(sends[0].request_id,sends[1].request_id);
      assert.equal(sends[1].text,'original failed message');assert.equal(input.value,'new draft');
      assert.equal(w.document.querySelector('.nt-delivery-card'),null);
      assert.equal([...w.document.querySelectorAll('.nt-message[data-message-id]')].filter(n=>n.textContent.includes('original failed message')).length,1);
    }finally{dom.window.close();}
  }
});
test('Chats 4 pending state is visible until acknowledgment and stale account cannot retry',async()=>{
  let release;const ctx=setup(true,[],{outgoing:true,beforeSendAck:()=>new Promise(r=>{release=r;}),sendAck:true});
  const {dom,w,press,calls}=ctx;
  try{
    await openRecordingChat(ctx);
    const input=w.document.querySelector('textarea');input.value='pending text';input.dispatchEvent(new w.Event('input'));
    await press('Отправить');
    assert.ok(w.document.querySelector('.nt-delivery-card[data-delivery="sending"]'));
    assert.equal(input.value,'pending text');release();for(let i=0;i<15;i++)await tick();
    assert.equal(w.document.querySelector('.nt-delivery-card'),null);
    assert.ok(w.document.querySelector('.nt-message.out .nt-check'));assert.equal(input.value,'');
  }finally{dom.window.close();}
  const other=setup(true,[],{outgoing:true,failOnce:true});
  try{
    await openRecordingChat(other);
    const input=other.w.document.querySelector('textarea');input.value='private';input.dispatchEvent(new other.w.Event('input'));
    await other.press('Отправить');const card=other.w.document.querySelector('.nt-delivery-card');
    other.w.NPCoreAndroidUid=99;await other.press('Повторить безопасно',card);
    assert.equal(other.calls.filter(x=>x.op==='send').length,1);
  }finally{other.dom.window.close();}
});

test('Chats 4 attachment retry retains exact bytes, identity and caption until confirmation',async()=>{
  for(const userChats of [false,true]){
    const ctx=setup(true,[],{outgoing:true,userChats,linkState:'connected',failUploadOnce:true});const {dom,w,press,calls}=ctx;
    try{
      await openRecordingChat(ctx);
      const file=w.document.querySelector('input[type=file]');
      Object.defineProperty(file,'files',{value:[new w.File(['abc'],'retry.txt',{type:'text/plain'})],configurable:true});
      file.dispatchEvent(new w.Event('change'));
      const input=w.document.querySelector('textarea');input.value='caption';input.dispatchEvent(new w.Event('input'));
      await press('Отправить файл');
      for(let i=0;i<30&&!w.document.querySelector('.nt-delivery-card[data-delivery="uncertain"]');i++)await new Promise(r=>setTimeout(r,5));
      const card=w.document.querySelector('.nt-delivery-card[data-delivery="uncertain"]');assert.ok(card);
      assert.ok(card.textContent.includes('retry.txt'));assert.equal(input.value,'caption');
      await press('Повторить безопасно',card);
      for(let i=0;i<30&&w.document.querySelector('.nt-delivery-card');i++)await new Promise(r=>setTimeout(r,5));
      const uploads=calls.filter(x=>x.op==='upload');assert.equal(uploads.length,2);
      assert.deepEqual(uploads[0],uploads[1]);assert.equal(uploads[0].base64,'YWJj');
      assert.equal(input.value,'');assert.equal(w.document.querySelector('.nt-file-chip').hidden,true);
      assert.equal(w.document.querySelector('.nt-delivery-card'),null);
    }finally{dom.window.close();}
  }
});
test('Chats 4 does not restore another account or variant history position',async()=>{
  const pos={favorite:'🔥',recent:['🔥'],positions:{'11':{id:10,last:10,offset:0,at:Date.now()}}};
  const ctx=setup(true,[],{seedStorage:{'personal_v2:99:android-chat-comfort-v1:owner':pos,'personal_v2:42:android-chat-comfort-v1:user':pos}});const {dom,w,press,calls}=ctx;
  try{
    await openRecordingChat(ctx);await press('Меню чата');
    assert.ok([...w.document.querySelectorAll('button')].some(b=>b.textContent==='Любимая реакция: 👍'));
    assert.ok(!calls.some(x=>x.op==='history'&&x.offset>0));
  }finally{dom.window.close();}
});

test('Chats 5 gallery categories, explicit scoped fetch and pagination do not mark read',async()=>{
  for(const userChats of [false,true]){
    const items=[
      {id:11,text:'',media:true,attachment:{name:'pic.jpg',mime:'image/jpeg',size:4},base64:'/9j/2Q=='},
      {id:12,text:'',media:true,attachment:{name:'movie.mp4',mime:'video/mp4',size:8},base64:'AAAACGZ0eXA='},
      {id:13,text:'',media:true,voice:true,attachment:{name:'voice.ogg',mime:'audio/ogg',size:4},base64:'T2dnUw=='},
      {id:14,text:'',media:true,attachment:{name:'manual.pdf',mime:'application/pdf',size:3},base64:'YWJj'},
      {id:15,text:'example https://example.org/a',media:false},
      ...Array.from({length:35},(_,i)=>({id:16+i,text:'ordinary '+i,media:false}))
    ];
    const ctx=setup(true,items,{userChats,linkState:'connected',historyWindows:true});const {dom,w,press,calls,clipboard,revoked}=ctx;
    try{
      await openRecordingChat(ctx);await press('Меню чата');await press('Медиа, файлы и ссылки');
      const gallery=w.document.querySelector('.nt-media-library');assert.ok(gallery);
      await press('Загрузить ещё сообщения',gallery);
      assert.ok(gallery.textContent.includes('pic.jpg'));assert.ok(!gallery.textContent.includes('movie.mp4'));
      await press('Открыть',gallery);assert.ok(gallery.querySelector('.nt-library-item img'));
      await press('Видео',gallery);assert.ok(gallery.textContent.includes('movie.mp4'));assert.ok(revoked.length>=1);
      await press('Файлы',gallery);assert.ok(gallery.textContent.includes('manual.pdf'));
      await press('Голосовые и аудио',gallery);assert.ok(gallery.textContent.includes('voice.ogg'));
      await press('Ссылки',gallery);assert.ok(gallery.textContent.includes('https://example.org/a'));
      await press('Копировать ссылку',gallery);assert.deepEqual(clipboard,['https://example.org/a']);
      assert.ok(calls.filter(x=>['history','download'].includes(x.op)).every(x=>x.peer==='11'));
      assert.ok(!calls.some(x=>x.op==='read'));
      await press('К сообщению',gallery);assert.equal(w.document.querySelector('.nt-media-library'),null);
    }finally{dom.window.close();}
  }
});
test('Chats 5 waveform reads decoded samples rather than fabricated bars; seeking and speed work',async()=>{
  let closed=0,decoded=0;
  const ctx=setup(true,[{id:11,text:'',media:true,voice:true,attachment:{name:'voice.ogg',mime:'audio/ogg',size:4},base64:'T2dnUw=='}],{
    configureWindow(w){
      w.AudioContext=class{
        async decodeAudioData(buffer){assert.equal(buffer.byteLength,4);decoded++;return {length:640,duration:12,numberOfChannels:1,getChannelData:()=>Float32Array.from({length:640},(_,i)=>i<320?.1:.8)};}
        async close(){closed++;}
      };
    }
  });const {dom,w,press}=ctx;
  try{
    await openRecordingChat(ctx);
    const card=w.document.querySelector('[data-message-id="11"]');await press('Воспроизвести',card);
    const bars=card.querySelector('.nt-wave-bars'),audio=card.querySelector('audio');assert.ok(bars);assert.equal(bars.children.length,64);
    assert.ok(parseFloat(bars.children[0].style.height)<parseFloat(bars.children[63].style.height));
    assert.equal(decoded,1);assert.equal(closed,1);
    Object.defineProperty(audio,'duration',{value:12});audio.dispatchEvent(new w.Event('loadedmetadata'));
    const seek=card.querySelector('[aria-label="Перемотка голосового"]');seek.value='500';seek.dispatchEvent(new w.Event('input'));
    assert.equal(audio.currentTime,6);assert.ok(card.querySelector('.nt-wave-time').textContent.includes('0:06'));
    await press('1×',card);assert.equal(audio.playbackRate,1.5);
  }finally{dom.window.close();}
});
test('Chats 5 audio trim visual is computed from recording without uploading it',async()=>{
  const ctx=setup(true,[],{nativeRecording:{},configureWindow(w){
    w.AudioContext=class{async decodeAudioData(){return {length:64,duration:8,numberOfChannels:1,getChannelData:()=>Float32Array.from({length:64},(_,i)=>i/64)};}async close(){}};
  }});const {dom,w,press,calls}=ctx;
  try{
    await openRecordingChat(ctx);await press('Записать голосовое');const audio=w.document.querySelector('.nt-file-chip audio');
    Object.defineProperty(audio,'duration',{value:8});audio.dispatchEvent(new w.Event('loadedmetadata'));
    for(let i=0;i<15&&!w.document.querySelector('.nt-trim-visual i');i++)await tick();
    const bars=w.document.querySelectorAll('.nt-trim-visual i');assert.equal(bars.length,64);assert.ok(parseFloat(bars[0].style.height)<parseFloat(bars[63].style.height));
    assert.ok(!calls.some(x=>x.op==='upload'));
  }finally{dom.window.close();}
});
test('Chats 5 upload shows byte progress and processing; local preparation can be cancelled',async()=>{
  let release;
  const ctx=setup(true,[],{outgoing:true,beforeUpload:()=>new Promise(r=>{release=r;})});const {dom,w,press,calls}=ctx;
  try{
    await openRecordingChat(ctx);
    const file=w.document.querySelector('input[type=file]');Object.defineProperty(file,'files',{value:[new w.File(['abc'],'file.txt',{type:'text/plain'})],configurable:true});file.dispatchEvent(new w.Event('change'));
    await press('Отправить файл');
    for(let i=0;i<20&&!release;i++)await tick();
    const card=w.document.querySelector('.nt-delivery-card');assert.ok(card);assert.equal(card.querySelector('progress').value,50);assert.match(card.textContent,/50%/);
    release();for(let i=0;i<15;i++)await tick();
    assert.equal(calls.filter(x=>x.op==='upload').length,1);assert.equal(w.document.querySelector('.nt-delivery-card'),null);
    let resolveRead;const mock={name:'slow.txt',size:3,type:'text/plain',arrayBuffer:()=>new Promise(r=>{resolveRead=r;})};
    Object.defineProperty(file,'files',{value:[mock],configurable:true});file.dispatchEvent(new w.Event('change'));
    await press('Отправить файл');await press('Отменить подготовку');resolveRead(new Uint8Array([97,98,99]).buffer);
    for(let i=0;i<10;i++)await tick();
    assert.equal(calls.filter(x=>x.op==='upload').length,1);assert.equal(w.document.querySelector('.nt-file-chip').hidden,false);
  }finally{dom.window.close();}
});
test('Chats 5 photo editor applies a flattened derivative only after confirmation and preserves caption',async()=>{
  const operations=[];const ctx=setup(true,[],{outgoing:true,configureWindow(w){
    w.Image=class{constructor(){this.naturalWidth=400;this.naturalHeight=300;}set src(v){Promise.resolve().then(()=>this.onload?.());}};
    w.HTMLCanvasElement.prototype.getContext=function(){return {
      fillStyle:'',strokeStyle:'',fillRect:(...args)=>operations.push(['fill',...args]),strokeRect(){},drawImage(){},translate(){},rotate(){operations.push(['rotate']);},setTransform(){},
      getImageData:(x,y,width,height)=>({data:new Uint8ClampedArray(width*height*4)}),putImageData(){},
      beginPath(){},moveTo(){},lineTo(){},stroke(){operations.push(['stroke']);},fillText(){operations.push(['text']);}
    };};
    w.HTMLCanvasElement.prototype.toBlob=function(cb,type){operations.push(['export',this.width,this.height,type]);cb(new w.Blob(['edited'],{type}));};
  }});const {dom,w,press,calls}=ctx;
  try{
    await openRecordingChat(ctx);
    const file=w.document.querySelector('input[type=file]');Object.defineProperty(file,'files',{value:[new w.File(['original'],'original.jpg',{type:'image/jpeg'})],configurable:true});file.dispatchEvent(new w.Event('change'));
    const input=w.document.querySelector('textarea');input.value='my caption';input.dispatchEvent(new w.Event('input'));
    await press('Редактировать фото');let editor=w.document.querySelector('.nt-photo-editor');assert.ok(editor);
    const canvas=editor.querySelector('canvas');canvas.getBoundingClientRect=()=>({left:0,top:0,width:400,height:300});
    const gesture=(type,x,y)=>{const e=new w.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});Object.defineProperty(e,'pointerId',{value:1});canvas.dispatchEvent(e);};
    await press('Скрыть область',editor);gesture('pointerdown',10,10);gesture('pointermove',100,80);gesture('pointerup',100,80);
    assert.ok(operations.some(x=>x[0]==='fill'&&x[1]===10&&x[2]===10));
    await press('Повернуть 90°',editor);assert.equal(canvas.width,300);assert.equal(canvas.height,400);
    await press('Обрезать',editor);gesture('pointerdown',0,0);gesture('pointerup',200,150);
    assert.equal(canvas.width,150);assert.equal(canvas.height,200);
    await press('Рисовать',editor);gesture('pointerdown',20,20);gesture('pointerup',50,50);
    await press('Текст',editor);editor.querySelector('input[type=text]').value='note';gesture('pointerdown',20,20);
    assert.ok(operations.some(x=>x[0]==='stroke'));assert.ok(operations.some(x=>x[0]==='text'));
    assert.ok(!calls.some(x=>x.op==='upload'));await press('Применить фото',editor);
    assert.equal(w.document.querySelector('.nt-photo-editor'),null);assert.ok(w.document.querySelector('.nt-file-chip').textContent.includes('original-edited.jpg'));
    assert.equal(input.value,'my caption');assert.ok(!calls.some(x=>x.op==='upload'));
    await press('Отправить файл');for(let i=0;i<15&&!calls.some(x=>x.op==='upload');i++)await tick();
    const sent=calls.find(x=>x.op==='upload');assert.equal(sent.name,'original-edited.jpg');assert.equal(sent.base64,w.btoa('edited'));assert.equal(sent.text,'my caption');
  }finally{dom.window.close();}
});

test('Chats 5 video trim uses six source frames and releases its separate preview URL',async()=>{
  const frames=[];
  const ctx=setup(true,[],{nativeRecording:{},configureWindow(w){
    const original=w.document.createElement.bind(w.document);
    w.document.createElement=function(tag,...args){
      const node=original(tag,...args);
      if(tag==='video'){
        Object.defineProperties(node,{videoWidth:{value:640},videoHeight:{value:480},duration:{value:12,configurable:true}});
        let time=0,src='';
        Object.defineProperty(node,'src',{get:()=>src,set:v=>{src=v;Promise.resolve().then(()=>node.dispatchEvent(new w.Event('loadeddata')));}});
        Object.defineProperty(node,'currentTime',{get:()=>time,set:v=>{time=v;Promise.resolve().then(()=>node.dispatchEvent(new w.Event('seeked')));}});
        node.pause=()=>{};node.load=()=>{};
      }
      return node;
    };
    w.HTMLCanvasElement.prototype.getContext=function(){return {drawImage(video){frames.push(video.currentTime);}};};
  }});const {dom,w,press,calls,revoked}=ctx;
  try{
    await openRecordingChat(ctx);await press('Записать видео');
    const video=w.document.querySelector('.nt-file-chip video');video.dispatchEvent(new w.Event('loadedmetadata'));
    for(let i=0;i<20&&frames.length<6;i++)await tick();
    assert.deepEqual(frames,[1,3,5,7,9,11]);assert.equal(w.document.querySelectorAll('.nt-trim-visual canvas').length,6);
    assert.ok(revoked.includes('blob:https://test.invalid/2'));assert.ok(!calls.some(x=>x.op==='upload'));
    await press('Убрать вложение');assert.equal(w.document.querySelector('.nt-trim-visual'),null);
  }finally{dom.window.close();}
});

async function chats6List(ctx,both=true){
  const {w,press}=ctx;await press('💬 Чаты');await press('Настройки');
  for(const name of both?['Test chat','Other chat']:['Test chat']){
    await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes(name)));
  }
  await press('Назад');
}
test('Chats 6 folders create rename membership switch archive and delete without touching Telegram',async()=>{
  for(const userChats of [false,true]){
    const ctx=setup(true,[],{userChats,linkState:'connected',chats3:true});const {dom,w,press,calls}=ctx;
    const key='personal_v2:42:android-chat-folders-v1:'+(userChats?'user':'owner');
    try{
      await chats6List(ctx);const before=calls.length;
      await press('Папки чатов');await press('Создать папку');
      let manager=w.document.querySelector('.nt-folder-manager');
      manager.querySelector('[aria-label="Название папки"]').value='Работа';
      const pick=name=>[...manager.querySelectorAll('.nt-folder-member')].find(n=>n.textContent===name).querySelector('input');
      pick('Test chat').click();await press('Сохранить папку');await press('Закрыть папки');
      await press('Работа · 1');
      const row=name=>[...w.document.querySelectorAll('.nt-chat-row')].find(n=>n.getAttribute('aria-label').startsWith(name));
      assert.equal(row('Test chat').hidden,false);assert.equal(row('Other chat').hidden,true);
      assert.equal(w.document.querySelector('.nt-folder-filters [aria-pressed=true]').textContent,'Работа · 1');
      await press('Папки чатов');await press('Изменить папку Работа');manager=w.document.querySelector('.nt-folder-manager');
      manager.querySelector('[aria-label="Название папки"]').value='Проекты';
      pick('Other chat').click();await press('Сохранить папку');await press('Закрыть папки');
      assert.equal(row('Other chat').hidden,false);
      await press('Папки чатов');await press('Создать папку');manager=w.document.querySelector('.nt-folder-manager');
      manager.querySelector('[aria-label="Название папки"]').value='проекты';await press('Сохранить папку');
      assert.match(manager.textContent,/уже существует/);await press('Отмена изменений');await press('Создать папку');
      manager.querySelector('[aria-label="Название папки"]').value='Личное';pick('Test chat').click();await press('Сохранить папку');await press('Закрыть папки');
      const stored=JSON.parse(w.localStorage.getItem(key));assert.equal(stored.items.length,2);
      assert.deepEqual(stored.items.map(f=>f.peers),[['11','12'],['11']]);
      assert.ok(!JSON.stringify(stored).includes('Test chat'));
      assert.ok(!calls.slice(before).some(x=>['add','remove','archive','delete','read'].includes(x.op)));
      row('Test chat').dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await press('В архив NPCore');
      assert.equal(row('Test chat').hidden,true);await press('Архив');assert.equal(row('Test chat').hidden,false);
      await press('Папки чатов');await press('Удалить папку Проекты');await press('Закрыть папки');
      assert.equal(JSON.parse(w.localStorage.getItem(key)).items.length,1);
      assert.ok(!calls.some(x=>x.op==='delete'||x.op==='remove'));
      assert.ok(w.document.querySelector('.nt-chat-row'));
    }finally{dom.window.close();}
  }
});
test('Chats 6 folder restore is scoped by owner and edition; unselected chats cannot be added',async()=>{
  const item={id:'f'+'a'.repeat(24),name:'Чужая папка',peers:['11','12','999']};
  const key='personal_v2:42:android-chat-folders-v1:owner';
  const ctx=setup(true,[],{seedStorage:{'personal_v2:99:android-chat-folders-v1:owner':{items:[item],active:item.id},'personal_v2:42:android-chat-folders-v1:user':{items:[item],active:item.id}}});
  const {dom,w,press}=ctx;
  try{
    await chats6List(ctx,false);
    assert.ok(!w.document.querySelector('.nt-folder-filters').textContent.includes('Чужая папка'));
    await press('Папки чатов');await press('Создать папку');
    const manager=w.document.querySelector('.nt-folder-manager');
    assert.equal(manager.querySelectorAll('.nt-folder-member').length,1);
    manager.querySelector('[aria-label="Название папки"]').value='Локальная';
    manager.querySelector('.nt-folder-member input').click();
    w.NPCoreAndroidUid=99;await press('Сохранить папку');
    assert.equal(w.localStorage.getItem(key),null);
    assert.equal(JSON.parse(w.localStorage.getItem('personal_v2:99:android-chat-folders-v1:owner')).items[0].name,'Чужая папка');
  }finally{dom.window.close();}
});
test('Chats 6 per-chat notifications persist via account endpoint and failure restores control',async()=>{
  for(const userChats of [false,true])for(const failNotification of [false,true]){
    const ctx=setup(true,[],{userChats,linkState:'connected',failNotification,privacy:{notifications:'none'}});const {dom,w,press,calls}=ctx;
    try{
      await openRecordingChat(ctx);await press('Меню чата');await press('Уведомления чата');
      const panel=w.document.querySelector('.nt-chat-notifications'),cb=panel.querySelector('input[type=checkbox]');
      assert.equal(cb.checked,true);assert.match(panel.textContent,/Общие уведомления NPCore отключены/);
      cb.click();for(let i=0;i<8;i++)await tick();
      assert.equal(cb.checked,failNotification);
      const writes=calls.filter(x=>x.op==='notifications');assert.equal(writes.length,1);assert.deepEqual(writes[0],{op:'notifications',peer:'11',enabled:false});
      assert.ok(!calls.some(x=>x.op==='set_privacy'||x.op==='read'));
      await press('Закрыть уведомления');await press('Назад');
      const row=w.document.querySelector('.nt-chat-row');assert.equal(row.textContent.includes('🔕'),!failNotification);
    }finally{dom.window.close();}
  }
});
test('Chats 6 advanced date type search paginates only selected chats and uses Moscow day boundary',async()=>{
  const photo=(id,date)=>({id,date,text:'photo '+id,media:true,attachment:{name:'pic'+id+'.jpg',mime:'image/jpeg',size:4},base64:'/9j/2Q=='});
  const entries=[photo(11,'2026-12-10T20:59:59Z'),photo(12,'2026-12-10T21:00:00Z'),photo(13,'2026-12-11T20:59:59Z'),photo(14,'2026-12-11T21:00:00Z'),{id:15,date:'2026-12-11T15:00:00Z',text:'voice',media:true,voice:true,attachment:{name:'voice.ogg',mime:'audio/ogg',size:3}},...Array.from({length:155},(_,i)=>({id:16+i,text:'ordinary '+i,date:'2026-12-12T12:00:00Z',media:false}))];
  const ctx=setup(true,entries,{historyWindows:true,userChats:true,linkState:'connected'});const {dom,w,press,calls}=ctx;
  try{
    await chats6List(ctx,false);await press('Расширенный поиск');
    const panel=w.document.querySelector('.nt-advanced-search');
    panel.querySelector('[aria-label="Тип сообщения"]').value='photo';
    panel.querySelector('[aria-label="Дата с"]').value='2026-12-11';panel.querySelector('[aria-label="Дата по"]').value='2026-12-11';
    await press('Найти сообщения',panel);for(let i=0;i<20;i++)await tick();
    assert.match(panel.textContent,/поиск не завершён/);
    await press('Продолжить поиск',panel);for(let i=0;i<20;i++)await tick();
    const results=[...panel.querySelectorAll('.nt-advanced-result')].map(n=>n.textContent);
    assert.equal(results.length,2);assert.ok(results.some(t=>t.includes('photo 12')));assert.ok(results.some(t=>t.includes('photo 13')));
    assert.ok(!results.some(t=>t.includes('photo 11')||t.includes('photo 14')));
    assert.ok(calls.filter(x=>x.op==='history').every(x=>x.peer==='11'));
    assert.ok(!calls.some(x=>x.op==='read'||x.op==='download'));
    panel.querySelector('.nt-advanced-result').click();for(let i=0;i<20;i++)await tick();
    assert.equal(w.document.querySelector('.nt-advanced-search'),null);assert.ok(w.document.querySelector('[data-message-id="13"]'));
  }finally{dom.window.close();}
});
test('Chats 6 advanced search validates dates, restricts folder scope and ignores stale account',async()=>{
  const folder={id:'f'+'b'.repeat(24),name:'Проекты',peers:['11','999']};
  const ctx=setup(true,[],{historyWindows:true,seedStorage:{'personal_v2:42:android-chat-folders-v1:owner':{items:[folder],active:folder.id}}});const {dom,w,press,calls}=ctx;
  try{
    await chats6List(ctx,true);await press('Расширенный поиск');const panel=w.document.querySelector('.nt-advanced-search');
    assert.equal(panel.querySelector('[aria-label="Область поиска"]').value,folder.id);
    const from=panel.querySelector('[aria-label="Дата с"]'),to=panel.querySelector('[aria-label="Дата по"]');
    from.value='2026-12-12';to.value='2026-12-11';
    const before=calls.length;await press('Найти сообщения',panel);assert.match(panel.textContent,/Дата начала позже/);assert.equal(calls.length,before);
    from.value='';to.value='';panel.querySelector('[aria-label="Тип сообщения"]').value='text';
    await press('Найти сообщения',panel);
    assert.ok(calls.filter(x=>x.op==='history').every(x=>x.peer==='11'));
    w.NPCoreAndroidUid=99;await press('Найти сообщения',panel);
    assert.equal(calls.filter(x=>x.op==='history').length,1);
    assert.ok(!calls.some(x=>x.op==='read'));
  }finally{dom.window.close();}
});

test('Chats 6 advanced text search pauses and resumes the same page in the current chat',async()=>{
  let hold=false,release;
  const ctx=setup(true,[],{historyWindows:true,beforeHistory:()=>hold?new Promise(r=>{release=r;}):undefined});
  const {dom,w,press,calls}=ctx;
  try{
    await openRecordingChat(ctx);await press('Меню чата');await press('Расширенный поиск');
    const panel=w.document.querySelector('.nt-advanced-search');
    assert.equal(panel.querySelector('[aria-label="Область поиска"]').value,'current');
    panel.querySelector('[aria-label="Текст расширенного поиска"]').value='img';
    hold=true;await press('Найти сообщения',panel);
    assert.ok(release);await press('Остановить поиск',panel);
    hold=false;release();for(let i=0;i<10;i++)await tick();
    assert.equal(panel.querySelectorAll('.nt-advanced-result').length,0);
    await press('Продолжить поиск',panel);
    const requests=calls.filter(x=>x.op==='search');
    assert.equal(requests.length,2);assert.deepEqual(requests[0],requests[1]);
    assert.deepEqual(requests[0],{op:'search',peer:'11',limit:30,offset:0,query:'img'});
    assert.equal(panel.querySelectorAll('.nt-advanced-result').length,1);
    assert.ok(!calls.some(x=>x.op==='read'));
    await press('Закрыть расширенный поиск');assert.equal(w.document.querySelector('.nt-advanced-search'),null);
  }finally{dom.window.close();}
});

test('Chats 7 offline draft stays editable, no send is replayed, and reconnect synchronizes it',async()=>{
  for(const userChats of [false,true]){
    const ctx=setup(true,[],{userChats,linkState:'connected',outgoing:true});const {dom,w,press,calls,savedDrafts}=ctx;
    try{
      await openRecordingChat(ctx);
      w.dispatchEvent(new w.Event('offline'));
      const input=w.document.querySelector('textarea');input.value='offline draft';input.dispatchEvent(new w.Event('input'));
      const banner=w.document.querySelector('.nt-connection');
      assert.equal(banner.hidden,false);assert.match(banner.textContent,/Нет соединения/);
      assert.equal(input.readOnly,false);
      await press('Отправить');assert.ok(!calls.some(x=>x.op==='send'));
      assert.equal(input.value,'offline draft');
      w.dispatchEvent(new w.Event('online'));for(let i=0;i<20;i++)await tick();
      assert.equal(banner.hidden,true);assert.equal(savedDrafts['11'],'offline draft');
      assert.ok(!calls.some(x=>x.op==='send'));
      assert.equal(input.value,'offline draft');await press('Отправить');
      assert.equal(calls.filter(x=>x.op==='send').length,1);assert.equal(input.value,'');
    }finally{dom.window.close();}
  }
});
test('Chats 7 timed-out history recovers without discarding composer or duplicating mutations',async()=>{
  let hold=false,release,shortTimeout=false;
  const ctx=setup(true,[],{outgoing:true,beforeHistory:()=>hold?new Promise(r=>{release=r;}):undefined,configureWindow(w){
    const original=w.setTimeout.bind(w);w.setTimeout=(fn,ms,...args)=>original(fn,shortTimeout&&ms===35000?20:ms,...args);
  }});const {dom,w,press,calls}=ctx;
  try{
    await chats6List(ctx,false);hold=true;shortTimeout=true;
    await press('Test chat · 1 непрочитанных');
    const input=w.document.querySelector('textarea');input.value='retained';input.dispatchEvent(new w.Event('input'));
    await new Promise(r=>setTimeout(r,45));
    assert.equal(w.document.querySelector('.nt-connection').hidden,false);
    assert.ok(release);hold=false;shortTimeout=false;
    await press('Повторить подключение');for(let i=0;i<15;i++)await tick();
    assert.equal(w.document.querySelector('.nt-connection').hidden,true);
    assert.ok(w.document.querySelector('[data-message-id="10"]'));assert.equal(input.value,'retained');
    release();for(let i=0;i<5;i++)await tick();
    assert.equal(input.value,'retained');assert.ok(!calls.some(x=>x.op==='send'||x.op==='read'));
  }finally{release?.();dom.window.close();}
});
test('Chats 7 switching chats cancels stale history even if old transport responds late',async()=>{
  let hold=true,release;
  const ctx=setup(true,[],{beforeHistory:req=>hold&&req.peer==='11'?new Promise(r=>{release=r;}):undefined});
  const {dom,w,press,calls}=ctx;
  try{
    await chats6List(ctx,true);await press('Test chat · 1 непрочитанных');assert.ok(release);
    await press('Назад');await press('Other chat · 0 непрочитанных');
    for(let i=0;i<10;i++)await tick();
    assert.ok(calls.some(x=>x.op==='history'&&x.peer==='12'));
    const current=w.document.querySelector('textarea');current.value='second chat';current.dispatchEvent(new w.Event('input'));
    const row=w.document.querySelector('[data-message-id="10"]');assert.ok(row);
    hold=false;release();for(let i=0;i<10;i++)await tick();
    assert.equal(w.document.querySelector('[data-message-id="10"]'),row);
    assert.equal(current.value,'second chat');assert.equal(w.document.querySelector('.nt-connection').hidden,true);
  }finally{release?.();dom.window.close();}
});
test('Chats 7 history merge retains untouched rows and day separators through send acknowledgment',async()=>{
  const ctx=setup(true,[{id:11,text:'same day',date:'2026-12-11T13:00:00Z',out:false,media:false}],{outgoing:true,sendAck:true});
  const {dom,w,press}=ctx;
  try{
    await openRecordingChat(ctx);const row=w.document.querySelector('[data-message-id="10"]'),label=w.document.querySelector('.nt-date');
    assert.ok(row&&label);const input=w.document.querySelector('textarea');input.value='new message';input.dispatchEvent(new w.Event('input'));
    await press('Отправить');
    assert.equal(w.document.querySelector('[data-message-id="10"]'),row);
    assert.equal(w.document.querySelector('.nt-date'),label);
    assert.deepEqual([...w.document.querySelectorAll('.nt-message[data-message-id]')].map(n=>Number(n.dataset.messageId)),[10,11,12]);
  }finally{dom.window.close();}
});
test('Chats 7 media pressure evicts an offscreen inactive preview but not a visible one',async()=>{
  const photos=[20,21,22].map(id=>({id,text:'',media:true,attachment:{name:id+'.jpg',mime:'image/jpeg',size:4},base64:'/9j/2Q=='}));
  const ctx=setup(true,photos,{testMediaBudget:8});const {dom,w,press,revoked,calls}=ctx;
  try{
    await openRecordingChat(ctx);
    const body=w.document.querySelector('.nt-list');body.getBoundingClientRect=()=>({top:100,bottom:400,height:300});
    const row=id=>w.document.querySelector('[data-message-id="'+id+'"]');
    const visible=()=>({top:150,bottom:250,height:100}),outside=()=>({top:-400,bottom:-200,height:200});
    row(20).getBoundingClientRect=outside;row(21).getBoundingClientRect=visible;row(22).getBoundingClientRect=visible;
    for(const id of [20,21,22])await press('Показать фото',row(id));
    assert.equal(row(20).querySelector('img'),null);assert.ok(row(21).querySelector('img'));assert.ok(row(22).querySelector('img'));
    assert.equal(revoked.length,1);
    row(21).getBoundingClientRect=outside;row(20).getBoundingClientRect=visible;
    await press('Показать фото',row(20));
    assert.ok(row(20).querySelector('img'));assert.equal(row(21).querySelector('img'),null);
    assert.equal(calls.filter(x=>x.op==='download'&&x.message_id===20).length,2);
  }finally{dom.window.close();}
});
test('Chats 7 lost send response never auto-resends on reconnect and explicit retry reuses request ID',async()=>{
  const ctx=setup(true,[],{outgoing:true,failOnce:true});const {dom,w,press,calls}=ctx;
  try{
    await openRecordingChat(ctx);const input=w.document.querySelector('textarea');
    input.value='one message';input.dispatchEvent(new w.Event('input'));await press('Отправить');
    assert.equal(calls.filter(x=>x.op==='send').length,1);
    w.dispatchEvent(new w.Event('offline'));w.dispatchEvent(new w.Event('online'));
    for(let i=0;i<20;i++)await tick();assert.equal(calls.filter(x=>x.op==='send').length,1);
    const failed=w.document.querySelector('.nt-delivery-card[data-delivery="uncertain"]');assert.ok(failed);
    await press('Повторить безопасно',failed);
    const sent=calls.filter(x=>x.op==='send');assert.equal(sent.length,2);assert.equal(sent[0].request_id,sent[1].request_id);
    assert.equal([...w.document.querySelectorAll('.nt-message[data-message-id]')].filter(n=>n.textContent.includes('one message')).length,1);
  }finally{dom.window.close();}
});

test('chat list read uses latest catalog message, removes unread badge and never opens history, both APKs',async()=>{
  for(const userChats of [false,true]){
    const ctx=setup(true,[],{listRead:true,userChats,linkState:'connected',chats3:true});const {dom,w,press,calls,find}=ctx;
    try{
      await chats6List(ctx,true);
      const other=find('Other chat · 0 непрочитанных');
      other.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
      assert.equal(find('Пометить как прочитанное'),undefined);await press('Отмена');
      const target=find('Test chat · 3 непрочитанных');
      target.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
      assert.ok(find('Пометить как прочитанное'));await press('Отмена');
      assert.ok(!calls.some(x=>x.op==='read'));
      await press('Непрочитанные');
      target.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
      await press('Пометить как прочитанное');
      assert.deepEqual(calls.filter(x=>x.op==='read'),[{op:'read',peer:'11',message_id:250}]);
      const updated=find('Test chat · 0 непрочитанных');assert.ok(updated);assert.equal(updated.hidden,true);
      assert.equal(updated.querySelector('.nt-unread'),null);
      assert.equal(find('Other chat · 0 непрочитанных'),other);
      assert.ok(!calls.some(x=>x.op==='history'));
      await press('Все');assert.equal(updated.hidden,false);
    }finally{dom.window.close();}
  }
});
test('chat list read honors read lock and failure never clears unread counter',async()=>{
  for(const readLock of [true,false]){
    const ctx=setup(true,[],{listRead:true,privacy:{read_lock:readLock},failRead:true});const {dom,w,press,calls,find}=ctx;
    try{
      await chats6List(ctx,false);
      const target=find('Test chat · 3 непрочитанных');
      target.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
      if(readLock){
        assert.ok(find('Пометить как прочитанное'));await press('Пометить как прочитанное');
        assert.ok(find('Открыть настройки конфиденциальности'));await press('Отмена');assert.ok(!calls.some(x=>x.op==='read'));
      }else{
        await press('Пометить как прочитанное');assert.equal(calls.filter(x=>x.op==='read').length,1);
        assert.match(w.document.querySelector('.nt-status').textContent,/Доступ запрещён/);
      }
      assert.equal(find('Test chat · 3 непрочитанных').querySelector('.nt-unread').textContent,'3');
      assert.ok(!calls.some(x=>x.op==='history'));
    }finally{dom.window.close();}
  }
});
test('chat list read waits for acknowledgment, prevents repeated request and retains a new incoming unread',async()=>{
  let release;
  const ctx=setup(true,[],{listRead:true,newUnreadAfterRead:true,beforeRead:()=>new Promise(r=>{release=r;})});const {dom,w,press,find,calls}=ctx;
  try{
    await chats6List(ctx,false);const row=find('Test chat · 3 непрочитанных');
    const menu=()=>row.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
    menu();await press('Пометить как прочитанное');assert.ok(release);
    assert.equal(row.querySelector('.nt-unread').textContent,'3');
    menu();assert.equal(find('Пометить как прочитанное'),undefined);await press('Отмена');
    assert.equal(calls.filter(x=>x.op==='read').length,1);
    release();for(let i=0;i<15;i++)await tick();
    assert.ok(find('Test chat · 1 непрочитанных'));assert.equal(calls.filter(x=>x.op==='read').length,1);
    assert.ok(!calls.some(x=>x.op==='history'));
  }finally{release?.();dom.window.close();}
});
test('chat list read does not send offline or under a changed account',async()=>{
  const ctx=setup(true,[],{listRead:true});const {dom,w,press,find,calls}=ctx;
  try{
    await chats6List(ctx,false);const row=find('Test chat · 3 непрочитанных');
    const menu=()=>row.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
    menu();w.dispatchEvent(new w.Event('offline'));await press('Пометить как прочитанное');
    assert.equal(calls.filter(x=>x.op==='read').length,0);assert.equal(row.querySelector('.nt-unread').textContent,'3');
    w.dispatchEvent(new w.Event('online'));for(let i=0;i<10;i++)await tick();
    find('Test chat · 3 непрочитанных').dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
    w.NPCoreAndroidUid=99;await press('Пометить как прочитанное');
    assert.equal(calls.filter(x=>x.op==='read').length,0);
  }finally{dom.window.close();}
});

test('navigation unread count reflects only selected chats after list refresh and explicit read, both editions',async()=>{
  for(const userChats of [false,true]){
    const updates=[];
    const ctx=setup(true,[],{listRead:true,userChats,linkState:'connected',configureWindow(w){
      w.NPMiniappNext={updateChatUnread:(uid,count)=>updates.push([uid,count])};
    }});
    const {dom,w,press,calls,find}=ctx;
    try{
      await chats6List(ctx,true);
      assert.deepEqual(updates.at(-1),[42,3]);
      const row=find('Test chat · 3 непрочитанных');
      row.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
      await press('Пометить как прочитанное');
      assert.deepEqual(updates.at(-1),[42,0]);
      assert.equal(calls.filter(x=>x.op==='read').length,1);
      assert.ok(!calls.some(x=>x.op==='history'));
      assert.ok(updates.every(([uid,count])=>uid===42&&(count===null||Number.isSafeInteger(count))));
    }finally{dom.window.close();}
  }
});

test('open chat marks current catalog boundary even when history is older, in both editions',async()=>{
  for(const userChats of [false,true]){
    const ctx=setup(true,[],{listRead:true,userChats,linkState:'connected',newUnreadAfterRead:true});
    const {dom,w,press,calls}=ctx;
    try{
      await chats6List(ctx,false);
      await press('Test chat · 3 непрочитанных');
      assert.ok(!calls.some(x=>x.op==='read'));
      await press('Меню чата');
      await press('Пометить как прочитанное');
      assert.deepEqual(calls.filter(x=>x.op==='read'),[{op:'read',peer:'11',message_id:250}]);
      assert.match(w.document.querySelector('.nt-status').textContent,/Чат отмечен как прочитанный/);
      await press('Назад');
      assert.ok(ctx.find('Test chat · 1 непрочитанных'));
    }finally{dom.window.close();}
  }
});

test('presence appears in selected private chat header and list, both APKs, without read acknowledgment',async()=>{
  for(const userChats of [false,true]){
    const options={userChats,linkState:'connected',presence:{kind:'online',expires_at:Math.floor(Date.now()/1000)+120}};
    const ctx=setup(true,[],options);const {dom,w,press,calls}=ctx;
    try{
      await chats6List(ctx,false);
      const row=w.document.querySelector('.nt-chat-row[aria-label^="Test chat"]');
      assert.equal(row.querySelector('.nt-presence').textContent,'в сети');
      assert.equal(row.querySelector('.nt-presence').dataset.online,'true');
      await press('Test chat · 1 непрочитанных');
      assert.equal(w.document.querySelector('.nt-subtitle').textContent,'в сети');
      assert.ok(!calls.some(x=>x.op==='read'));
      await press('Назад');
      options.presence={kind:'offline',last_seen:Math.floor(Date.now()/1000)-3600};
      await press('Test chat · 1 непрочитанных');
      assert.match(w.document.querySelector('.nt-subtitle').textContent,/был\(а\) .+ в \d\d:\d\d/);
      assert.equal(w.document.querySelector('.nt-subtitle').dataset.online,'false');
      await press('Назад');
      options.presence={kind:'recently'};
      await press('Test chat · 1 непрочитанных');
      assert.equal(w.document.querySelector('.nt-subtitle').textContent,'был(а) недавно');
      await press('Назад');
      options.presence={kind:'online',expires_at:Math.floor(Date.now()/1000)-1};
      await press('Test chat · 1 непрочитанных');
      assert.equal(w.document.querySelector('.nt-subtitle').textContent,'Статус обновляется');
      await press('Назад');
      options.presence=null;
      await press('Test chat · 1 непрочитанных');
      assert.equal(w.document.querySelector('.nt-subtitle').textContent,'Telegram');
      assert.ok(!calls.some(x=>x.op==='read'));
    }finally{dom.window.close();}
  }
});

test('Chats 8 incoming activity, pinned messages and profile are scoped and never implicitly mark read, both editions',async()=>{
  for(const userChats of [false,true]){
    const options={userChats,linkState:'connected',chats8:true,initialUnread:0,activity:{kind:'typing',ttl_ms:5000},privacy:{}};
    const ctx=setup(true,[],options);const {dom,w,press,calls}=ctx;
    try{
      await chats6List(ctx,false);
      await press('Test chat · 0 непрочитанных');
      assert.equal(w.document.querySelector('.nt-subtitle').textContent,'печатает…');
      assert.ok(calls.some(x=>x.op==='activity'&&x.peer==='11'));
      await press('Меню чата');await press('Закреплённые сообщения');
      let overlay=w.document.querySelector('.nt-media-library');
      assert.ok(overlay.textContent.includes('<img src=x onerror=alert(1)>'));
      assert.equal(overlay.querySelector('img'),null);
      assert.ok(calls.some(x=>x.op==='pinned_messages'&&x.peer==='11'&&x.offset===0));
      await press('Закрыть',overlay);
      await press('Меню чата');await press('Информация о чате');
      overlay=w.document.querySelector('.nt-media-library');
      assert.ok(overlay.textContent.includes('@test_user'));
      assert.ok(overlay.textContent.includes('был(а) недавно'));
      await press('Закрыть',overlay);
      w.dispatchEvent(new w.Event('offline'));
      assert.notEqual(w.document.querySelector('.nt-subtitle').textContent,'печатает…');
      assert.ok(!calls.some(x=>x.op==='read'||x.op==='set_typing'));
    }finally{dom.window.close();}
  }
});
test('Chats 8 manual unread uses Telegram mark, remains in unread filter and respects explicit read lock',async()=>{
  for(const userChats of [false,true]){
    const ctx=setup(true,[],{userChats,linkState:'connected',chats8:true,initialUnread:0,privacy:{read_lock:true}});const {dom,w,press,calls,find}=ctx;
    try{
      await chats6List(ctx,false);
      await press('Test chat · 0 непрочитанных');
      await press('Меню чата');await press('Пометить как непрочитанное');
      assert.deepEqual(calls.filter(x=>x.op==='mark_unread'),[{op:'mark_unread',peer:'11',confirm:true}]);
      const row=find('Test chat · 0 непрочитанных · отмечен непрочитанным');
      assert.ok(row.querySelector('.nt-unread-manual'));
      await press('Непрочитанные');assert.equal(row.hidden,false);
      row.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
      await press('Пометить как прочитанное');assert.ok(find('Открыть настройки конфиденциальности'));
      await press('Отмена');
      assert.ok(!calls.some(x=>x.op==='read'));
      assert.ok(row.querySelector('.nt-unread-manual'));
    }finally{dom.window.close();}
  }
});

test('notification opens selected chat, reply focuses composer and read requires explicit confirmation in both APKs',async()=>{
  for(const userChats of [false,true]){
    const ctx=setup(true,[],{userChats,linkState:'connected',privacy:{},chats8:true});const {dom,w,press,calls}=ctx;
    try{
      await chats6List(ctx,false);
      await press('Закрыть');
      assert.equal(w.NPCoreTelegramOpenPeer('11','reply'),true);
      for(let i=0;i<20;i++)await tick();
      assert.ok(w.document.querySelector('.nt-message'));
      assert.equal(w.document.activeElement,w.document.querySelector('.nt-composer textarea'));
      assert.ok(!calls.some(x=>x.op==='read'||x.op==='send'));
      assert.equal(w.NPCoreTelegramOpenPeer('11','read'),true);
      assert.ok(ctx.find('Подтвердить прочтение'));
      assert.ok(!calls.some(x=>x.op==='read'));
      await press('Отмена');
      assert.equal(w.NPCoreTelegramOpenPeer('11','read'),true);
      await press('Подтвердить прочтение');
      assert.equal(calls.filter(x=>x.op==='read').length,1);
      assert.ok(!calls.some(x=>x.op==='send'));
      assert.equal(w.NPCoreTelegramOpenPeer('11','mute'),true);
      assert.ok(ctx.find('Отключить уведомления'));
      assert.ok(!calls.some(x=>x.op==='notifications'));
      await press('Отключить уведомления');
      assert.deepEqual(calls.filter(x=>x.op==='notifications'),[{op:'notifications',peer:'11',enabled:false}]);
      assert.match(w.document.querySelector('.nt-status').textContent,/Уведомления NPCore для чата отключены/);
      assert.equal(w.NPCoreTelegramOpenPeer('11','invalid'),false);
      w.NPCoreAndroidUid=99;
      assert.equal(w.NPCoreTelegramOpenPeer('11','read'),false);
    }finally{dom.window.close();}
  }
});
test('notification read preserves the account privacy lock and never sends an acknowledgment implicitly',async()=>{
  const ctx=setup(true,[],{privacy:{read_lock:true}});const {dom,w,press,calls,find}=ctx;
  try{
    await chats6List(ctx,false);
    assert.equal(w.NPCoreTelegramOpenPeer('11','read'),true);
    for(let i=0;i<20;i++)await tick();
    assert.ok(find('Открыть настройки конфиденциальности'));
    assert.equal(find('Подтвердить прочтение'),undefined);
    assert.ok(!calls.some(x=>x.op==='read'));
  }finally{dom.window.close();}
});

test('own Telegram presence is separate from peer status in Chats list, both APKs',async()=>{
  for(const userChats of [false,true]){
    const options={userChats,linkState:'connected',selfPresence:{kind:'offline',last_seen:Math.floor(Date.now()/1000)-3600},presence:{kind:'online',expires_at:Math.floor(Date.now()/1000)+120}};
    const ctx=setup(true,[],options);const {dom,w,press,calls}=ctx;
    try{
      await chats6List(ctx,false);
      const subtitle=w.document.querySelector('.nt-subtitle');
      assert.match(subtitle.textContent,/Вы были .+ в \d\d:\d\d/);
      const dialog=subtitle.closest('#npcore-telegram-dialog');
      assert.equal(dialog.dataset.mode,'list');
      assert.equal(dialog.open,true);
      const assertVisible=()=>{
        for(let node=subtitle;node;node=node.parentElement){
          assert.equal(node.hidden,false);
          assert.notEqual(w.getComputedStyle(node).display,'none','Hidden ancestor: '+node.className);
          assert.notEqual(w.getComputedStyle(node).visibility,'hidden','Invisible ancestor: '+node.className);
          if(node===dialog)break;
        }
      };
      assertVisible();
      assert.equal(w.getComputedStyle(subtitle).whiteSpace,'normal');

      assert.equal(subtitle.dataset.online,'false');
      assert.equal(w.document.querySelector('.nt-chat-row[aria-label^="Test chat"] .nt-presence').textContent,'в сети');
      await press('Test chat · 1 непрочитанных');
      assert.equal(subtitle.textContent,'в сети');
      options.selfPresence={kind:'online',expires_at:Math.floor(Date.now()/1000)+120};
      await press('Назад');
      assert.equal(subtitle.textContent,'Вы в сети');
      assert.equal(subtitle.dataset.online,'true');
      assertVisible();
      await press('Test chat · 1 непрочитанных');
      options.selfPresence={kind:'recently'};
      await press('Назад');
      assert.equal(subtitle.textContent,'Вы были недавно');
      await press('Test chat · 1 непрочитанных');
      options.selfPresence={kind:'online',expires_at:Math.floor(Date.now()/1000)-1};
      await press('Назад');
      assert.equal(subtitle.textContent,'Ваш статус обновляется');
      await press('Test chat · 1 непрочитанных');
      options.selfPresence=null;
      await press('Назад');
      assert.equal(subtitle.textContent,'Ваш статус недоступен');
      assertVisible();
      await press('Test chat · 1 непрочитанных');
      options.selfOwner=99;
      options.selfPresence={kind:'online',expires_at:Math.floor(Date.now()/1000)+120};
      await press('Назад');
      assert.equal(subtitle.textContent,'Telegram');
      await press('Test chat · 1 непрочитанных');
      options.selfOwner=42;
      await press('Назад');
      assert.equal(subtitle.textContent,'Вы в сети');
      w.dispatchEvent(new w.Event('offline'));
      assert.equal(subtitle.textContent,'Ваш статус недоступен');
      assert.ok(!calls.some(x=>x.op==='read'||x.op==='set_typing'||x.op==='set_status'));
    }finally{dom.window.close();}
  }
});

test('manual offline is one explicit account-scoped request in both Android editions',async()=>{
  for(const userChats of [false,true]){
    const options={userChats,linkState:'connected',manualOffline:true,selfPresence:{kind:'online',expires_at:Math.floor(Date.now()/1000)+120}};
    const ctx=setup(true,[],options);const {dom,w,calls,press,find}=ctx;
    try{
      await chats6List(ctx,false);
      assert.ok(find('Стать офлайн'));
      assert.ok(!calls.some(x=>x.op==='set_offline'));
      w.confirm=()=>false;await press('Стать офлайн');
      assert.ok(!calls.some(x=>x.op==='set_offline'));
      w.confirm=()=>true;
      await press('Стать офлайн');
      assert.deepEqual(calls.filter(x=>x.op==='set_offline'),[{op:'set_offline',confirm:true}]);
      assert.match(w.document.querySelector('.nt-offline-control').textContent,/Telegram подтвердил команду офлайн/);
      assert.equal(w.document.querySelector('.nt-subtitle').textContent,'Вы в сети');
      await press('Настройки');
      assert.equal(find('Стать офлайн'),undefined);
      assert.ok(!calls.some(x=>['send','read','link_disconnect','set_privacy'].includes(x.op)));
    }finally{dom.window.close();}
  }
});
test('offline rejection, missing capability and stale account never report success',async()=>{
  for(const options of [{manualOffline:false},{manualOffline:true,offlineOwner:99},{manualOffline:true,failOffline:true},{manualOffline:true,offlineOk:false}]){
    const ctx=setup(true,[],options);const {dom,w,calls,press,find}=ctx;
    try{
      await chats6List(ctx,false);
      if(!options.manualOffline){assert.equal(find('Стать офлайн'),undefined);continue;}
      await press('Стать офлайн');
      assert.match(w.document.querySelector('.nt-offline-control').textContent,/Не удалось подтвердить/);
      w.NPCoreAndroidUid=99;
      const before=calls.filter(x=>x.op==='set_offline').length;
      find('Стать офлайн').click();await tick();
      assert.equal(calls.filter(x=>x.op==='set_offline').length,before);
    }finally{dom.window.close();}
  }
});

async function addForum(ctx){
  const {w,press}=ctx;
  await press('💬 Чаты');await press('Настройки');
  const row=[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Рабочая группа'));
  await press('Добавить',row);await press('Назад');
}
test('forum groups list exact topics, keep separate drafts and send only to selected topic in both editions',async()=>{
  for(const userChats of [false,true]){
    const ctx=setup(true,[],{userChats,linkState:'connected',forum:true});
    const {dom,w,press,calls,find}=ctx;
    try{
      await addForum(ctx);await press('Рабочая группа · 2 непрочитанных');
      assert.equal(w.document.querySelectorAll('.nt-topic-row').length,3);
      const topic=(name)=>[...w.document.querySelectorAll('.nt-topic-row')].find(x=>x.textContent.includes(name));
      topic('Задачи').click();for(let i=0;i<10;i++)await tick();
      assert.equal(w.document.querySelector('.nt-title').textContent,'Задачи');
      assert.match(w.document.querySelector('.nt-chat').textContent,/Текст Задачи/);
      assert.ok(!w.document.querySelector('.nt-chat').textContent.includes('Документы'));
      const field=w.document.querySelector('textarea');field.value='Черновик задачи';field.dispatchEvent(new w.Event('input'));
      await press('Назад');topic('Документы').click();for(let i=0;i<10;i++)await tick();
      assert.equal(w.document.querySelector('textarea').value,'');
      w.document.querySelector('textarea').value='Файл скоро';
      await press('Отправить в топик');
      const sent=calls.filter(x=>x.op==='forum'&&x.action==='send');
      assert.equal(sent.length,1);assert.equal(sent[0].topic_id,20);assert.equal(sent[0].text,'Файл скоро');
      await press('Назад');topic('Задачи').click();for(let i=0;i<10;i++)await tick();
      assert.equal(w.document.querySelector('textarea').value,'Черновик задачи');
      assert.ok(!calls.some(x=>x.op==='read'||x.op==='forum'&&x.action==='read'));
      await press('Отметить топик прочитанным');
      assert.deepEqual(calls.filter(x=>x.op==='forum'&&x.action==='read'),[{op:'forum',peer:'-1000000000100',action:'read',topic_id:10,message_id:12,confirm:true}]);
    }finally{dom.window.close();}
  }
});
test('forum notification resolves exact topic and message; read requires explicit confirmation',async()=>{
  for(const userChats of [false,true]){
    const ctx=setup(true,[],{userChats,linkState:'connected',forum:true});
    const {dom,w,press,calls,find}=ctx;
    try{
      await addForum(ctx);
      assert.equal(w.NPCoreTelegramOpenTopic({peer:'-1000000000100',topic:10,message:12},'read'),true);
      for(let i=0;i<20;i++)await tick();
      assert.equal(w.document.querySelector('.nt-title').textContent,'Задачи');
      assert.ok(find('Подтвердить прочтение'));
      assert.ok(!calls.some(x=>x.op==='read'||x.op==='forum'&&x.action==='read'));
      await press('Подтвердить прочтение');
      assert.equal(calls.filter(x=>x.op==='forum'&&x.action==='read').length,1);
      assert.ok(!calls.some(x=>x.op==='read'));
      w.NPCoreAndroidUid=99;
      assert.equal(w.NPCoreTelegramOpenTopic({peer:'-1000000000100',topic:10,message:12},'open'),false);
    }finally{dom.window.close();}
  }
});
test('forum topic unread badges reflect exact server counts and group read uses explicit forum operation in both editions',async()=>{
  for(const userChats of [false,true]){
    const ctx=setup(true,[],{userChats,linkState:'connected',forum:true,forumUnread:3});
    const {dom,w,press,calls,find}=ctx;
    try{
      await addForum(ctx);await press('Рабочая группа · 3 непрочитанных');
      assert.equal(find('Задачи · 2 непрочитанных').querySelector('.nt-unread').textContent,'2');
      assert.equal(find('Документы · 1 непрочитанных').querySelector('.nt-unread').textContent,'1');
      assert.equal(find('Общее').querySelector('.nt-unread'),null);
      assert.ok(!calls.some(x=>x.action==='read_all'||x.action==='read'));
      await press('Назад');
      const group=find('Рабочая группа · 3 непрочитанных');
      group.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
      w.confirm=()=>false;await press('Пометить как прочитанное');assert.ok(!calls.some(x=>x.action==='read_all'));
      group.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
      w.confirm=()=>true;await press('Пометить как прочитанное');
      assert.deepEqual(calls.filter(x=>x.action==='read_all'),[{op:'forum',peer:'-1000000000100',action:'read_all',confirm:true}]);
      assert.equal(find('Рабочая группа · 0 непрочитанных').querySelector('.nt-unread'),null);
      assert.ok(!calls.some(x=>x.op==='read'));
      await press('Рабочая группа · 0 непрочитанных');assert.equal(w.document.querySelectorAll('.nt-topic-row .nt-unread').length,0);
    }finally{dom.window.close();}
  }
});
test('forum read all respects read lock, reports partial failure and shows unknown unread without a fabricated count',async()=>{
  for(const locked of [false,true]){
    const ctx=setup(true,[],{forum:true,forumUnread:3,forumPartial:true,privacy:{read_lock:locked},forumRows:[
      {id:1,title:'Общее',unread:0,last_id:31},
      {id:10,title:'Задачи',unread:0,unread_unknown:true,last_id:12},
      {id:20,title:'Документы',unread:1,last_id:21}]});
    const {dom,w,press,calls,find}=ctx;
    try{
      await addForum(ctx);await press('Рабочая группа · 3 непрочитанных');
      assert.equal(find('Задачи · есть непрочитанные').querySelector('.nt-unread').textContent,'•');
      assert.match(w.document.querySelector('.nt-status').textContent,/3 непрочитанных/);
      await press('Прочитать все темы');
      if(locked){assert.ok(!calls.some(x=>x.action==='read_all'));}
      else{assert.equal(calls.filter(x=>x.action==='read_all').length,1);assert.match(w.document.querySelector('.nt-status').textContent,/Не все темы подтверждены/);}
      assert.equal(find('Документы · 1 непрочитанных').querySelector('.nt-unread').textContent,'1');
    }finally{dom.window.close();}
  }
});

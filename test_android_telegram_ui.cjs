const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const code=fs.readFileSync('android_telegram_ui.js','utf8');
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));

function setup(owner=true,attachments=[]){
  const dom=new JSDOM('<!doctype html><html><head></head><body><div class="tabs"></div></body></html>',{url:'https://test.invalid/android/app',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,calls=[];
  let selected=[], messages=[{id:10,text:'<img src=x onerror=alert(1)>',out:false,date:'2026-12-11T12:00:00Z',sender_id:'11',media:false},...attachments];
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
  w.confirm=()=>true;
  const urls=[],revoked=[];w.URL.createObjectURL=blob=>{urls.push(blob);return 'blob:https://test.invalid/'+urls.length;};w.URL.revokeObjectURL=url=>revoked.push(url);
  if(owner)w.NPCoreAndroidUid=42;
  w.fetch=async (url,options)=>{
    assert.equal(url,'/api/android/telegram/command');
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.cache,'no-store');
    const req=JSON.parse(options.body);calls.push(req);let data={};
    if(req.op==='list')data={selected};
    if(req.op==='catalog')data={dialogs:[{peer_id:'11',title:'Test chat',unread:1},{peer_id:'12',title:'Other chat',unread:0}]};
    if(req.op==='add')selected.push({peer_id:req.peer,notifications:true});
    if(req.op==='remove')selected=selected.filter(x=>x.peer_id!==req.peer);
    if(req.op==='notifications')selected.find(x=>x.peer_id===req.peer).notifications=req.enabled;
    if(req.op==='history'||req.op==='search')data={messages};
    if(req.op==='download'||req.op==='preview'){const m=messages.find(x=>x.id===req.message_id);data={name:m.attachment.name,mime:req.op==='preview'?'image/jpeg':m.attachment.mime,base64:req.op==='preview'?'/9j/2Q==':m.base64};}
    if(req.op==='send'){messages=[...messages,{id:11,text:req.text,out:true,date:null,media:false}];}
    if(req.op==='edit'){messages=messages.map(x=>x.id===req.message_id?{...x,text:req.text}:x);}
    if(req.op==='delete'){messages=messages.filter(x=>x.id!==req.message_id);}
    return {ok:true,json:async()=>JSON.parse(JSON.stringify(data))};
  };
  w.eval(code);
  const find=(text,scope=w.document)=>[...scope.querySelectorAll('button')].find(x=>x.textContent===text);
  const press=async(text,scope)=>{const b=find(text,scope);assert.ok(b,'missing '+text);b.click();for(let i=0;i<5;i++)await tick();};
  return {dom,w,calls,find,press,urls,revoked};
}

test('no UI if Android identity absent',()=>{const {dom,w}=setup(false);try{assert.equal(w.document.querySelector('.nt-entry'),null);}finally{dom.window.close();}});

test('selected chat lifecycle, plain-text rendering, send/edit/delete/read',async()=>{
  const {dom,w,calls,press,find}=setup();try{
    await press('💬 Telegram — выбранные чаты');assert.ok(w.document.querySelector('dialog').open);
    await press('Настройки');
    const row=[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat'));
    await press('Добавить',row);
    assert.ok(calls.some(x=>x.op==='add'&&x.peer==='11'));
    await press('‹');await press('Test chat · 1 непрочитанных');
    assert.equal(w.document.querySelector('.nt-message img'),null);
    assert.ok(w.document.querySelector('.nt-message').textContent.includes('<img src=x'));
    const input=w.document.querySelector('textarea');input.value='new text';
    await press('Отправить');
    assert.ok(calls.some(x=>x.op==='send'&&x.text==='new text'));
    assert.equal(input.value,'');
    await press('Прочитано');assert.ok(calls.some(x=>x.op==='read'&&x.message_id===11));
    const own=w.document.querySelector('.nt-message.out');await press('Изменить',own);
    assert.equal(input.value,'new text');input.value='corrected';await press('Отправить');
    assert.ok(calls.some(x=>x.op==='edit'&&x.message_id===11&&x.text==='corrected'));
    await press('Удалить',w.document.querySelector('.nt-message.out'));
    assert.ok(calls.some(x=>x.op==='delete'&&x.confirm===true));
    await press('Настройки');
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
    await press('💬 Telegram — выбранные чаты');await press('Настройки');
    await press('Добавить',[...w.document.querySelectorAll('.nt-item')].find(x=>x.textContent.includes('Test chat')));
    await press('‹');await press('Test chat · 1 непрочитанных');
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
    await press('Закрыть');
    assert.equal(revoked.length,3);
  }finally{dom.window.close();}
});

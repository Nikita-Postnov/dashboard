const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const finance=fs.readFileSync(__dirname+'/miniapp_finance.js','utf8');
const source=fs.readFileSync(__dirname+'/miniapp_receipts.js','utf8');
const base=()=>({merchant:'Магазин',note:'Покупка',day:'2026-10-10',amount:'100',currency:'RUB',category:'food',items:[{name:'Молоко',quantity:'2',price:'50',amount:'100'}],warnings:[],text:'<img src=x onerror="window.attacked=true">',file_hash:'a'.repeat(64)});
function fixture({uid=111,storage={},legacyCamera=false}={}){
  const markup=html.slice(html.indexOf('<div id="receipt-overlay"'),html.indexOf('<div id="exp-overlay"'));
  const dom=new JSDOM('<!doctype html><body><div id="expenses-list"></div>'+markup+'</body>',{url:'https://miniapp.test/miniapp',runScripts:'dangerously',pretendToBeVisual:true});
  const w=dom.window,requests=[],toasts=[],revoked=[];
  w.HTMLMediaElement.prototype.play=async()=>{};w.HTMLMediaElement.prototype.pause=()=>{};
  if(legacyCamera){w.document.getElementById('receipt-camera-view').remove();w.document.getElementById('receipt-camera-native').remove();}
  Object.entries(storage).forEach(([k,v])=>w.localStorage.setItem(k,v));
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:uid}}}};
  w._keepScroll=()=>{};w._cachedJson=async()=>({ok:true,today:'2026-10-11',month_label:'Октябрь',total_label:'100 ₽',count:1,days:[],categories:[]});
  w.escHtml=value=>{const el=w.document.createElement('span');el.textContent=value ?? '';return el.innerHTML;};
  w.toast=t=>toasts.push(t);w.confirm=()=>true;w.hideFabPopover=()=>{};
  w.URL.createObjectURL=()=> 'blob:receipt-test';w.URL.revokeObjectURL=url=>revoked.push(url);
  w.fetch=async(url,opt={})=>{requests.push([url,opt]);if(url.includes('/recognize'))return new Response(JSON.stringify({ok:true,receipt:base()}));return new Response(JSON.stringify({ok:true,id:1,receipt:{...base(),id:Number(url.split('/').at(-1)),version:1}}));};
  const storageScript=w.document.createElement('script');storageScript.textContent='const _CACHE_UID='+JSON.stringify(uid)+';'+html.slice(html.indexOf('function _accountStorage('),html.indexOf('function _cacheSet('));w.document.head.appendChild(storageScript);
  const patchStart=html.indexOf('function _npPatchList(host, html) {'),patchEnd=html.indexOf('\nfunction _shopPatchDOM(',patchStart);
  assert.ok(patchStart>=0&&patchEnd>patchStart);
  w.eval(html.slice(patchStart,patchEnd));
  const exp=finance.indexOf('// ─────── EXPENSES v1:');
  w.eval(finance.slice(exp,finance.indexOf('// ─────── METERS v1:',exp)));
  w.eval(html.slice(html.indexOf('function _focusField('),html.indexOf('function _kbReset(')));
  w.eval(source);
  const $=id=>w.document.getElementById(id);
  const write=(id,value)=>{const el=$(id);el.value=value;el.dispatchEvent(new w.Event('input',{bubbles:true}));};
  const snapshot=()=>Object.fromEntries(Array.from({length:w.localStorage.length},(_,i)=>{const key=w.localStorage.key(i);return [key,w.localStorage.getItem(key)];}));
  const recognize=async()=>{await w.NPReceipts.open();w.NPReceipts.pick({files:[new w.File(['image'],'receipt.png',{type:'image/png'})],value:''});await w.NPReceipts.recognize();};
  return{w,$,dom,requests,toasts,write,snapshot,recognize,revoked};
}

test('review does not save, first focus works, markup stays text, backdrop preserves fields',async()=>{
  const f=fixture();try{
    await f.recognize();assert.equal(f.requests.length,1);assert.equal(f.$('receipt-save').disabled,false);
    assert.equal(f.$('receipt-text').textContent,base().text);assert.equal(f.$('receipt-text').querySelector('img'),null);
    f.$('receipt-merchant').focus();assert.equal(f.w.document.activeElement,f.$('receipt-merchant'));
    f.w.NPReceipts.add();assert.equal(f.w.document.activeElement,f.$('receipt-items').lastChild.querySelector('input'));
    f.write('receipt-note','Мои продукты');f.$('receipt-overlay').click();assert.ok(f.$('receipt-overlay').classList.contains('show'));
    f.w.NPReceipts.close();await f.w.NPReceipts.open();assert.equal(f.$('receipt-note').value,'Мои продукты');
    assert.deepEqual(f.revoked,['blob:receipt-test']);
  }finally{f.dom.window.close();}
});

test('receipt recognition creates item fields once, without rebuilding them in finally',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();
    f.w.NPReceipts.pick({files:[new f.w.File(['image'],'receipt.png',{type:'image/png'})],value:''});
    const container=f.$('receipt-items');
    const original=container.replaceChildren.bind(container);
    let redraws=0;
    container.replaceChildren=(...nodes)=>{redraws++;return original(...nodes);};
    await f.w.NPReceipts.recognize();
    assert.equal(redraws,1,'recognition should rebuild the items only when the receipt arrives');
    assert.equal(container.children.length,1);
    assert.equal(f.$('receipt-save').disabled,false);
    assert.equal(f.$('receipt-merchant').disabled,false);
  }finally{f.dom.window.close();}
});

test('failed receipt recognition unlocks controls without rebuilding unrelated DOM',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();
    f.w.NPReceipts.pick({files:[new f.w.File(['image'],'receipt.png',{type:'image/png'})],value:''});
    const container=f.$('receipt-items');
    const original=container.replaceChildren.bind(container);
    let redraws=0;
    container.replaceChildren=(...nodes)=>{redraws++;return original(...nodes);};
    f.w.fetch=async()=>{throw Error('Нет сети');};
    await f.w.NPReceipts.recognize();
    assert.equal(redraws,0,'network failure must not recreate empty fields');
    assert.match(f.$('receipt-status').textContent,/Нет сети/);
    assert.equal(f.$('receipt-recognize').disabled,false);
  }finally{f.dom.window.close();}
});

test('opening a saved receipt builds rows once and still restores user draft',async()=>{
  const f=fixture();try{
    const container=f.$('receipt-items');
    const original=container.replaceChildren.bind(container);
    let redraws=0;
    container.replaceChildren=(...nodes)=>{redraws++;return original(...nodes);};
    await f.w.NPReceipts.open(7);
    assert.equal(redraws,1,'a clean receipt should populate item fields once');
    assert.equal(container.children.length,1);
    assert.equal(f.$('receipt-save').disabled,false);
    f.write('receipt-note','Мой изменённый комментарий');
    f.w.NPReceipts.close();
    redraws=0;
    await f.w.NPReceipts.open(7);
    assert.equal(f.$('receipt-note').value,'Мой изменённый комментарий');
    assert.equal(container.children.length,1);
    assert.ok(redraws>=1,'saved draft still updates the rendered form');
  }finally{f.dom.window.close();}
});

test('receipt totals and editable positions are checked before persistence',async()=>{
  const f=fixture();try{
    await f.recognize();f.write('receipt-amount','200');assert.equal(f.$('receipt-save').disabled,false);
    assert.equal(f.$('receipt-save').textContent,'Проверить и сохранить');
    assert.equal(f.$('receipt-review-box').hidden,false);
    f.$('receipt-reviewed').checked=true;f.$('receipt-reviewed').dispatchEvent(new f.w.Event('input',{bubbles:true}));
    assert.equal(f.$('receipt-save').disabled,false);
    await f.w.NPReceipts.save();const [,options]=f.requests.at(-1);const body=JSON.parse(options.body);
    assert.equal(body.amount,'200');assert.equal(body.reviewed,true);assert.equal(body.items.length,1);
    assert.equal(f.w._expMonth,'2026-10');assert.equal(f.w._expCat,null);
    assert.equal(f.$('receipt-overlay').classList.contains('show'),false);assert.equal(f.w.localStorage.length,0);
  }finally{f.dom.window.close();}
});

test('a lost response keeps the exact idempotency token and body for retry',async()=>{
  const f=fixture();try{
    await f.recognize();const bodies=[];let failed=true;
    f.w.fetch=async(url,opt)=>{bodies.push(opt.body);if(failed){failed=false;throw Error('connection lost');}return new Response('{"ok":true,"id":1,"duplicate":true}');};
    await f.w.NPReceipts.save();assert.ok(f.$('receipt-overlay').classList.contains('show'));assert.equal(f.w.localStorage.length,1);
    await f.w.NPReceipts.save();assert.equal(bodies.length,2);assert.equal(bodies[0],bodies[1]);assert.equal(f.w.localStorage.length,0);
  }finally{f.dom.window.close();}
});

test('two clicks while saving send only once and never allow data to change',async()=>{
  const f=fixture();try{
    await f.recognize();let resolve,count=0;f.w.fetch=()=>{count++;return new Promise(r=>{resolve=r;});};
    const first=f.w.NPReceipts.save();assert.equal(f.$('receipt-amount').disabled,true);assert.equal(f.$('receipt-close').disabled,true);
    await f.w.NPReceipts.save();assert.equal(count,1);resolve(new Response('{"ok":true,"id":1}'));await first;
  }finally{f.dom.window.close();}
});

test('new and edited receipt drafts coexist and survive reopening',async()=>{
  const f=fixture();try{
    await f.recognize();f.write('receipt-note','Новый чек');f.w.NPReceipts.close();
    await f.w.NPReceipts.open(7);f.write('receipt-note','Правка старого');f.w.NPReceipts.close();
    await f.w.NPReceipts.open();assert.equal(f.$('receipt-note').value,'Новый чек');f.w.NPReceipts.close();
    await f.w.NPReceipts.open(7);assert.equal(f.$('receipt-note').value,'Правка старого');
    assert.equal(f.w.localStorage.length,2);
  }finally{f.dom.window.close();}
});

test('opening an unchanged saved receipt does not create a phantom draft',async()=>{
  const f=fixture();try{await f.w.NPReceipts.open(7);f.w.NPReceipts.close();assert.equal(f.w.localStorage.length,0);}finally{f.dom.window.close();}
});

test('automatic updates and background refresh wait for receipt review and OCR',async()=>{
  const f=fixture();try{
    f.w.NPWorkspace={isWriting:()=>false,isRefreshing:()=>false,deferRender:()=>false,refreshFailed:()=>{}};
    const start=html.indexOf('function _appUpdateInFlight()');f.w.eval(html.slice(start,html.indexOf('function _appReloadNow(',start)));
    assert.equal(f.w.NPReceipts.isBusy(),false);
    await f.w.NPReceipts.open();assert.equal(f.w.NPReceipts.isBusy(),true);assert.equal(f.w._appUpdateInFlight(),false);
    f.w.NPReceipts.pick({files:[new f.w.File(['image'],'x.png',{type:'image/png'})]});
    let resolve;f.w.fetch=()=>new Promise(r=>{resolve=r;});const work=f.w.NPReceipts.recognize();
    assert.equal(f.w._appUpdateInFlight(),true);resolve(new Response(JSON.stringify({ok:true,receipt:base()})));await work;
    assert.equal(f.w._appUpdateInFlight(),false);f.w.NPReceipts.close();assert.equal(f.w.NPReceipts.isBusy(),false);await f.w.loadExpenses();
    assert.match(f.$('expenses-list').textContent,/Продолжить чек/);
  }finally{f.dom.window.close();}
});

test('drafts cannot leak to another account or be accessed without identity',async()=>{
  const owner=fixture();let storage;
  try{await owner.recognize();owner.write('receipt-note','Личный чек владельца');owner.w.NPReceipts.close();storage=owner.snapshot();}finally{owner.dom.window.close();}
  for(const uid of [333,null]){
    const other=fixture({uid,storage});try{
      await other.w.NPReceipts.open();assert.equal(other.$('receipt-form').hidden,true);assert.equal(other.requests.length,0);
      assert.deepEqual(other.snapshot(),storage);
    }finally{other.dom.window.close();}
  }
  const same=fixture({uid:111,storage});try{await same.w.NPReceipts.open();assert.equal(same.$('receipt-note').value,'Личный чек владельца');}finally{same.dom.window.close();}
});

test('an account change during recognition never displays or stores the late result',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();f.w.NPReceipts.pick({files:[new f.w.File(['image'],'x.png',{type:'image/png'})]});
    let resolve;f.w.fetch=()=>new Promise(r=>{resolve=r;});const work=f.w.NPReceipts.recognize();
    f.w.Telegram.WebApp.initDataUnsafe.user.id=333;resolve(new Response(JSON.stringify({ok:true,receipt:base()})));await work;
    assert.equal(f.$('receipt-form').hidden,true);assert.equal(f.$('receipt-overlay').classList.contains('show'),false);assert.equal(f.w.localStorage.length,0);
  }finally{f.dom.window.close();}
});

test('refunds/foreign currency stay blocked even after entering a positive total',async()=>{
  const f=fixture();try{
    f.w.fetch=async()=>new Response(JSON.stringify({ok:true,receipt:{...base(),blocked:'Чек возврата'}}));
    await f.recognize();f.write('receipt-amount','100');assert.equal(f.$('receipt-save').disabled,true);
    assert.match(f.$('receipt-warnings').textContent,/возврата/);
  }finally{f.dom.window.close();}
});

test('existing receipt rows open the receipt editor while manual expenses keep the old editor',async()=>{
  const f=fixture();try{
    f.w._expData={days:[{items:[{id:7,receipt:true}]}]};const opened=[];f.w.expReceiptOpen=id=>opened.push(id);
    f.w.expEdit(7);assert.deepEqual(opened,[7]);
    f.w._expRender(f.$('expenses-list'),{month_label:'Октябрь',count:1,total_label:'100 ₽',days:[{label:'Сегодня',total_label:'100 ₽',items:[{id:7,receipt:true,emoji:'🍎',note:'Чек',amount_label:'100 ₽'}]}]});
    assert.match(f.$('expenses-list').textContent,/🧾 Чек/);assert.equal(f.$('expenses-list').querySelectorAll('.exp-row').length,1);
  }finally{f.dom.window.close();}
});

function cameraFixture(f,{width=4096,height=3072,ready=2,deferBlob=false}={}){
  const {w,$}=f;const options=[],frames=[],tracks=[];let deliver;
  const stream={getTracks:()=>tracks,getVideoTracks:()=>tracks};
  const track={stopped:0,listeners:{},stop(){this.stopped++;},addEventListener(name,fn){this.listeners[name]=fn;}};tracks.push(track);
  w.navigator.mediaDevices={getUserMedia:async value=>{options.push(value);return stream;}};
  const video=$('receipt-camera-video');
  Object.defineProperties(video,{videoWidth:{configurable:true,get:()=>width},videoHeight:{configurable:true,get:()=>height},readyState:{configurable:true,get:()=>ready}});
  w.HTMLCanvasElement.prototype.getContext=function(){return{drawImage:(...args)=>frames.push({canvas:this,args})};};
  w.HTMLCanvasElement.prototype.toBlob=function(fn,type,quality){assert.equal(type,'image/jpeg');assert.equal(quality,.95);if(deferBlob)deliver=fn;else fn(new w.Blob(['jpeg-image'],{type}));};
  return{options,frames,stream,track,video,setReady(value){ready=value;video.dispatchEvent(new w.Event('loadeddata'));},deliver(blob=new w.Blob(['jpeg-image'],{type:'image/jpeg'})){deliver(blob);}};
}

test('camera button opens video without microphone; snapshot uses full frame and remains review-only',async()=>{
  const f=fixture();try{
    const c=cameraFixture(f);await f.w.NPReceipts.open();f.$('receipt-camera-open').click();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(c.options.length,1);assert.equal(c.options[0].audio,false);assert.equal(c.options[0].video.facingMode.ideal,'environment');
    assert.equal(c.options[0].video.width.ideal,4096);assert.equal(c.video.srcObject,c.stream);
    assert.equal(c.video.muted,true);assert.equal(c.video.playsInline,true);assert.equal(f.$('receipt-camera-view').hidden,false);
    assert.equal(f.$('receipt-camera-snap').disabled,false);assert.equal(f.w.NPReceipts.inFlight(),true);
    f.$('receipt-camera-snap').click();assert.equal(c.frames.length,1);assert.ok(c.frames[0].canvas.width*c.frames[0].canvas.height<=12000000);
    assert.equal(c.frames[0].args[0],c.video);assert.equal(c.track.stopped,1);assert.equal(c.video.srcObject,null);
    assert.equal(f.$('receipt-camera-view').hidden,true);assert.equal(f.$('receipt-preview').hidden,false);
    assert.equal(f.$('receipt-recognize').disabled,false);assert.equal(f.requests.length,0);
    await f.w.NPReceipts.recognize();const file=f.requests[0][1].body.get('file');
    assert.equal(file.type,'image/jpeg');assert.match(file.name,/^receipt-\d+\.jpg$/);
    assert.equal(f.requests.length,1);assert.equal(f.$('receipt-form').hidden,false);
  }finally{f.w.NPReceipts.cameraCancel();f.dom.window.close();}
});

test('camera cancellation preserves an edited receipt and leaves no additional draft',async()=>{
  const f=fixture();try{
    await f.recognize();f.write('receipt-note','Моя незавершённая покупка');const before=f.snapshot();
    const c=cameraFixture(f);await f.w.NPReceipts.camera();assert.equal(f.$('receipt-save').disabled,true);
    await f.w.NPReceipts.save();assert.equal(f.requests.length,1);
    f.$('receipt-camera-cancel').click();assert.equal(c.track.stopped,1);assert.deepEqual(f.snapshot(),before);
    assert.equal(f.$('receipt-note').value,'Моя незавершённая покупка');assert.equal(f.w.NPReceipts.inFlight(),false);
  }finally{f.w.NPReceipts.cameraCancel();f.dom.window.close();}
});

test('camera permission refusal shows instructions and a fresh native-camera gesture',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();let pickers=0;
    f.w.navigator.mediaDevices={getUserMedia:async()=>{const error=Error('denied');error.name='NotAllowedError';throw error;}};
    f.$('receipt-camera').showPicker=()=>{pickers++;};
    await f.w.NPReceipts.camera();assert.equal(pickers,0);assert.equal(f.$('receipt-camera-native').hidden,false);
    assert.match(f.$('receipt-status').textContent,/Разрешить доступ к камере/);assert.equal(f.$('receipt-camera-view').hidden,true);
    f.$('receipt-camera-native').click();assert.equal(pickers,1);assert.equal(f.w.NPReceipts.inFlight(),false);
  }finally{f.dom.window.close();}
});

test('unsupported webcam API invokes native capture synchronously from the click',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();let clicks=0;f.$('receipt-camera').click=()=>{clicks++;};
    const result=f.w.NPReceipts.camera();assert.equal(clicks,1);await result;
    assert.equal(f.requests.length,0);assert.equal(f.$('receipt-camera-native').hidden,false);
  }finally{f.dom.window.close();}
});

test('old page markup can use the updated module without breaking existing receipt forms',async()=>{
  const f=fixture({legacyCamera:true});try{
    await f.recognize();assert.equal(f.$('receipt-form').hidden,false);f.w.NPReceipts.close();await f.w.NPReceipts.open();
    let count=0;f.$('receipt-camera').click=()=>{count++;};await f.w.NPReceipts.camera();assert.equal(count,1);
  }finally{f.dom.window.close();}
});

test('permission result after closing the receipt stops its tracks and cannot reopen the form',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();const c=cameraFixture(f);let resolve,count=0;
    f.w.navigator.mediaDevices.getUserMedia=()=>{count++;return new Promise(r=>{resolve=r;});};
    const pending=f.w.NPReceipts.camera();await f.w.NPReceipts.camera();assert.equal(count,1);
    f.w.NPReceipts.close();resolve(c.stream);await pending;
    assert.equal(c.track.stopped,1);assert.equal(c.video.srcObject,null);assert.equal(f.$('receipt-overlay').classList.contains('show'),false);
    assert.equal(f.w.localStorage.length,0);assert.equal(f.w.NPReceipts.inFlight(),false);
  }finally{f.dom.window.close();}
});

test('camera permission timeout releases UI and disposes a late granted stream',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();const c=cameraFixture(f);let resolve,timeout;
    const original=f.w.setTimeout;f.w.setTimeout=(fn,ms,...rest)=>ms===30000?(timeout=fn,101):original(fn,ms,...rest);
    f.w.navigator.mediaDevices.getUserMedia=()=>new Promise(r=>{resolve=r;});
    const pending=f.w.NPReceipts.camera();assert.equal(f.w.NPReceipts.inFlight(),true);
    timeout();assert.equal(f.w.NPReceipts.inFlight(),false);assert.equal(f.$('receipt-camera-native').hidden,false);
    resolve(c.stream);await pending;assert.equal(c.track.stopped,1);assert.equal(c.video.srcObject,null);
  }finally{f.dom.window.close();}
});

test('account changed while camera permission is pending never displays or stores the stream',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();const c=cameraFixture(f);let resolve;f.w.navigator.mediaDevices.getUserMedia=()=>new Promise(r=>{resolve=r;});
    const pending=f.w.NPReceipts.camera();f.w.Telegram.WebApp.initDataUnsafe.user.id=333;resolve(c.stream);await pending;
    assert.equal(c.track.stopped,1);assert.equal(c.video.srcObject,null);assert.equal(f.$('receipt-overlay').classList.contains('show'),false);
    assert.equal(f.w.localStorage.length,0);assert.equal(f.requests.length,0);
  }finally{f.dom.window.close();}
});

test('snapshot remains disabled until a frame is available; two clicks cannot create two photos',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();const c=cameraFixture(f,{ready:1,deferBlob:true});await f.w.NPReceipts.camera();
    assert.equal(f.$('receipt-camera-snap').disabled,true);f.w.NPReceipts.cameraSnap();assert.equal(c.frames.length,0);
    c.setReady(2);assert.equal(f.$('receipt-camera-snap').disabled,false);
    f.w.NPReceipts.cameraSnap();f.w.NPReceipts.cameraSnap();assert.equal(c.frames.length,1);
    c.deliver();assert.equal(c.track.stopped,1);assert.equal(f.$('receipt-preview').hidden,false);
  }finally{f.w.NPReceipts.cameraCancel();f.dom.window.close();}
});

test('cancelling while encoding a snapshot discards the late image and preserves old data',async()=>{
  const f=fixture();try{
    await f.recognize();f.write('receipt-note','Мой чек');const previous=f.snapshot();
    const c=cameraFixture(f,{deferBlob:true});await f.w.NPReceipts.camera();f.w.NPReceipts.cameraSnap();f.w.NPReceipts.cameraCancel();
    c.deliver();assert.equal(c.track.stopped,1);assert.equal(f.$('receipt-note').value,'Мой чек');assert.deepEqual(f.snapshot(),previous);
  }finally{f.dom.window.close();}
});

for(const event of ['hidden','pagehide'])test('camera is stopped when leaving the page: '+event,async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();const c=cameraFixture(f);await f.w.NPReceipts.camera();
    if(event==='hidden'){Object.defineProperty(f.w.document,'hidden',{configurable:true,value:true});f.w.document.dispatchEvent(new f.w.Event('visibilitychange'));}
    else f.w.dispatchEvent(new f.w.Event('pagehide'));
    assert.equal(c.track.stopped,1);assert.equal(c.video.srcObject,null);assert.equal(f.w.NPReceipts.inFlight(),false);
  }finally{f.dom.window.close();}
});

test('video startup failure releases its stream and returns usable file controls',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();const c=cameraFixture(f);c.video.play=async()=>{throw Error('play failed');};
    await f.w.NPReceipts.camera();assert.equal(c.track.stopped,1);assert.equal(c.video.srcObject,null);
    assert.equal(f.$('receipt-file').disabled,false);assert.equal(f.$('receipt-camera-native').hidden,false);
  }finally{f.dom.window.close();}
});

test('a cancelled permission request cannot overwrite a newer live camera',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();const old=cameraFixture(f);let resolve;
    f.w.navigator.mediaDevices.getUserMedia=()=>new Promise(r=>{resolve=r;});const pending=f.w.NPReceipts.camera();
    f.w.NPReceipts.cameraCancel();const current=cameraFixture(f);await f.w.NPReceipts.camera();
    resolve(old.stream);await pending;assert.equal(old.track.stopped,1);assert.equal(current.track.stopped,0);assert.equal(current.video.srcObject,current.stream);
    f.w.NPReceipts.cameraCancel();assert.equal(current.track.stopped,1);
  }finally{f.dom.window.close();}
});

test('an empty encoded image keeps the live camera available and never creates a draft',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();const c=cameraFixture(f,{deferBlob:true});await f.w.NPReceipts.camera();f.w.NPReceipts.cameraSnap();c.deliver(null);
    assert.equal(c.track.stopped,0);assert.equal(f.$('receipt-camera-snap').disabled,false);assert.equal(f.w.localStorage.length,0);
    assert.match(f.$('receipt-status').textContent,/Не удалось получить снимок/);
  }finally{f.w.NPReceipts.cameraCancel();f.dom.window.close();}
});

test('a late video frame preserves review confirmation for an uncertain receipt',async()=>{
  const f=fixture();try{
    f.w.fetch=async()=>new Response(JSON.stringify({ok:true,receipt:{...base(),warnings:['Проверить дату']}}));
    await f.recognize();assert.equal(f.$('receipt-save').textContent,'Проверить и сохранить');
    const c=cameraFixture(f);await f.w.NPReceipts.camera();f.w.NPReceipts.cameraCancel();
    c.video.dispatchEvent(new f.w.Event('loadeddata'));assert.equal(f.$('receipt-save').textContent,'Проверить и сохранить');
    let confirmations=0;f.w.confirm=()=>{confirmations++;return false;};await f.w.NPReceipts.save();assert.equal(confirmations,1);
  }finally{f.dom.window.close();}
});

test('incomplete OCR stays savable after explicit confirmation without hunting a disabled button',async()=>{
  const f=fixture();try{
    f.w.fetch=async(url,opt)=>{
      f.requests.push([url,opt]);
      return new Response(JSON.stringify(url.endsWith('/recognize')?{ok:true,receipt:{...base(),items:[],warnings:['Дата не распознана']}}:{ok:true,id:1}));
    };
    await f.recognize();assert.equal(f.$('receipt-save').disabled,false);
    assert.match(f.$('receipt-save-hint').textContent,/сверить итог и дату/);
    let prompt='';f.w.confirm=text=>{prompt=text;return false;};
    f.$('receipt-save').click();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.requests.length,1);assert.match(prompt,/100.*2026-10-10/s);
    f.w.confirm=()=>true;await f.w.NPReceipts.save();
    assert.equal(f.requests.length,2);assert.equal(JSON.parse(f.requests[1][1].body).reviewed,true);
    assert.equal(f.$('receipt-overlay').classList.contains('show'),false);assert.equal(f.w.localStorage.length,0);
  }finally{f.dom.window.close();}
});

test('missing total explains the disabled button; editing it and change-only review allow saving',async()=>{
  const f=fixture();try{
    f.w.fetch=async()=>new Response(JSON.stringify({ok:true,receipt:{...base(),amount:'',warnings:['Итог не распознан']}}));
    await f.recognize();assert.equal(f.$('receipt-save').disabled,true);
    assert.match(f.$('receipt-save-hint').textContent,/Оплачено/);
    f.write('receipt-amount','100');assert.equal(f.$('receipt-save').disabled,false);
    f.$('receipt-reviewed').checked=true;f.$('receipt-reviewed').dispatchEvent(new f.w.Event('change',{bubbles:true}));
    assert.equal(f.$('receipt-save').textContent,'Сохранить');
    f.w.confirm=()=>{throw Error('Unnecessary second confirmation');};
    f.w.fetch=async(url,opt)=>{f.requests.push([url,opt]);return new Response('{"ok":true,"id":1}');};
    await f.w.NPReceipts.save();assert.equal(JSON.parse(f.requests.at(-1)[1].body).reviewed,true);
  }finally{f.dom.window.close();}
});

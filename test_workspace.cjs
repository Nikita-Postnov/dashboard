const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const {JSDOM,VirtualConsole} = require('jsdom');
const {IDBFactory} = require('fake-indexeddb');
const moduleSource = fs.readFileSync(__dirname+'/miniapp_workspace.js','utf8');
const htmlSource = fs.readFileSync(__dirname+'/miniapp.html','utf8');
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
const defaults = () => ({today:{order:[],hidden:[],compact:false},version:'one',ok:true});
function state() { return {notes:[],todos:[],shop:[],revision:'one',prefs:defaults(),receipts:new Map(),id:0,requests:[],loseReply:false,status:0,waitShop:null}; }
async function fixture({uid=507121583,db=new IDBFactory(),storage={},server=state(),offline=false}={}) {
  const errors = [], toasts=[];
  const vc = new VirtualConsole(); vc.on('jsdomError',e => errors.push(e.message));
  const html = htmlSource.replace(/<script\b[^>]*\bsrc=[^>]*>\s*<\/script>/g,'').replace('</body>','<script>'+moduleSource+'</script></body>');
  const dom = new JSDOM(html,{url:'https://miniapp.test/miniapp',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w) {
    Object.entries(storage).forEach(([k,v]) => w.localStorage.setItem(k,v));
    w.indexedDB=db; w.structuredClone=structuredClone; w.Response=Response; w.Headers=Headers; w.AbortController=AbortController; w.Blob=Blob; w.File=File; w.FormData=FormData;
    w.URL.createObjectURL=()=> 'blob:test'; w.URL.revokeObjectURL=()=>{};
    w.HTMLCanvasElement.prototype.getContext=()=>({measureText:()=>({width:5}),fillRect(){},clearRect(){},fillText(){},drawImage(){}});
    w.scrollTo=()=>{};w.matchMedia=()=>({matches:false,addListener(){},addEventListener(){}});w.confirm=()=>true;
    w.setInterval=()=>1; w.clearInterval=()=>{};
    w.Telegram={WebApp:{initData:'signed',initDataUnsafe:{user:{id:uid}},platform:'tdesktop',themeParams:{},colorScheme:'dark',ready(){},expand(){},onEvent(){},offEvent(){},isVersionAtLeast:()=>false,HapticFeedback:{impactOccurred(){},notificationOccurred(){}},BackButton:{show(){},hide(){},onClick(){}}}};
    Object.defineProperty(w.navigator,'onLine',{value:!offline,writable:true});
    w.fetch=async (input,opt={})=>{
      const url = new URL(typeof input==='string'?input:input.url,'https://miniapp.test'), path=url.pathname;
      server.requests.push([path,opt.method || 'GET']);
      const json=(d,status=200)=>new Response(JSON.stringify(d),{status,headers:{'Content-Type':'application/json',...(status===403?{'X-NPCore-Auth':'reopen'}:{})}});
      if (!w.navigator.onLine) throw Error('offline');
      if (path==='/api/workspace/create' || path==='/api/workspace/attachments') {
        if (server.status) return json({ok:false,error:'test failure',review:server.status===409},server.status);
        let envelope;
        if (path.endsWith('attachments')) { const record=JSON.parse(opt.body.get('record')); envelope={path:'/api/records/with-attachments',body:record,request_id:record.request_id}; }
        else envelope=JSON.parse(opt.body);
        const token=uid+':'+envelope.request_id;
        if (envelope.body.text==='INVALID') return json({ok:false,error:'Invalid text'},422);
        if (!server.receipts.has(token)) { const result={ok:true,id:++server.id};server.receipts.set(token,result);const item={id:result.id,text:envelope.body.text,tags:[],user_id:uid}; if (envelope.path.includes('/shop')) server.shop.push(item); else if(envelope.path.includes('/todos')) server.todos.push(item);else server.notes.push(item); server.revision='r'+server.id; }
        if (server.loseReply) { server.loseReply=false;throw Error('reply lost after commit'); }
        return json(server.receipts.get(token));
      }
      if(path==='/api/workspace/preferences') {
        if(opt.method==='PUT') { const value=JSON.parse(opt.body);if(value.version!==server.prefs.version)return json({ok:false,current:server.prefs},409); server.prefs={ok:true,today:value.today,version:server.prefs.version+'!'}; }
        return json(server.prefs);
      }
      if(path==='/api/workspace/revision')return json({ok:true,revision:server.revision});
      if(path==='/api/notes')return json(server.notes);
      if(path==='/api/search') {
        const q=url.searchParams.get('q');
        return json(server.search ? await server.search(q) : {q,notes:[],todos:[],checks:[],reminders:[]});
      }
      if(path==='/api/recall') {
        const q=JSON.parse(opt.body).q;
        return json(server.recall ? await server.recall(q) : {ok:true,ai:true,answer:'Ответ [1]',sources:[{n:1,id:'note:7',label:'Моя заметка',snippet:'Источник ответа'}]});
      }
      if(path==='/api/todos')return json(server.todos);
      if(path==='/api/todos/lists')return json(['default']);
      if(path==='/api/shop') { if(server.waitShop) await server.waitShop; return json({ok:true,items:server.shop}); }
      if(path==='/api/reminders')return json({ok:true,items:[]});
      if(path==='/api/birthdays')return json([{idx:0,name:'Человек',day:10,month:10}]);
      if(path==='/api/shared')return json({ok:true,lists:[],invites:[]});
      if(/^\/api\/shared\/\d+$/.test(path))return json({ok:true,id:Number(path.split('/').at(-1)),items:[],members:[],title:'Общий',kind:'shop',role:'owner',rev:1});
      if(path==='/api/today')return json({ok:true,reminders:[],todos:server.todos,birthdays:[],date:'2026-10-10'});
      if(path==='/miniapp/version')return json({v:'one'});
      if(path==='/api/fx')return json({ok:true,rates:{USD:80,EUR:90,RUB:1},names:{},date:'2026-10-10'});
      if(path==='/api/countdowns')return json({ok:true,items:[]});
      if(path==='/api/quick_parse')throw Error('AI unavailable');
      if(path==='/api/subs')return json({ok:true,items:[]});
      if(path==='/api/expenses')return json({ok:true,days:[],categories:[],total:0});
      if(path==='/api/meters')return json({ok:true,meters:[]});
      return json({ok:true,items:[],notes:[],todos:[],order:[],blocks:[],lists:[],channels:[],kind:'sport'});
    };
  }});
  const w=dom.window;
  await delay(50);w.toast=s=>toasts.push(s);await delay(20);
  const $=id=>w.document.getElementById(id);
  const saved=()=>Object.fromEntries(Array.from({length:w.localStorage.length},(_,i)=>{const k=w.localStorage.key(i);return[k,w.localStorage.getItem(k)];}));
  const type=(id,text)=>{$(id).value=text;$(id).dispatchEvent(new w.Event('input',{bubbles:true}));};
  const close=()=>{dom.window.dispatchEvent(new dom.window.Event('pagehide'));dom.window.close();};
  return {w,W:w.NPWorkspace,$,type,saved,errors,toasts,server,db,close};
}
const post=(f,path,body)=>f.w.fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});

test('unified search has one query, legacy navigation and one entry in saved tab order',async()=>{
 const f=await fixture({storage:{tab_order_v1:JSON.stringify(['notes','recall','shop','search','today'])}});
 try {
  f.w.showTab('recall');await delay(20);
  assert.equal(f.w.document.querySelector('.tab[data-tab="recall"]'),null);
  assert.equal(f.w.document.querySelectorAll('.tab[data-tab="search"]').length,1);
  assert.equal(f.w.document.querySelector('.tab.active').dataset.tab,'search');
  assert.equal(f.w.document.querySelectorAll('#search-list input,#search-list textarea').length,1);
  assert.equal(f.$('search-btn').textContent,'Найти записи');assert.equal(f.$('rc-btn').textContent,'Спросить ИИ');
  const tabs=Array.from(f.w.document.querySelectorAll('.tabs .tab'),el=>el.dataset.tab);
  assert.ok(tabs.indexOf('search')<tabs.indexOf('shop'));
  assert.equal(f.w._TAB_HELP.some(row=>row[0]==='recall'),false);
  assert.match(f.w._tabHelpHtml(),/Спросить ИИ/);assert.deepEqual(f.errors,[]);
 }finally{f.close();}
});
test('one query runs text search and AI answer with safe highlights and clickable sources',async()=>{
 const server=state();let asked;
 server.search=async q=>({q,notes:[{id:7,text:'VPS <img src=x onerror=alert(1)> & amp;',tags:[]}],todos:[],checks:[],reminders:[]});
 server.recall=async q=>{asked=q;return {ok:true,ai:true,answer:'О сервере [1]',sources:[{n:1,id:'note:7',label:'VPS',snippet:'Моя запись'}]};};
 const f=await fixture({server});try{
  f.w.showTab('search');f.type('rc-in','VPS');await f.w.doSearch();
  assert.equal(f.$('search-results').querySelector('mark').textContent,'VPS');
  assert.equal(f.$('search-results').querySelector('img'),null);
  assert.match(f.$('search-results').textContent,/<img src=x onerror=alert\(1\)>/);
  assert.equal(f.w._hl('& amp;','amp'),'&amp; <mark>amp</mark>;');
  await f.w.rcAsk();assert.equal(asked,'VPS');assert.equal(f.$('rc-in').value,'VPS');
  assert.equal(f.$('search-results').style.display,'none');assert.equal(f.$('search-ai-results').style.display,'');
  let opened;f.w.gotoSrCard=(tab,id)=>{opened=[tab,id];};
  f.$('rc-feed').querySelector('.rc-s').click();assert.deepEqual(opened,['notes','7']);
  f.w.rcRef(0,1);assert.ok(f.$('rc-s-0-1').classList.contains('hl'));
  f.w.rcClear();assert.equal(f.$('rc-feed').textContent,'');assert.equal(f.$('rc-in').value,'VPS');
 }finally{f.close();}
});
test('a late search reply cannot overwrite a newer query',async()=>{
 const server=state();let release;
 server.search=q=>q==='старое'?new Promise(resolve=>{release=()=>resolve({q,notes:[{id:1,text:'старый результат'}],todos:[],checks:[],reminders:[]});}):Promise.resolve({q,notes:[{id:2,text:'новый результат'}],todos:[],checks:[],reminders:[]});
 const f=await fixture({server});try{
  f.w.showTab('search');f.type('rc-in','старое');const pending=f.w.doSearch();await delay(10);
  f.type('rc-in','новое');await f.w.doSearch();release();await pending;
  assert.match(f.$('search-results').textContent,/новый результат/);assert.doesNotMatch(f.$('search-results').textContent,/старый результат/);
 }finally{f.close();}
});
test('switching to AI hides late search replies and retains input typed during AI request',async()=>{
 const server=state();let releaseSearch,releaseAI;
 server.search=q=>new Promise(resolve=>{releaseSearch=()=>resolve({q,notes:[{id:1,text:'старый поиск'}],todos:[],checks:[],reminders:[]});});
 server.recall=q=>new Promise(resolve=>{releaseAI=()=>resolve({ok:true,ai:true,answer:'Ответ на '+q,sources:[]});});
 const f=await fixture({server});try{
  f.w.showTab('search');f.type('rc-in','первый запрос');const searching=f.w.doSearch();await delay(10);
  const answering=f.w.rcAsk();await delay(10);f.type('rc-in','новый вопрос');
  f.w.showTab('today');f.w.showTab('search');releaseSearch();await searching;releaseAI();await answering;
  assert.equal(f.$('rc-in').value,'новый вопрос');assert.equal(f.$('search-results').style.display,'none');
  assert.match(f.$('rc-feed').textContent,/Ответ на первый запрос/);assert.equal(f.$('rc-btn').disabled,false);
  assert.doesNotMatch(f.$('search-results').textContent,/старый поиск/);
 }finally{f.close();}
});
test('AI fallback and failures preserve query and allow retry',async()=>{
 const server=state();server.recall=async()=>({ok:false,error:'Бот недоступен'});
 const f=await fixture({server});try{
  f.w.showTab('search');f.type('rc-in','подписки');await f.w.rcAsk();
  assert.match(f.$('rc-feed').textContent,/Бот недоступен/);assert.equal(f.$('rc-in').value,'подписки');assert.equal(f.$('rc-btn').disabled,false);
  server.recall=async()=>({ok:true,ai:false,answer:'Найдено\nДлинный список',sources:[{n:1,id:'sub:1',label:'Подписка',snippet:'Истекает завтра'}]});
  await f.w.rcAsk();assert.match(f.$('rc-feed').textContent,/Истекает завтра/);assert.ok(f.$('rc-feed').querySelector('.rc-a.noai'));
 }finally{f.close();}
});
test('legacy question drafts restore in unified search, reopen from drawer and stay account-isolated',async()=>{
 const storage={'npcore_workspace_v1:507121583:drafts':JSON.stringify({'recall-list':{root:'recall-list',fields:{'rc-in':'Мой старый вопрос'},baseline:{'rc-in':''},updated:1}})};
 const f=await fixture({storage});f.w.showTab('search');await delay(30);assert.equal(f.$('rc-in').value,'Мой старый вопрос');
 f.type('rc-in','Продолжить вопрос');const saved=f.saved();f.close();
 const other=await fixture({uid:333,storage:saved});other.w.showTab('search');await delay(20);assert.equal(other.$('rc-in').value,'');other.close();
 const reopened=await fixture({storage:saved});try{
  await reopened.W.openDraft('recall-list');await delay(20);assert.equal(reopened.$('rc-in').value,'Продолжить вопрос');assert.equal(reopened.w.document.querySelector('.tab.active').dataset.tab,'search');
  reopened.type('rc-in','');assert.equal(reopened.W.drafts()['recall-list'],undefined);
 }finally{reopened.close();}
});
test('keyboard, sample question and AI mode never send an automatic AI request while typing',async()=>{
 const f=await fixture();try{
  f.w.showTab('search');f.type('rc-in','VPS');
  f.$('rc-in').dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await delay(20);
  assert.ok(f.server.requests.some(([path])=>path==='/api/search'));
  assert.equal(f.server.requests.filter(([path])=>path==='/api/recall').length,0);
  f.$('rc-in').dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));await delay(20);
  const calls=f.server.requests.filter(([path])=>path==='/api/recall').length;assert.equal(calls,1);
  f.type('rc-in','Дополнить вопрос');await delay(400);assert.equal(f.server.requests.filter(([path])=>path==='/api/recall').length,calls);
  f.w.rcChip(0);await delay(20);assert.equal(f.server.requests.filter(([path])=>path==='/api/recall').length,calls+1);
  assert.equal(f.$('rc-in').value,'Что я писал про VPS?');
 }finally{f.close();}
});

test('full application boots with original tabs and no favorite-tab settings',async()=>{
 const f=await fixture();try {assert.deepEqual(f.errors,[]);assert.ok(f.w.document.querySelectorAll('.tabs .tab').length>20);assert.ok(f.$('workspace-drafts'));assert.ok(f.$('workspace-today-settings'));assert.equal(f.w.document.querySelector('[data-favorite-tab]'),null);assert.equal(f.W.preferences().favorites,undefined);}finally{f.close();}
});
test('note draft survives reopening and is isolated from another account',async()=>{
 const f=await fixture();await f.w.qcOpen('note');await delay(15);f.type('qc-text','Записать важное');f.w.qcClose();const storage=f.saved();f.close();
 const other=await fixture({uid:333,storage});await other.w.qcOpen('note');await delay(20);assert.equal(other.$('qc-text').value,'');other.close();
 const restored=await fixture({storage});try{await restored.w.qcOpen('note');await delay(20);assert.equal(restored.$('qc-text').value,'Записать важное');}finally{restored.close();}
});
test('offline creation is durable, sends after reopening, and has no null shop card',async()=>{
 const f=await fixture({offline:true});f.w.showTab('shop');await f.w.loadShop();await delay(10);
 // Offline GET has no previous snapshot; build the standard add form.
 f.$('shop-list').innerHTML='<input id="shop-in">';f.type('shop-in','Купить молоко');await f.w.shopAdd();
 assert.equal((await f.W.operations()).length,1);assert.equal(f.$('shop-null'),null);assert.equal(f.$('shop-in').value,'');const storage=f.saved(),db=f.db,server=f.server;f.close();
 const r=await fixture({storage,db,server});try{await r.W.flush();assert.equal((await r.W.operations()).length,0);assert.equal(server.shop.length,1);}finally{r.close();}
});
test('lost reply creates one record when the same operation is retried',async()=>{
 const f=await fixture();try{f.server.loseReply=true;const r=await post(f,'/api/notes',{text:'Не дублировать'});assert.equal(r.status,202);assert.equal(f.server.notes.length,1);assert.equal((await f.W.operations()).length,1);await f.W.flush();assert.equal(f.server.notes.length,1);assert.equal((await f.W.operations()).length,0);}finally{f.close();}
});
test('server validation remains an error and uncertain server failure is queued',async()=>{
 const f=await fixture();try{const invalid=await post(f,'/api/notes',{text:'INVALID'});assert.equal(invalid.status,422);assert.equal((await f.W.operations())[0].state,'error');f.server.status=503;const uncertain=await post(f,'/api/notes',{text:'Проверить отправку'});assert.equal(uncertain.status,202);assert.ok((await f.W.operations()).some(x=>x.state==='waiting'));}finally{f.close();}
});
test('expired authentication keeps one operation and retries after reopening',async()=>{
 const f=await fixture();f.server.status=403;assert.equal((await post(f,'/api/notes',{text:'Не терять'})).status,202);assert.equal((await f.W.operations())[0].state,'auth');const db=f.db,server=f.server,storage=f.saved();f.close();server.status=0;
 const r=await fixture({db,server,storage});try{await r.W.flush();assert.equal(server.notes.length,1);assert.equal((await r.W.operations()).length,0);}finally{r.close();}
});
test('storage failure rejects before transmitting and preserves the field',async()=>{
 const f=await fixture();try{f.w.showTab('shop');await f.w.loadShop();f.type('shop-in','Не потерять');const before=f.server.requests.length;f.w.indexedDB={open(){throw Error('storage unavailable');}};
 // This fresh fixture already opened a DB; deny the real transaction commit instead.
 const db=await new Promise((resolve,reject)=>{const r=f.db.open('npcore_workspace_v1');r.onsuccess=()=>resolve(r.result);r.onerror=reject;});
 const prototype=Object.getPrototypeOf(db),original=prototype.transaction;prototype.transaction=function(){throw Error('quota');};
 try{await f.w.shopAdd();assert.equal(f.$('shop-in').value,'Не потерять');assert.equal(f.server.requests.slice(before).filter(x=>x[0]==='/api/workspace/create').length,0);}finally{prototype.transaction=original;db.close();}
 }finally{f.close();}
});
test('file bytes and original request ID survive a durable offline queue',async()=>{
 const f=await fixture({offline:true});try{const fd=new f.w.FormData();fd.append('record',JSON.stringify({type:'note',text:'',request_id:'files-original-0001'}));fd.append('files',new File(['exact bytes'],'a.txt',{type:'text/plain'}));const r=await f.w.fetch('/api/records/with-attachments',{method:'POST',body:fd});assert.equal(r.status,202);const op=(await f.W.operations())[0];assert.equal(op.token,'files-original-0001');assert.equal(await op.files[0].file.text(),'exact bytes');f.w.navigator.onLine=true;await f.W.flush();assert.equal(f.server.notes.length,1);}finally{f.close();}
});
test('draft attachments survive reopening and deleting removes persisted files',async()=>{
 const f=await fixture();await f.w.qcOpen('note');await delay(10);f.type('qc-text','Файл');f.w._qcQueueFiles([new File(['draft bytes'],'a.txt',{type:'text/plain'})]);await f.W.persistFiles();const db=f.db,storage=f.saved();f.close();
 const r=await fixture({db,storage});try{await r.w.qcOpen('note');await delay(20);assert.equal(await r.w._qcDrafts.note.files[0].file.text(),'draft bytes');await r.W.deleteDraft('qc-overlay:note:new');await delay(20);assert.equal(r.w._qcDrafts.note,undefined);}finally{r.close();}
});
test('offline quick capture offers a manual type and persists the parsed draft',async()=>{
 const f=await fixture({offline:true});try{f.w.qaddOpen();await delay(10);f.type('qadd-in','Записать как задачу');await f.w.qaddGo();await delay(20);assert.equal(f.w.eval('_qaItems')[0].text,'Записать как задачу');assert.equal(f.w.eval('_qaItems')[0].type,'note');assert.equal(f.w._qaNoAi,true);assert.ok(f.W.drafts()['qadd-ov']);}finally{f.close();}
});
test('today blocks can be hidden, reordered, compacted and shared across devices',async()=>{
 const f=await fixture();try{f.w.showTab('today');await f.w.loadToday();await delay(15);await f.W.saveToday({order:['qr','shared'],hidden:['weather','countdown'],compact:true});assert.equal(f.$('cd-box').hidden,true);assert.equal(f.$('today-qr').style.order,'0');assert.ok(f.$('workspace-today').classList.contains('workspace-compact'));const r=await fixture({server:f.server});try{assert.deepEqual(Array.from(r.W.preferences().today.hidden),['weather','countdown']);}finally{r.close();}}finally{f.close();}
});
test('offline today settings stay pending and a version conflict adopts the latest server settings',async()=>{
 const f=await fixture();try{f.w.navigator.onLine=false;await f.W.saveToday({order:[],hidden:['weather'],compact:false});assert.ok(f.saved()['npcore_workspace_v1:507121583:pending-today']);f.server.prefs={ok:true,today:{order:['qr'],hidden:['shared'],compact:true},version:'changed'};f.w.navigator.onLine=true;f.w.dispatchEvent(new f.w.Event('online'));await delay(50);assert.deepEqual(Array.from(f.W.preferences().today.hidden),['shared']);}finally{f.close();}
});
test('foreground sync defers during typing and preserves scroll after it resumes',async()=>{
 const f=await fixture();try{f.w.showTab('shop');await f.w.loadShop();await delay(20);f.$('shop-in').focus();f.type('shop-in','Набираю');f.server.shop.push({id:44,text:'С другого устройства'});f.server.revision='changed';await f.W.sync();assert.equal(f.$('shop-in').value,'Набираю');assert.equal(f.$('shop-44'),null);f.$('shop-in').blur();await f.W.sync();await delay(10);assert.equal(f.$('shop-in').value,'Набираю');assert.ok(f.$('shop-44'));}finally{f.close();}
});
test('typing that begins while refresh waits for HTTP is not overwritten',async()=>{
 const f=await fixture();try{f.w.showTab('shop');await f.w.loadShop();await delay(20);f.server.revision='changed';let resolve;f.server.waitShop=new Promise(r=>resolve=r);const updating=f.W.sync();await delay(10);f.$('shop-in').focus();f.type('shop-in','Начал во время запроса');resolve();await updating;assert.equal(f.$('shop-in').value,'Начал во время запроса');}finally{f.close();}
});
test('passwords and vault fields never enter local drafts or queue',async()=>{
 const f=await fixture();try{f.w.showTab('qa');f.$('qa-list').innerHTML='<input id="secret" type="password"><input id="vault-key"><input id="visible-note">';f.type('secret','do-not-store');f.type('vault-key','also-secret');f.type('visible-note','памятка');const serialized=JSON.stringify(f.W.drafts());assert.ok(!serialized.includes('do-not-store'));assert.ok(!serialized.includes('also-secret'));assert.equal(f.W.canQueue('/api/vault/items',{}),false);assert.equal(f.W.canQueue('/api/countdowns',{id:1}),false);assert.equal(f.W.canQueue('/api/reminders',{kind:'geo'}),false);}finally{f.close();}
});
test('birthday index zero and subscription draft reopen in their own forms',async()=>{
 const f=await fixture();try{f.w.showTab('birthdays');await f.w.loadBirthdays();f.w.editBirthday(0);await delay(15);f.type('bday-name','Моё исправление');f.W.captureAll();f.w.closeBdayModal();await f.W.openDraft('bday-overlay:0');await delay(15);assert.equal(f.$('bday-name').value,'Моё исправление');f.w.closeBdayModal();f.w.subsOpenForm();await delay(15);f.type('subs-f-name','Подписка черновик');f.W.captureAll();f.w.subsCloseForm();await f.W.openDraft('subs-overlay:new');await delay(15);assert.equal(f.$('subs-f-name').value,'Подписка черновик');}finally{f.close();}
});
test('QA and developer tools stay out of initial HTML and are loaded only when needed',async()=>{
 assert.ok(!htmlSource.includes('var ABOUT = {'));assert.ok(!htmlSource.includes('function _pwParse(text)'));assert.ok(htmlSource.includes('/miniapp/devtools.js'));assert.ok(htmlSource.includes('/miniapp/qa-tools.js'));
 const f=await fixture();try{assert.equal(f.w.document.querySelector('script[src="/miniapp/qa-tools.js"]'),null);f.w.loadQA();assert.ok(f.w.document.querySelector('script[src="/miniapp/qa-tools.js"]'));}finally{f.close();}
});

test('new reminder draft restores when reopening the same form',async()=>{
 const f=await fixture();try{f.w.openCreateModal();await delay(10);f.type('rem-text','Позвонить завтра');f.W.captureAll();f.w.closeModal();await delay(10);f.w.openCreateModal();await delay(10);assert.equal(f.$('rem-text').value,'Позвонить завтра');}finally{f.close();}
});
test('a changed server record needs explicit restoration of an old edit draft',async()=>{
 const server=state();server.notes=[{id:8,text:'Старая версия',tags:[],user_id:507121583}];const f=await fixture({server});try{
 f.w.showTab('notes');await f.w.loadNotes();f.w.editNote(8);await delay(10);f.type('qc-text','Мой незаконченный вариант');f.W.captureAll();f.w.qcClose();await delay(10);server.notes[0].text='Сохранено на другом устройстве';await f.W.openDraft('qc-overlay:note:8');await delay(10);
 assert.equal(f.$('qc-text').value,'Сохранено на другом устройстве');const recover=f.$('qc-overlay').querySelector('[data-restore-draft]');assert.ok(recover);recover.click();assert.equal(f.$('qc-text').value,'Мой незаконченный вариант');
 }finally{f.close();}
});
test('a deleted record stays a recoverable draft and never opens as a new record',async()=>{
 const server=state();server.notes=[{id:8,text:'Исходная запись',tags:[],user_id:507121583}];const f=await fixture({server});try{f.w.showTab('notes');await f.w.loadNotes();f.w.editNote(8);await delay(10);f.type('qc-text','Не потерять после удаления');f.W.captureAll();f.w.qcClose();await delay(10);server.notes=[];await f.W.openDraft('qc-overlay:note:8');assert.ok(f.W.drafts()['qc-overlay:note:8']);assert.equal(f.$('qc-overlay').classList.contains('show'),false);assert.equal(server.id,0);assert.ok(f.toasts.some(s=>s.includes('удалена')));}finally{f.close();}
});
test('shared-list add drafts stay with the list they belong to',async()=>{
 const f=await fixture();try{f.w.showTab('shared');f.w.shOpen(21);await delay(15);f.$('sh-add-in').focus();f.type('sh-add-in','Для списка 21');f.W.captureAll();f.w.shOpen(22);await delay(15);assert.equal(f.$('sh-add-in').value,'');f.type('sh-add-in','Для списка 22');f.W.captureAll();f.w.shOpen(21);await delay(15);assert.equal(f.$('sh-add-in').value,'Для списка 21');}finally{f.close();}
});
test('a file-only draft appears in the drafts drawer',async()=>{
 const f=await fixture();try{await f.w.qcOpen('note');await delay(10);f.w._qcQueueFiles([new File(['image bytes'],'image.png',{type:'image/png'})]);await f.W.persistFiles();assert.ok(f.W.drafts()['qc-overlay:note:new']);f.w.qcClose();await f.W.showDrafts();assert.ok(f.$('workspace-sheet').textContent.includes('Продолжить'));}finally{f.close();}
});
test('simultaneous clicks share one creation intent and return independently readable responses',async()=>{
 const f=await fixture();try{const responses=await Promise.all([post(f,'/api/notes',{text:'Одна запись'}),post(f,'/api/notes',{text:'Одна запись'})]);assert.equal((await responses[0].json()).ok,true);assert.equal((await responses[1].json()).ok,true);assert.equal(f.server.notes.length,1);}finally{f.close();}
});
test('unknown results cannot be changed into another operation; known rejection can be corrected atomically',async()=>{
 const f=await fixture();try{f.server.loseReply=true;await post(f,'/api/notes',{text:'Ответ потерян'});const waiting=(await f.W.operations())[0];await assert.rejects(f.W.correctRejected(waiting.id,{text:'Не отправлять второй'}),/Сначала проверить/);assert.equal((await f.W.operations()).length,1);await f.W.flush();assert.equal(f.server.notes.length,1);
 await post(f,'/api/notes',{text:'INVALID'});const invalid=(await f.W.operations())[0];const fixed=await f.W.correctRejected(invalid.id,{text:'Исправление'});assert.notEqual(fixed.token,invalid.token);assert.equal((await f.W.operations()).length,1);await f.W.flush();assert.equal(f.server.notes.length,2);assert.equal((await f.W.operations()).length,0);}finally{f.close();}
});
test('malformed cached preferences do not break boot or original navigation',async()=>{
 const f=await fixture({storage:{'npcore_workspace_v1:507121583:preferences':'{"today":{"order":42,"hidden":"bad","compact":"yes"}}'}});try{assert.deepEqual(f.errors,[]);assert.ok(f.$('workspace-today'));assert.ok(f.w.document.querySelector('.tabs .tab'));}finally{f.close();}
});
test('same-device HTTP cache is separate for accounts and never bypasses rejected authentication',async()=>{
 const server=state();server.notes=[{id:1,text:'Запись первого',user_id:507121583}];const first=await fixture({server});await first.w._cachedJson('/api/notes');const storage=first.saved();first.close();
 const other=await fixture({uid:333,offline:true,storage});try{await assert.rejects(other.w._cachedJson('/api/notes'));}finally{other.close();}
 const reopened=await fixture({storage,server});try{const previous=reopened.w.fetch;reopened.w.fetch=async()=>new Response(JSON.stringify({detail:'expired'}),{status:403});await assert.rejects(reopened.w._cachedJson('/api/notes'),/входа/);reopened.w.fetch=previous;}finally{reopened.close();}
});
test('lazy QA helpers load once and their real parser remains functional',async()=>{
 const f=await fixture();try{const first=f.w._loadQaTools(),second=f.w._loadQaTools();assert.equal(f.w.document.querySelectorAll('script[src="/miniapp/qa-tools.js"]').length,1);f.w.eval(fs.readFileSync(__dirname+'/miniapp_qa_tools.js','utf8'));f.w.document.querySelector('script[src="/miniapp/qa-tools.js"]').dispatchEvent(new f.w.Event('load'));await Promise.all([first,second]);assert.equal(typeof f.w._pwParse,'function');const parsed=f.w._pwParse('Color: red, blue\nSize: S, M');assert.ok(parsed);}finally{f.close();}
});

test('the actual ordinary reminder form queues offline even with null geo fields',async()=>{
 const f=await fixture({offline:true});try{f.w.openCreateModal();await delay(10);f.type('rem-text','Позвонить');f.$('rem-datetime').value=new Date(Date.now()+3600000).toISOString().slice(0,16);await f.w.saveReminder();assert.equal((await f.W.operations()).length,1);assert.equal((await f.W.operations())[0].path,'/api/reminders');assert.equal(f.$('modal-overlay').classList.contains('show'),false);}finally{f.close();}
});
test('own dictionary entry queues offline without expecting a server item in the local acknowledgement',async()=>{
 const f=await fixture();try{f.w.showTab('words');await f.w.loadWords();f.w.wdOwnOpen();await delay(10);f.type('wd-ed-w','слово');f.type('wd-ed-d','Моё определение');f.w.navigator.onLine=false;await f.w.wdOwnSave();assert.equal((await f.W.operations()).length,1);assert.equal(f.$('wd-ed-ov').classList.contains('show'),false);assert.equal(f.toasts.at(-1),'Сохранено на устройстве · ждёт отправки');}finally{f.close();}
});
test('recurring draft restores its fields and selected recurrence mode',async()=>{
 const f=await fixture();try{f.w.openRecurringModal();await delay(10);f.type('rec-text','Пить воду');f.$('rec-kind').value='weekly';f.$('rec-kind').dispatchEvent(new f.w.Event('change',{bubbles:true}));f.$('rec-time').value='12:35';f.W.captureAll();f.w.closeRecurringModal();await delay(10);await f.W.openDraft('rec-overlay');await delay(10);assert.equal(f.$('rec-text').value,'Пить воду');assert.equal(f.$('rec-kind').value,'weekly');assert.equal(f.$('rec-time').value,'12:35');assert.equal(f.$('rec-f-weekly').style.display,'block');}finally{f.close();}
});
test('countdown draft can resume from the drafts drawer and queue a new countdown',async()=>{
 const f=await fixture();try{f.w.showTab('today');await f.w.cdLoad();f.w.cdForm(0);await delay(10);f.type('cd-title','Отпуск');f.$('cd-date').value='2027-01-01';f.W.captureAll();f.w.cdForm(0);await f.W.openDraft('cd-box:new');await delay(10);assert.equal(f.$('cd-title').value,'Отпуск');f.w.navigator.onLine=false;await f.w.cdSave(0);assert.equal((await f.W.operations()).length,1);assert.equal(f.$('cd-title'),null);assert.equal(f.W.drafts()['cd-box:new'],undefined);}finally{f.close();}
});

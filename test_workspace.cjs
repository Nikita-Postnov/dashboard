const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const {File} = require('node:buffer');
globalThis.File ??= File;
const {JSDOM,VirtualConsole} = require('jsdom');
const {IDBFactory} = require('fake-indexeddb');
const moduleSource = fs.readFileSync(__dirname+'/miniapp_workspace.js','utf8');
const recordsSource = fs.readFileSync(__dirname+'/miniapp_records.js','utf8');
const vaultToolsSource = fs.readFileSync(__dirname+'/miniapp_vault_tools.js','utf8');
const financeSource = fs.readFileSync(__dirname+'/miniapp_finance.js','utf8');
const coldScripts=Object.fromEntries(['reference','watch','words','storage-tools','qa-tools'].map(name=>[name,fs.readFileSync(__dirname+'/miniapp_'+name.replaceAll('-','_')+'.js','utf8')]));
const htmlSource = fs.readFileSync(__dirname+'/miniapp.html','utf8');
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
async function waitFor(condition, message, timeout=10000) {
  const deadline=Date.now()+timeout;
  while(!await condition()) {
    if(Date.now()>=deadline)assert.fail(message);
    await delay(10);
  }
}

const defaults = () => ({today:{order:[],hidden:[],compact:false},version:'one',ok:true});
test('details can toggle before the late save helper loads, then persist user changes',async()=>{
  // Use the actual static markup and generated System markup, without the later scripts.
  const tags=[...new Set(htmlSource.match(/<details\b[^>]*\bontoggle="[^"]*"[^>]*>/g))];
  for(const id of ['fx-box','cd-box','since-box','shared-widget','personal-tabs-section']) {
    assert.ok(tags.some(tag=>tag.includes('id="'+id+'"')), 'Missing collapsible section: '+id);
  }
  assert.ok(tags.some(tag=>tag.includes('sys-sec')&&tag.includes('escHtml(id)')));
  assert.ok(!tags.some(tag=>tag.includes('system-tab-help')), 'Old help accordion must not remain');
  assert.ok(tags.some(tag=>/id="shared-widget"/.test(tag)));
  assert.ok(tags.some(tag=>/id="fx-box"/.test(tag)));
  const errors=[],writes=[],fx=[];
  const vc=new VirtualConsole();vc.on('jsdomError',error=>errors.push(error.message));
  const dom=new JSDOM('<!doctype html><body>'+tags.map(tag=>tag+'<summary>Раздел</summary></details>').join(''),{
    url:'https://miniapp.test/miniapp',runScripts:'dangerously',virtualConsole:vc
  });
  const w=dom.window;
  try {
    assert.equal(typeof w._todayDetailsSave,'undefined');
    assert.equal(w.document.getElementById('shared-widget').open,true);
    await delay(20); // Native initial toggle fires before the save helper is available.
    for(const el of w.document.querySelectorAll('details'))el.dispatchEvent(new w.Event('toggle'));
    assert.deepEqual(errors,[]);
    assert.equal(w.localStorage.length,0);
    w.fetch=async(url,opt)=>{writes.push([url,JSON.parse(opt.body)]);return new Response('{}');};
    w.fxLoad=force=>fx.push(force);
    const start=htmlSource.indexOf('window._todayDetailsSave = function');
    const end=htmlSource.indexOf('window._TODAY_DETAILS =',start);
    assert.ok(start>0 && end>start);w.eval(htmlSource.slice(start,end));
    for(const el of w.document.querySelectorAll('details')) {
      const before=writes.length;
      el.open=!el.open;await delay(10);
      assert.equal(w.localStorage.getItem('det_'+el.id),el.open?'1':'0');
      assert.equal(writes.length,before+1);
      assert.deepEqual(writes.at(-1),['/api/ui_prefs/details',{id:el.id,open:el.open}]);
      el.dispatchEvent(new w.Event('toggle'));await delay(5);
      assert.equal(writes.length,before+1); // Restoring the same state does not write again.
    }
    assert.deepEqual(fx,[false,false]);
    assert.deepEqual(errors,[]);
  } finally {w.close();}
});
function state() { return {notes:[],todos:[],shop:[],revision:'one',prefs:defaults(),uiPrefs:{personal:{hidden_tabs:[],rest_seconds:90},details:{}},receipts:new Map(),id:0,requests:[],loseReply:false,status:0,waitShop:null}; }
async function fixture({uid=507121583,db=new IDBFactory(),storage={},server=state(),offline=false,viewport=false,fullStyles=false}={}) {
  const errors = [], toasts=[], pending=new Set(), lifecycle=new AbortController();
  function track(task) { const promise=Promise.resolve(task).finally(()=>pending.delete(promise));pending.add(promise);return promise; }
  const vc = new VirtualConsole(); vc.on('jsdomError',e => errors.push(e.message));
  //НП: Убираем CSS только при ускоренном тестировании.
  const fixtureHtmlSource = process.env.NP_WORKSPACE_FAST === '1' && !fullStyles
    ? htmlSource.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    : htmlSource;
  const html = fixtureHtmlSource.replace(/<script\b[^>]*\bsrc=[^>]*>\s*<\/script>/g,'').replace('</body>','<script>'+recordsSource+'</script><script>'+moduleSource+'</script></body>');
  const dom = new JSDOM(html,{url:'https://miniapp.test/miniapp',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w) {
    const append = w.Node.prototype.appendChild;
    w.Node.prototype.appendChild = function(node) {
      const result = append.call(this,node);
      if(node.tagName==='SCRIPT') {
        const name = node.src.match(/\/miniapp\/([^/?]+)\.js(?:\?|$)/)?.[1];
        const source = name==='vault-tools' ? vaultToolsSource : coldScripts[name];
        if(source){const done=()=>{w.eval(source);node.dispatchEvent(new w.Event('load'));};if(server.coldDelay?.[name]) w.setTimeout(done,server.coldDelay[name]); else w.queueMicrotask(done);}
      }
      return result;
    };
    Object.entries(storage).forEach(([k,v]) => w.localStorage.setItem(k,v));
    w.indexedDB=db; w.structuredClone=structuredClone; w.Response=Response; w.Headers=Headers; w.AbortController=AbortController; w.Blob=Blob; w.File=File; w.FormData=FormData;
    w.URL.createObjectURL=()=> 'blob:test'; w.URL.revokeObjectURL=()=>{};
    w.HTMLCanvasElement.prototype.getContext=()=>({measureText:()=>({width:5}),fillRect(){},clearRect(){},fillText(){},drawImage(){}});
    w.HTMLMediaElement.prototype.pause=function(){};w.HTMLMediaElement.prototype.play=function(){return Promise.resolve();};
    w.scrollTo=()=>{};w.matchMedia=()=>({matches:false,addListener(){},addEventListener(){}});w.confirm=()=>true;
    w.setInterval=()=>1; w.clearInterval=()=>{};
    if(viewport){const vv=new w.EventTarget();vv.height=800;Object.defineProperty(w,'visualViewport',{value:vv});}
    w.Telegram={WebApp:{initData:'signed',initDataUnsafe:{user:{id:uid}},platform:'tdesktop',themeParams:{},colorScheme:'dark',ready(){},expand(){},onEvent(){},offEvent(){},isVersionAtLeast:()=>false,HapticFeedback:{impactOccurred(){},notificationOccurred(){}},BackButton:{show(){},hide(){},onClick(){}}}};
    Object.defineProperty(w.navigator,'onLine',{value:!offline,writable:true});
    const fetchMock=async (input,opt={})=>{
      const url = new URL(typeof input==='string'?input:input.url,'https://miniapp.test'), path=url.pathname;
      server.requests.push([path,opt.method || 'GET']);
      const json=(d,status=200)=>new Response(JSON.stringify(d),{status,headers:{'Content-Type':'application/json',...(status===403?{'X-NPCore-Auth':'reopen'}:{})}});
      if(path.startsWith('/api/storage/')) {
        server.storageRequests ||= [];server.storageRequests.push({url:url.toString(),opt});
        if(server.storageTransport) return server.storageTransport(url,opt,json);
        if(path.endsWith('/quota'))return json({ok:true,connected:server.diskConnected!==false,free_for_upload:1024**4});
        if(path.endsWith('/list'))return json({ok:true,dirs:[],files:[],next_offset:null});
        return json({ok:true});
      }
      if (!w.navigator.onLine && !server.reachable) throw Error('offline');
      if(server.eventTransport && /^(?:\/api\/calendar\/(?:events|plans)\/\d+\/preparation|\/api\/records\/(?:calendar_event|todo)\/\d+\/(?:prepare-link|links)|\/api\/todo_done\/\d+)$/.test(path))return server.eventTransport(path,opt,json);
      if(server.formTransport && opt.method && opt.method!=='GET' && /\/api\/(birthdays|subs|expenses|meters|words|countdowns|reminders)(?:\/|$)/.test(path))return server.formTransport(path,opt,json);
      if (path==='/api/workspace/update') {
        const envelope=JSON.parse(opt.body), item=server.notes.find(n=>envelope.path==='/api/notes/'+n.id);
        if(!item)return json({ok:false,error:'Record missing'},404);
        if(item.text!==envelope.base.text)return json({ok:false,review:true,conflict:true,error:'Changed on other device'},409);
        Object.assign(item,{text:envelope.body.text,tags:envelope.body.tags});
        return json({ok:true});
      }
      if (path==='/api/workspace/create' || path==='/api/workspace/attachments') {
        if (server.workspaceTransport) return server.workspaceTransport(opt,w);
        if (server.status) return json({ok:false,error:'test failure',review:server.status===409},server.status);
        let envelope;
        if (path.endsWith('attachments')) { const record=JSON.parse(opt.body.get('record')); envelope={path:'/api/records/with-attachments',body:record,request_id:record.request_id}; }
        else envelope=JSON.parse(opt.body);
        server.envelopes ||= [];server.envelopes.push(envelope);
        const token=uid+':'+envelope.request_id;
        if (envelope.body.text==='INVALID') return json({ok:false,error:'Invalid text'},422);
        if (!server.receipts.has(token)) { const result={ok:true,id:++server.id};server.receipts.set(token,result);const item={...envelope.body,id:result.id,text:envelope.body.text,tags:envelope.body.tags||[],user_id:uid}; if (envelope.path.includes('/shop')) server.shop.push(item); else if(envelope.path.includes('/todos')) server.todos.push(item);else server.notes.push(item); server.revision='r'+server.id; }
        if (server.loseReply) { server.loseReply=false;throw Error('reply lost after commit'); }
        return json(server.receipts.get(token));
      }
      if(path==='/api/workspace/preferences') {
        // Постнов Никита
        // Позволяем задержать ответ настроек при проверке параллельных запросов.
        if (!opt.method && server.waitWorkspacePrefs) await server.waitWorkspacePrefs;
        if(opt.method==='PUT') { const value=JSON.parse(opt.body);if(value.version!==server.prefs.version)return json({ok:false,current:server.prefs},409); server.prefs={ok:true,today:value.today,version:server.prefs.version+'!'}; }
        return json(server.prefs);
      }
      if(path==='/api/ui_prefs')return json({ok:true,...(server.uiPrefsRead ? await server.uiPrefsRead() : server.uiPrefs)});
      if(path==='/api/ui_prefs/personal') {
        const patch=JSON.parse(opt.body);server.personalWrites ||= [];server.personalWrites.push(patch);
        if(server.personalWrite)await server.personalWrite(patch);
        server.uiPrefs.personal={...server.uiPrefs.personal,...patch};return json({ok:true,personal:server.uiPrefs.personal});
      }
      if(path==='/api/ui_prefs/details') {const patch=JSON.parse(opt.body);server.uiPrefs.details[patch.id]=patch.open;return json({ok:true});}
      if(path==='/api/inbox')return json({ok:true,items:server.notes.filter(n=>n.user_id===uid&&n.tags?.includes('входящие')).map(n=>({id:n.id,text:n.text,inbox_tags:['входящие'],_revision:'a'.repeat(64)}))});
      if(path==='/api/workspace/revision')return json({ok:true,revision:server.revision});
      if(path==='/api/notes'){if(server.failNotesRead)throw Error('reading unavailable');return json(server.notes.filter(n=>n.collection!=='memes'));}
      if(path==='/api/memes')return json(server.memes ? await server.memes() : server.notes.filter(n=>n.collection==='memes'));
      if(path==='/api/memes/online/search') {server.onlineRequests ||= [];server.onlineRequests.push({params:Object.fromEntries(url.searchParams),cache:opt.cache});return json(server.onlineSearch ? await server.onlineSearch(Object.fromEntries(url.searchParams)) : {ok:true,items:server.internetMemes || []});}
      if(path==='/api/memes/online/feed') {
        const params=JSON.parse(opt.body || '{}');
        server.onlineRequests ||= [];server.onlineRequests.push({params,cache:opt.cache,path});
        return json(server.onlineFeed ? await server.onlineFeed(params) : {ok:true,items:server.internetMemes || [],exhausted:true});
      }
      if(path==='/api/memes/online/resolve')return json(server.resolveMeme ? await server.resolveMeme() : {ok:true,url:'https://example.org/meme.mp4',token:'resolved-video'});
      if(path==='/api/memes/online/media') {server.mediaRequests ||= [];server.mediaRequests.push({params:Object.fromEntries(url.searchParams),cache:opt.cache});return server.mediaResponse ? server.mediaResponse() : new Response('media bytes',{headers:{'Content-Type':url.searchParams.has('as_png')?'image/png':server.mediaMime || 'image/png'}});}
      if(path==='/api/search') {
        const q=url.searchParams.get('q');
        return json(server.search ? await server.search(q,Object.fromEntries(url.searchParams)) : {q,notes:[],todos:[],checks:[],reminders:[]});
      }
      if(path==='/api/translator/languages')return json({ok:true,max_length:8000,languages:[{code:'en',label:'Английский',name:'English'},{code:'ru',label:'Русский',name:'Russian'},{code:'ja',label:'Японский',name:'Japanese'}]});
      if(path==='/api/search/meaning') {const body=JSON.parse(opt.body);return json(server.meaning ? await server.meaning(body) : {q:body.q,notes:[],todos:[],checks:[],reminders:[],semantic:true});}
      if(server.managementTransport && (/^\/api\/records\/bulk$/.test(path) || /\/(history|restore)$/.test(path) || /\/subtasks\//.test(path))) return server.managementTransport(path,opt,json,w);
      if(path==='/api/records/link-summary'){if(server.waitSummaryRead)await server.waitSummaryRead;return json({ok:true,items:server.summary || {}});}
      if(path==='/api/records/candidates')return json({ok:true,items:[...server.notes.map(x=>({...x,type:'note'})),...server.todos.map(x=>({...x,type:'todo'}))]});
      if(/^\/api\/records\/(note|todo|reminder)\/\d+/.test(path)) {
        const parts=path.split('/'),type=parts[3],id=Number(parts[4]),items=type==='note'?server.notes:type==='todo'?server.todos:server.reminders || [],item=items.find(x=>x.id===id);
        if(!item)return json({ok:false,detail:'Запись недоступна'},404);
        if(path.endsWith('/prepare-link'))return json({ok:true,key:type+':'+id+':stable'});
        if(path.endsWith('/text'))return json(server.ocr ? await server.ocr(JSON.parse(opt.body)) : {ok:true,text:'Распознанный текст',total_pages:1});
        if(path.endsWith('/links')) {server.linkActions ||= [];if(opt.method && opt.method!=='GET')server.linkActions.push([type,id,opt.method,JSON.parse(opt.body)]);return json({ok:true,items:server.linked || []});}
        return json({ok:true,record:{...item,type}});
      }
      if(path==='/api/recall') {
        const q=JSON.parse(opt.body).q;
        return json(server.recall ? await server.recall(q) : {ok:true,ai:true,answer:'Ответ [1]',sources:[{n:1,id:'note:7',label:'Моя заметка',snippet:'Источник ответа'}]});
      }
      if(/^\/api\/notes\/\d+$/.test(path) && opt.method==='PUT'){const note=server.notes.find(n=>n.id===Number(path.split('/').at(-1)));if(!note)return json({ok:false},404);Object.assign(note,JSON.parse(opt.body));server.revision='edit';return json({ok:true});}
      if(path==='/api/undo' && server.deletedMeme){server.notes.push(server.deletedMeme);server.deletedMeme=null;return json({ok:true,restored:'note'});}
      if(/^\/api\/note\/\d+$/.test(path) && opt.method==='DELETE'){server.deletedMeme=server.notes.find(n=>n.id===Number(path.split('/').at(-1)));server.notes=server.notes.filter(n=>n.id!==Number(path.split('/').at(-1)));server.revision='delete';return json({ok:true});}
      if(path==='/api/todos/order') {
        const body=JSON.parse(opt.body);server.orderWrites ||= [];server.orderWrites.push(body);
        if(server.orderWrite){const failure=await server.orderWrite(body);if(failure)return json({ok:false,error:failure},409);}
        body.ids.forEach((id,index)=>{server.todos.find(t=>t.id===id).position=index;});server.revision='ordered';return json({ok:true});
      }
      if(path==='/api/todos') {
        // Постнов Никита
        // Имитируем задержку ответа при параллельных чтениях.
        if(server.waitTodosRead) await server.waitTodosRead;
        return json(server.todos);
      }
      if(path==='/api/checks')return server.checksTransport ? server.checksTransport(opt,w,json) : json(server.checks || []);
      if(path==='/api/todos/lists')return json(server.todoLists ? await server.todoLists() : ['default']);
      if(path==='/api/shop') { if(server.waitShop) await server.waitShop; return json({ok:true,items:server.shop}); }
      if(path==='/api/reminders')return json({ok:true,items:server.reminders||[]});
      if(path==='/api/birthdays')return json(server.birthdays || [{idx:0,name:'Человек',day:10,month:10}]);
      if(path==='/api/shared')return json({ok:true,lists:[],invites:[]});
      if(/^\/api\/shared\/\d+\/remind-all$/.test(path) && server.sharedBroadcastTransport)return server.sharedBroadcastTransport(path,opt,json);
      if(/^\/api\/shared\/\d+\/reminders(?:\/\d+)?$/.test(path) && server.personalReminderTransport)return server.personalReminderTransport(path,opt,json);
      if(/^\/api\/shared\/\d+\/store-visit$/.test(path)&&server.storeVisitTransport)return server.storeVisitTransport(path,opt,json);
      if(/^\/api\/shared\/\d+$/.test(path))return json(server.sharedDetail ? await server.sharedDetail(path) : {ok:true,id:Number(path.split('/').at(-1)),items:[],members:[],title:'Общий',kind:'shop',role:'owner',rev:1});
      if(path==='/api/system')return json(server.system || {ok:true,services:[],system:{},healthchecks:{},errors:[],ts:'2026-10-10 17:55'});
      if(path==='/api/monitor') {if(opt.method==='POST'){server.monitorWrites ||= [];const body=JSON.parse(opt.body);server.monitorWrites.push(body);server.monitorEnabled=body.enabled;}return json({ok:true,enabled:!!server.monitorEnabled});}
      if(path==='/api/metrics')return json({ok:true,points:server.metrics || []});
      if(path==='/api/users') {if(opt.method==='POST'){server.usersWrites ||= [];server.usersWrites.push(JSON.parse(opt.body));}return json({ok:true,items:server.users || []});}
      if(path==='/api/today')return json({ok:true,reminders:[],todos:server.todos,birthdays:[],date:'2026-10-10'});
      if(path==='/miniapp/version')return json({v:'one'});
      if(path==='/api/fx')return json({ok:true,rates:{USD:80,EUR:90,RUB:1},names:{},date:'2026-10-10'});
      if(path==='/api/countdowns')return json({ok:true,items:[]});
      if(path==='/api/quick_parse'){if(server.quickParse)return json(server.quickParse);throw Error('AI unavailable');}
      if(path==='/api/subs')return json({ok:true,items:[]});
      if(path==='/api/expenses')return json({ok:true,days:[],categories:[],total:0});
      if(path==='/api/meters')return json({ok:true,meters:[]});
      return json({ok:true,items:[],notes:[],todos:[],order:[],blocks:[],lists:[],channels:[],kind:'sport'});
    };
    // НП: Тестовый XMLHttpRequest использует тот же сервер, что и fetch.
    w.XMLHttpRequest = class {
      constructor() {
        this.upload = {};
        this.headers = {};
        this.status = 0;
        this.responseText = '';
        this.aborted = false;
      }
      open(method,url) {
        this.method = method;
        this.url = url;
      }
      setRequestHeader(name,value) {
        this.headers[name] = value;
      }
      send(body) {
        Promise.resolve().then(() =>
          fetchMock(this.url,{
            method:this.method,
            headers:this.headers,
            body
          })
        ).then(async response => {
          if(this.aborted)return;
          this.upload.onload?.();
          this.status = response.status;
          this.responseText = await response.text();
          if(!this.aborted)this.onload?.();
        }).catch(() => {
          if(!this.aborted)this.onerror?.();
        });
      }
      abort() {
        this.aborted = true;
        this.onabort?.();
      }
    };
    w.fetch=(...args)=>track(new Promise((resolve,reject)=>{
      const abort=()=>reject(new w.DOMException('Test window closed','AbortError'));
      if(lifecycle.signal.aborted){abort();return;}
      lifecycle.signal.addEventListener('abort',abort,{once:true});
      Promise.resolve(fetchMock(...args)).then(value=>{
        lifecycle.signal.removeEventListener('abort',abort);resolve(value);
      },error=>{lifecycle.signal.removeEventListener('abort',abort);reject(error);});
    }));
  }});
  const w=dom.window;
  for(const name of Object.getOwnPropertyNames(w)) {
    const value=Object.getOwnPropertyDescriptor(w,name)?.value;
    if(typeof value==='function' && value.constructor?.name==='AsyncFunction')w[name]=function(...args){return track(value.apply(this,args));};
  }
  const workspaceSync=w.NPWorkspace.sync;
  w.NPWorkspace.sync=(...args)=>track(workspaceSync(...args));
  await delay(50);w.toast=s=>toasts.push(s);await delay(20);
  // Tests interact with a loaded app, after IndexedDB restoration and initial sync.
  await w.NPWorkspace.ready;
  await waitFor(()=>pending.size===0 && !w.NPWorkspace.isWriting() && !w.NPWorkspace.isRefreshing(),'Initial workspace sync did not finish');
  const $=id=>w.document.getElementById(id);
  const saved=()=>Object.fromEntries(Array.from({length:w.localStorage.length},(_,i)=>{const k=w.localStorage.key(i);return[k,w.localStorage.getItem(k)];}));
  const type=(id,text)=>{$(id).value=text;$(id).dispatchEvent(new w.Event('input',{bubbles:true}));};
  let closed=false;
  const close=async()=>{
    if(closed)return;closed=true;
    const closingTasks=Promise.allSettled([...pending]);
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    lifecycle.abort();
    w.document.querySelectorAll('script[src]').forEach(script=>script.dispatchEvent(new w.Event('error')));
    try {
      await waitFor(async()=>{
        await w.NPWorkspace.operations();
        return pending.size===0 && !w.NPWorkspace.isWriting() && !w.NPWorkspace.isRefreshing();
      },'Background work did not finish before closing the test window');
      await closingTasks;
      await new Promise(resolve=>setImmediate(resolve));
    } finally {dom.window.close();}
  };
  return {w,W:w.NPWorkspace,$,type,saved,errors,toasts,server,db,close};
}
const post=(f,path,body)=>f.w.fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
async function idleShopBeforeRemoteChange(f) {
  const active=f.w.document.activeElement;
  if (active?.matches?.('input,textarea,select')) active.blur();
  // Establish the revision baseline after automatic tab loading has settled.
  await f.W.sync();
  await waitFor(
    () => !f.W.isWriting() && !f.W.isRefreshing(),
    'Shop fixture did not become idle before the remote change', 20000
  );
}

test('all-participant reminder uses signed fetch after confirmation without creating a local draft or operation',async()=>{
 const server=state(),requests=[];
 server.sharedBroadcastTransport=(path,opt,json)=>{requests.push({path,body:JSON.parse(opt.body),auth:new Headers(opt.headers).get('X-Telegram-Init-Data')});return json({ok:true,recipients:2,changed:true});};
 const f=await fixture({server});try{
  f.w.shRemindAll(42);f.W.captureAll();assert.equal(requests.length,0);assert.equal(Object.keys(f.W.drafts()).length,0);
  const send=[...f.$('records-sheet').querySelectorAll('button')].find(b=>b.textContent==='Отправить всем');send.click();
  for(let i=0;i<100 && f.$('records-sheet');i++)await delay(10);
  assert.equal(requests.length,1);assert.equal(requests[0].auth,'signed');assert.equal(requests[0].path,'/api/shared/42/remind-all');
  assert.deepEqual(Object.keys(requests[0].body),['request_id']);assert.equal((await f.W.operations()).length,0);
  assert.equal(Object.keys(f.W.drafts()).length,0);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('personal shared-reminder form uses signed fetch, keeps focus and creates no phantom draft or offline operation',async()=>{
 const server=state(),requests=[];let reminders=[];
 server.personalReminderTransport=(path,opt,json)=>{
  requests.push({path,method:opt.method,auth:new Headers(opt.headers).get('X-Telegram-Init-Data'),body:opt.body && JSON.parse(opt.body)});
  if(opt.method==='GET')return json({ok:true,title:'Покупки',items:[{id:7,text:'Хлеб'}],reminders});
  if(opt.method==='POST'){const body=JSON.parse(opt.body);reminders=[{...body,id:9,status:'scheduled'}];return json({ok:true,id:9,status:'scheduled'});}
  reminders=[];return json({ok:true,changed:true});
 };
 const f=await fixture({server});try{
  await f.W.ready;f.w.shPersonalReminders(42);
  assert.equal(f.w.document.activeElement,f.$('sh-reminder-text'));
  await delay(20);f.type('sh-reminder-text','Проверить покупки');f.W.captureAll();
  assert.equal(Object.keys(f.W.drafts()).length,0);assert.equal((await f.W.operations()).length,0);
  const save=[...f.$('records-sheet').querySelectorAll('button')].find(b=>b.textContent==='Сохранить напоминание');save.click();
  for(let i=0;i<100 && save.disabled;i++)await delay(10);
  assert.equal(requests.filter(r=>r.method==='POST').length,1);assert.ok(requests.every(r=>r.auth==='signed'));
  assert.equal(f.$('sh-reminder-text').value,'');assert.match(f.$('records-sheet').textContent,/Проверить покупки/);
  f.W.captureAll();assert.equal(Object.keys(f.W.drafts()).length,0);assert.equal((await f.W.operations()).length,0);
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('Ozon price settings and pairing codes alone never create drafts',async()=>{
 const f=await fixture();try{
  await f.W.ready;
  f.$('watch-list').innerHTML='<input id="wt-url"><input id="wt-cond"><select id="wt-kind"><option value="regular">Обычная</option><option value="card">С картой</option></select><input id="wt-browser-secret" type="password" readonly>';
  f.w.showTab('watch');await delay(20);
  // Rebuild the fields after the tab loader, then exercise the actual workspace capture rules.
  f.$('watch-list').innerHTML='<input id="wt-url"><input id="wt-cond"><select id="wt-kind"><option value="card">С картой</option></select><input id="wt-browser-secret" type="password" readonly>';
  f.$('wt-browser-secret').value='private-one-time-code';f.W.captureAll();
  assert.equal(f.W.drafts()['watch-list'],undefined);
  f.type('wt-url','https://www.ozon.ru/product/1658345589/');f.W.captureAll();
  const draft=f.W.drafts()['watch-list'];assert.ok(draft);
  assert.equal(draft.fields['wt-url'],'https://www.ozon.ru/product/1658345589/');
  assert.equal(draft.fields['wt-kind'],'card');assert.equal(draft.fields['wt-browser-secret'],undefined);
  assert.doesNotMatch(JSON.stringify(f.saved()),/private-one-time-code/);
 }finally{await f.close();}
});

const trainingCheck=name=>({name,kind:'sport',done:0,total:1,items:[{t:'Приседания x3',d:false}]});
function stallChecks(f) {
 const real=f.w.setTimeout;
 f.w.setTimeout=(callback,ms,...args)=>real(callback,ms===20000?15:ms,...args);
 f.server.checksTransport=opt=>new Promise((resolve,reject)=>{
   assert.ok(opt.signal,'checks fetch must have an abort signal');
   opt.signal.addEventListener('abort',()=>{f.server.checksAborted=true;reject(new f.w.DOMException('Timed out','AbortError'));},{once:true});
 });
}
test('training and ordinary checklists load separately, including empty lists',async()=>{
 const f=await fixture();try {
  f.server.checks=[trainingCheck('Зал'),{...trainingCheck('Дела'),kind:'general'}];
  await f.w.loadChecks('sport','checks-list');await f.w.loadChecks('general','checks2-list');
  assert.match(f.$('checks-list').textContent,/Зал/);assert.doesNotMatch(f.$('checks-list').textContent,/Дела/);
  assert.match(f.$('checks2-list').textContent,/Дела/);assert.doesNotMatch(f.$('checks2-list').textContent,/Зал/);
  f.server.checks=[];await f.w.loadChecks('sport','checks-list');assert.match(f.$('checks-list').textContent,/Чек-листов нет/);
  assert.equal(f.$('checks-list').querySelector('.loading'),null);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('a hung training request is aborted and leaves a finished error state',async()=>{
 const f=await fixture();try {
  stallChecks(f);await f.w.loadChecks('sport','checks-list');
  assert.equal(f.server.checksAborted,true);
  assert.equal(f.$('checks-list').querySelector('.loading'),null);
  //НП: При тайм-ауте допустим кеш пустого списка с офлайн-индикатором.
  const message=f.$('checks-list').textContent;
  if(!/Ошибка загрузки/.test(message)){
    assert.match(message,/Чек-листов нет/);
    assert.ok(f.$('offline-bar'),'Cached list must show the offline indicator');
  }
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('a training timeout restores saved checklists and keeps their approach counters',async()=>{
 const f=await fixture();try {
  f.server.checks=[trainingCheck('Моя тренировка')];f.w._repsSet('Моя тренировка','Приседания x3',2);
  await f.w.loadChecks('sport','checks-list');stallChecks(f);await f.w.loadChecks('sport','checks-list');
  assert.equal(f.server.checksAborted,true);
  assert.match(f.$('checks-list').textContent,/Моя тренировка/);assert.match(f.$('checks-list').textContent,/\[2\/3\]/);
  assert.equal(f.$('checks-list').querySelector('.loading'),null);assert.ok(f.$('offline-bar'));
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('offline checklist banner survives unrelated successful reads and clears on recovery',async()=>{
 const f=await fixture();try{
  f.server.checks=[trainingCheck('Моя тренировка')];
  await f.w.loadChecks('sport','checks-list');
  stallChecks(f);
  await f.w.loadChecks('sport','checks-list');
  assert.equal(f.server.checksAborted,true);
  assert.match(f.$('checks-list').textContent,/Моя тренировка/);
  assert.ok(f.$('offline-bar'),'cached checklist needs the offline banner');
  await f.W.readJson('/api/notes');
  assert.ok(f.$('offline-bar'),'a successful notes request must not hide a cached checklist');
  f.server.checksTransport=null;
  await f.w.loadChecks('sport','checks-list');
  assert.equal(f.$('offline-bar'),null,'fresh checklist data clears the offline banner');
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('training timeout also covers a stalled response body, not just the headers',async()=>{
 const f=await fixture();try {
  const real=f.w.setTimeout;f.w.setTimeout=(callback,ms,...args)=>real(callback,ms===20000?15:ms,...args);
  f.server.checksTransport=opt=>new Response(new ReadableStream({start(controller){
    opt.signal.addEventListener('abort',()=>{f.server.checksBodyAborted=true;controller.error(new f.w.DOMException('Timed out','AbortError'));},{once:true});
  }}),{headers:{'Content-Type':'application/json'}});
  await f.w.loadChecks('sport','checks-list');assert.equal(f.server.checksBodyAborted,true);
  assert.equal(f.$('checks-list').querySelector('.loading'),null);
  const message=f.$('checks-list').textContent;
  if(!/Ошибка загрузки/.test(message)){
    // The initial synchronization may already have cached an empty checklist.
    // On a stalled body, offline fallback is valid only with an explicit warning.
    assert.match(message,/Чек-листов нет/);
    assert.ok(f.$('offline-bar'),'a stalled response must not silently use cached data');
  }
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('training loading finishes on malformed responses and recovers on the next request',async()=>{
 for(const outcome of ['network','html','server']) {
  const f=await fixture();try {
   await f.W.ready; for(let i=0;i<100 && f.W.isRefreshing();i++) await delay(10);
   f.server.checksTransport=()=>{if(outcome==='network')throw Error('Network failure');return new Response(outcome==='html'?'<html>Proxy error</html>':'{}',{status:502});};
   await f.w.loadChecks('sport','checks-list');assert.equal(f.$('checks-list').querySelector('.loading'),null);
   const message=f.$('checks-list').textContent;
   if(!/Ошибка загрузки/.test(message)){
     // The cached empty list is a valid fallback on an offline read.
     assert.match(message,/Чек-листов нет/);
     assert.ok(f.$('offline-bar'),'cached response must show its offline indicator');
   }
   f.server.checksTransport=null;f.server.checks=[trainingCheck('После повтора')];await f.w.loadChecks('sport','checks-list');
   assert.match(f.$('checks-list').textContent,/После повтора/);assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
 }
});

test('QR in quick input and both Today scanners previews data without any automatic parse or save',async()=>{
 for(const route of ['quick','camera','gallery']) {
  const f=await fixture();
  try {
   const text='<img src=x onerror="window.qrExecuted=true">\njavascript:alert(1)';
   let accept;
   if(route==='quick'){f.w.qrScan=callback=>accept=callback;f.w.qaddOpen();f.w.qaddQr();}
   else if(route==='camera'){f.w._qrOk=()=>true;f.w._qrCamera=callback=>accept=callback;f.w.todayQr();}
   else{f.w.qrPickImage=callback=>accept=callback;f.w.todayQrGallery();}
   const before=f.server.requests.length;const refresh=f.w.loadNotes();accept(text);await refresh;await delay(20);
   assert.equal(f.$('qadd-in').value,text);assert.equal(f.$('qadd-go').textContent,'Разобрать');
   assert.equal(f.$('qadd-items').querySelector('img'),null);assert.equal(f.w.qrExecuted,undefined);
   const changes=f.server.requests.slice(before).filter(([path,method])=>path==='/api/quick_parse'||(path==='/api/notes'||path==='/api/workspace/create')&&method!=='GET');
   assert.deepEqual(changes,[]); // Background GET /api/notes is a read, never an automatic save.
   assert.equal(f.W.drafts()['qadd-ov'].fields['qadd-in'],text);
   f.w.qaddClose();f.w.qaddOpen();assert.equal(f.$('qadd-in').value,text);
   await f.w.qaddGo();assert.equal(f.server.requests.filter(([path])=>path==='/api/quick_parse').length,1);
   assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
 }
});

test('Today QR restores a closed text draft before appending and preserves parsed draft changes',async()=>{
 const f=await fixture();
 try{
  f.w.qaddOpen();f.type('qadd-in','Моя заметка\nс продолжением');f.W.captureAll();f.w.qaddClose();
  f.$('qadd-in').value='';f.w._todayQrDone('https://example.test/full/url');
  assert.equal(f.$('qadd-in').value,'Моя заметка\nс продолжением\nhttps://example.test/full/url');
  f.w._qaItems=[{type:'note',text:'Правил разобранную запись'}];
  f.w._qaRender();f.W.captureAll();f.w.qaddClose();
  f.w._todayQrDone('Ещё один QR');
  assert.equal(f.w._qaItems[0].text,'Правил разобранную запись');
  assert.equal(f.$('qadd-in').value,'Моя заметка\nс продолжением\nhttps://example.test/full/url');
  assert.equal(f.server.requests.filter(([path])=>path==='/api/quick_parse').length,0);
 }finally{await f.close();}
});

test('Disk storage is optional, remembers its backend and creates no service draft',async()=>{
 const f=await fixture({storage:{'npcore.storage.backend':'yandex'}});
 try {
  f.server.diskConnected=false;f.w.showTab('storage');await waitFor(()=>f.$('storage-list').textContent.includes('ещё не подключён'),'disk module loaded');
  assert.match(f.$('storage-list').textContent,/ещё не подключён/);
  assert.equal(f.server.storageRequests.filter(r=>new URL(r.url).pathname.endsWith('/list')).length,0);
  f.w._storageSetBackend('server');await delay(20);
  assert.match(f.$('storage-list').textContent,/Свободно/);
  assert.equal(f.saved()['npcore.storage.backend'],'server');
  f.W.captureAll();assert.equal(Object.keys(f.W.drafts()).length,0);
  assert.deepEqual(f.errors,[]);
 } finally {await f.close();}
});

test('a late storage list cannot overwrite the selected backend; Disk pages retain their path',async()=>{
 const f=await fixture();let release,entered;
 const started=new Promise(r=>entered=r);
 const pending=new Promise(r=>release=r);
 try {
  f.server.storageTransport=async(url,opt,json)=>{
   if(url.pathname.endsWith('/quota'))return json({ok:true,connected:true,free_for_upload:99});
   if(url.pathname==='/api/storage/list'){entered();await pending;return json({dirs:[],files:[{name:'old-server',rel:'old',preview:'text',size:1}]});}
   return json({dirs:[],files:[{name:'disk-file',rel:'disk-file',preview:'text',size:1}],next_offset:url.searchParams.get('offset')==='100'?null:100});
  };
  f.w.showTab('storage');const old=waitFor(()=>f.server.storageRequests?.some(r=>new URL(r.url).pathname.endsWith('/list')),'storage list request');await started;
  f.w._storageSetBackend('yandex');await delay(20);
  assert.match(f.$('storage-list').textContent,/disk-file/);
  release();await old;await delay(20);
  assert.doesNotMatch(f.$('storage-list').textContent,/old-server/);
  f.w._storageGo('Фото & архив');await delay(20);
  f.w._storagePage(100);await delay(20);
  const req=new URL(f.server.storageRequests.at(-1).url);
  assert.equal(req.pathname,'/api/storage/yandex/list');
  assert.equal(req.searchParams.get('path'),'Фото & архив');assert.equal(req.searchParams.get('offset'),'100');
  assert.match(f.$('storage-list').textContent,/Назад/);
  f.w._storageSetBackend('server');await delay(20);
  f.w._storageSetBackend('yandex');await delay(20);
  assert.equal(new URL(f.server.storageRequests.at(-1).url).searchParams.get('path'),'Фото & архив');
 } finally {release?.();await f.close();}
});

test('multiple uploads keep their original backend and folder while navigation changes',async()=>{
 const f=await fixture();let release,entered;
 const started=new Promise(r=>entered=r),pending=new Promise(r=>release=r),uploads=[];
 try {
  f.server.storageTransport=async(url,opt,json)=>{
   if(url.pathname.endsWith('/quota'))return json({ok:true,connected:true,free_for_upload:99});
   if(url.pathname.endsWith('/list'))return json({dirs:[],files:[],next_offset:null});
   if(url.pathname.endsWith('/upload')){
    uploads.push({url,filename:opt.body.get('file').name});
    if(uploads.length===1){entered();await pending;}
    return json({ok:true,name:opt.body.get('file').name});
   }
   return json({ok:true});
  };
  f.w.showTab('storage');await waitFor(()=>typeof f.w._storageSetBackend==='function','storage module loaded');
  f.w._storageSetBackend('yandex');f.w._storageGo('Фото');await delay(20);
  const files=[new File(['a'],'a.txt'),new File(['b'],'b.txt')];
  const sending=f.w._storageUpload(files);await started;
  await f.w._storageUpload(files);assert.equal(uploads.length,1);
  f.w._storageSetBackend('server');f.w._storageGo('Другие');await delay(20);
  release();await sending;await delay(20);
  assert.equal(uploads.length,2);
  for(const request of uploads){assert.equal(request.url.pathname,'/api/storage/yandex/upload');assert.equal(request.url.searchParams.get('path'),'Фото');}
  assert.match(f.$('storage-list').textContent,/Другие/);
  assert.equal(f.$('storage-list').querySelector('button[disabled]'),null);
  f.W.captureAll();assert.equal(Object.keys(f.W.drafts()).length,0);
 }finally{release?.();await f.close();}
});

test('storage preview download retains its backend and stale text cannot replace a new preview',async()=>{
 const f=await fixture();let release;
 const pending=new Promise(r=>release=r),downloads=[];
 try {
  f.server.storageTransport=async(url,opt,json)=>{
   if(url.pathname.endsWith('/raw')){await pending;return new Response('old preview');}
   if(url.pathname.endsWith('/quota'))return json({ok:true,connected:true,free_for_upload:99});
   return json({dirs:[],files:[],next_offset:null});
  };
  f.w.Telegram.WebApp.downloadFile=value=>downloads.push(value);
  f.w.showTab('storage');await waitFor(()=>typeof f.w._storageSetBackend==='function','storage module loaded');
  f.w._storageSetBackend('yandex');await delay(20);
  f.w._storagePreview('old.txt','old.txt','text');
  f.w._storageSetBackend('server');await delay(20);
  f.$('storage-preview-dl').onclick();
  assert.equal(new URL(downloads[0].url,'https://miniapp.test').pathname,'/api/storage/yandex/raw');
  f.w._storagePreview('new.png','new.png','image');release();await delay(20);
  assert.equal(f.$('storage-preview-body').querySelector('img').getAttribute('src').split('?')[0],'/api/storage/raw');
  assert.doesNotMatch(f.$('storage-preview-body').textContent,/old preview/);
  f.w._storageClosePreview();assert.equal(f.$('storage-preview-body').textContent,'');
 }finally{release?.();await f.close();}
});

test('storage gives a readable error when the reverse proxy rejects a large upload with HTML',async()=>{
 const f=await fixture();
 try {
  f.server.storageTransport=async(url,opt,json)=>{
   if(url.pathname.endsWith('/quota'))return json({ok:true,connected:true,free_for_upload:99});
   if(url.pathname.endsWith('/list'))return json({dirs:[],files:[],next_offset:null});
   return new Response('<html>too large</html>',{status:413});
  };
  f.w.showTab('storage');await waitFor(()=>typeof f.w._storageUpload==='function','storage module loaded');
  await f.w._storageUpload([new File(['a'],'a.txt')]);
  assert.ok(f.toasts.some(t=>t.includes('лимит загрузки сервера')));
  await delay(20);assert.equal(f.$('storage-list').querySelector('button[disabled]'),null);
 }finally{await f.close();}
});

test('My Today screen saves from a separate full-width final button below the compact option',async()=>{
 const f=await fixture();
 try{
  f.W.showToday();const box=f.$('workspace-sheet').querySelector('.workspace-sheet-box');
  const compact=box.querySelector('.workspace-compact-toggle'),save=box.querySelector('.workspace-today-save');
  assert.equal(save.previousElementSibling,compact);assert.equal(box.lastElementChild,save);
  const expense=box.querySelector('.workspace-week-expenses-toggle');assert.equal(compact.previousElementSibling,expense);expense.querySelector('input').click();
  assert.equal(f.w.getComputedStyle(save).display,'block');assert.equal(f.w.getComputedStyle(save).width,'100%');
  assert.equal(f.w.getComputedStyle(compact).display,'flex');
  const rows=box.querySelectorAll('.workspace-row');const first=rows[0].textContent;
  rows[0].querySelector('input').click();rows[0].querySelectorAll('button')[1].click();
  compact.querySelector('input').click();await save.onclick();
  assert.equal(f.$('workspace-sheet'),null);assert.equal(f.W.preferences().today.compact,true);assert.equal(f.W.preferences().today.hide_week_expenses,true);
  assert.equal(f.W.preferences().today.hidden.filter(id=>!id.startsWith('separator')).length,1);
  f.W.showToday();const updated=f.$('workspace-sheet');
  assert.equal(updated.querySelectorAll('.workspace-row')[1].textContent,first);
  assert.equal(updated.querySelectorAll('.workspace-row')[1].querySelector('input').checked,false);
  assert.equal(updated.querySelector('.workspace-compact-toggle input').checked,true);assert.equal(updated.querySelector('.workspace-week-expenses-toggle input').checked,true);
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('contextual Shared help opens the central guide for owners and guests',async()=>{
 for(const uid of [507121583,333]) {
  const f=await fixture({uid});
  try {
   const help=f.$('shared-help');assert.equal(help.style.display,'none');
   f.w.showTab('shared');await delay(20);assert.equal(help.style.display,'');
   await f.w.loadShared();await f.w.loadShared();assert.equal(f.$('shared-help'),help);
   help.click();await waitFor(()=>f.w.document.querySelector('[data-help-article="shared"]'),'Shared guide did not open');
   assert.equal(f.w.document.body.dataset.npView,'help');assert.match(f.$('np-help-results').textContent,/Я в магазине/);
   assert.equal(help.style.display,'none');f.W.captureAll();assert.equal(Object.keys(f.W.drafts()).length,0);
   f.w.showTab('shared');await delay(20);assert.equal(help.style.display,'');
  } finally {await f.close();}
 }
});

test('shared help survives list navigation, input refresh and a failed request without taking input focus',async()=>{
 const f=await fixture();
 try {
  f.w.showTab('shared');await delay(20);const help=f.$('shared-help');
  await f.w.shOpen(42);
  await waitFor(()=>f.$('sh-add-in'),'Shared list input was not rendered');
  f.$('sh-add-in').focus();f.type('sh-add-in','Мой незаконченный пункт');
  await f.w._shLoadList(true);await delay(10);
  assert.equal(f.$('shared-help'),help);
  assert.equal(f.$('sh-add-in').value,'Мой незаконченный пункт');
  assert.equal(f.w.document.activeElement,f.$('sh-add-in'));
  f.$('sh-add-in').blur();f.w.shBack();await delay(20);
  f.w.fetch=async()=>{throw Error('offline');};await f.w.loadShared();
  assert.equal(f.$('shared-help'),help);assert.equal(help.style.display,'');
 } finally {await f.close();}
});

test('unified search has one query, legacy navigation and one entry in saved tab order',async()=>{
 const f=await fixture({storage:{tab_order_v1:JSON.stringify(['notes','recall','shop','search','today'])}});
 try {
  f.w.showTab('recall');await delay(20);
  assert.equal(f.w.document.querySelector('.tab[data-tab="recall"]'),null);
  assert.equal(f.w.document.querySelectorAll('.tab[data-tab="search"]').length,1);
  assert.equal(f.w.document.querySelector('.tab.active').dataset.tab,'search');
  assert.equal(f.w.document.querySelectorAll('#search-list textarea#rc-in').length,1);
  assert.equal(f.$('search-btn').textContent,'Найти записи');assert.equal(f.$('rc-btn').textContent,'Спросить ИИ');
  const tabs=Array.from(f.w.document.querySelectorAll('.tabs .tab'),el=>el.dataset.tab);
  assert.ok(tabs.indexOf('search')<tabs.indexOf('shop'));
  f.w.showTab('help');await waitFor(()=>f.w.document.querySelector('[data-help-id="search"]'),'Search guide not shown');
  assert.equal(f.w.document.querySelector('[data-help-id="recall"]'),null);
  f.w.document.querySelector('[data-help-id="search"]').click();assert.match(f.$('np-help-results').textContent,/Спросить ИИ/);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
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
 }finally{await f.close();}
});
test('a late search reply cannot overwrite a newer query',async()=>{
 const server=state();let release;
 server.search=q=>q==='старое'?new Promise(resolve=>{release=()=>resolve({q,notes:[{id:1,text:'старый результат'}],todos:[],checks:[],reminders:[]});}):Promise.resolve({q,notes:[{id:2,text:'новый результат'}],todos:[],checks:[],reminders:[]});
 const f=await fixture({server});try{
  f.w.showTab('search');f.type('rc-in','старое');const pending=f.w.doSearch();await delay(10);
  f.type('rc-in','новое');await f.w.doSearch();release();await pending;
  assert.match(f.$('search-results').textContent,/новый результат/);assert.doesNotMatch(f.$('search-results').textContent,/старый результат/);
 }finally{await f.close();}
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
 }finally{await f.close();}
});
test('AI fallback and failures preserve query and allow retry',async()=>{
 const server=state();server.recall=async()=>({ok:false,error:'Бот недоступен'});
 const f=await fixture({server});try{
  f.w.showTab('search');f.type('rc-in','подписки');await f.w.rcAsk();
  assert.match(f.$('rc-feed').textContent,/Бот недоступен/);assert.equal(f.$('rc-in').value,'подписки');assert.equal(f.$('rc-btn').disabled,false);
  server.recall=async()=>({ok:true,ai:false,answer:'Найдено\nДлинный список',sources:[{n:1,id:'sub:1',label:'Подписка',snippet:'Истекает завтра'}]});
  await f.w.rcAsk();assert.match(f.$('rc-feed').textContent,/Истекает завтра/);assert.ok(f.$('rc-feed').querySelector('.rc-a.noai'));
 }finally{await f.close();}
});
test('legacy question drafts restore in unified search, reopen from drawer and stay account-isolated',async()=>{
 const storage={'npcore_workspace_v1:507121583:drafts':JSON.stringify({'recall-list':{root:'recall-list',fields:{'rc-in':'Мой старый вопрос'},baseline:{'rc-in':''},updated:1}})};
 const f=await fixture({storage});f.w.showTab('search');assert.equal(f.$('rc-in').value,'Мой старый вопрос','restores immediately on tab opening');
 f.type('rc-in','Продолжить вопрос');f.w.showTab('today');f.w.showTab('search');
 assert.equal(f.$('rc-in').value,'Продолжить вопрос','tab switching retains the edited draft');
 const saved=f.saved();await f.close();
 const other=await fixture({uid:333,storage:saved});other.w.showTab('search');await delay(20);assert.equal(other.$('rc-in').value,'');await other.close();
 const reopened=await fixture({storage:saved});try{
  await reopened.W.openDraft('recall-list');await delay(20);assert.equal(reopened.$('rc-in').value,'Продолжить вопрос');assert.equal(reopened.w.document.querySelector('.tab.active').dataset.tab,'search');
  reopened.type('rc-in','');assert.equal(reopened.W.drafts()['recall-list'],undefined);
 }finally{await reopened.close();}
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
 }finally{await f.close();}
});

test('switching tabs does not rewrite the style of an already hidden section',async()=>{
 const f=await fixture();try{
  f.w.showTab('notes');await delay(20);
  const hidden=f.$('search-list'),changes=[];
  assert.equal(hidden.style.display,'none');
  const watch=new f.w.MutationObserver(records=>changes.push(...records));
  watch.observe(hidden,{attributes:true,attributeFilter:['style']});
  try{
   f.w.showTab('todos');await delay(20);
   assert.equal(f.$('notes-list').style.display,'none');
   assert.equal(f.$('todos-list').style.display,'');
   assert.equal(changes.length,0,'unrelated hidden tabs should not be mutated');
  }finally{watch.disconnect();}
 }finally{await f.close();}
});
test('full application boots with original tabs and no favorite-tab settings',async()=>{
 const f=await fixture();try {assert.deepEqual(f.errors,[]);assert.ok(f.w.document.querySelectorAll('.tabs .tab').length>20);assert.ok(f.$('workspace-drafts'));assert.ok(f.$('workspace-today-settings'));assert.equal(f.w.document.querySelector('[data-favorite-tab]'),null);assert.equal(f.W.preferences().favorites,undefined);}finally{await f.close();}
});
test('note draft survives reopening and is isolated from another account',async()=>{
 const f=await fixture();await f.w.qcOpen('note');await delay(15);f.type('qc-text','Записать важное');f.w.qcClose();const storage=f.saved();await f.close();
 const other=await fixture({uid:333,storage});await other.w.qcOpen('note');await delay(20);assert.equal(other.$('qc-text').value,'');await other.close();
 const restored=await fixture({storage});try{await restored.w.qcOpen('note');await delay(20);assert.equal(restored.$('qc-text').value,'Записать важное');}finally{await restored.close();}
});
test('offline creation is durable, sends after reopening, and has no null shop card',async()=>{
 const f=await fixture({offline:true});f.w.showTab('shop');await f.w.loadShop();await delay(10);
 // Offline GET has no previous snapshot; build the standard add form.
 f.$('shop-list').innerHTML='<input id="shop-in">';f.type('shop-in','Купить молоко');await f.w.shopAdd();
 assert.equal((await f.W.operations()).length,1);assert.equal(f.$('shop-null'),null);assert.equal(f.$('shop-in').value,'');const storage=f.saved(),db=f.db,server=f.server;await f.close();
 const r=await fixture({storage,db,server});try{await r.W.flush();await waitFor(async()=>(await r.W.operations()).length===0,'Reopened offline queue did not finish');assert.equal((await r.W.operations()).length,0);assert.equal(server.shop.length,1);}finally{await r.close();}
});
test('lost reply creates one record when the same operation is retried',async()=>{
 const f=await fixture();try{f.server.loseReply=true;const r=await post(f,'/api/notes',{text:'Не дублировать'});assert.equal(r.status,202);assert.equal(f.server.notes.length,1);assert.equal((await f.W.operations()).length,1);await f.W.flush();assert.equal(f.server.notes.length,1);assert.equal((await f.W.operations()).length,0);}finally{await f.close();}
});
test('server validation remains an error and uncertain server failure is queued',async()=>{
 const f=await fixture();try{const invalid=await post(f,'/api/notes',{text:'INVALID'});assert.equal(invalid.status,422);assert.equal((await f.W.operations())[0].state,'error');f.server.status=503;const uncertain=await post(f,'/api/notes',{text:'Проверить отправку'});assert.equal(uncertain.status,202);assert.ok((await f.W.operations()).some(x=>x.state==='waiting'));}finally{await f.close();}
});
test('expired authentication keeps one operation and retries after reopening',async()=>{
 const f=await fixture();f.server.status=403;assert.equal((await post(f,'/api/notes',{text:'Не терять'})).status,202);assert.equal((await f.W.operations())[0].state,'auth');const db=f.db,server=f.server,storage=f.saved();await f.close();server.status=0;
 const r=await fixture({db,server,storage});try{await r.W.flush();assert.equal(server.notes.length,1);assert.equal((await r.W.operations()).length,0);}finally{await r.close();}
});
test('storage failure rejects before transmitting and preserves the field',async()=>{
 const f=await fixture();try{f.w.showTab('shop');await f.w.loadShop();f.type('shop-in','Не потерять');const before=f.server.requests.length;f.w.indexedDB={open(){throw Error('storage unavailable');}};
 // This fresh fixture already opened a DB; deny the real transaction commit instead.
 const db=await new Promise((resolve,reject)=>{const r=f.db.open('npcore_workspace_v1');r.onsuccess=()=>resolve(r.result);r.onerror=reject;});
 const prototype=Object.getPrototypeOf(db),original=prototype.transaction;prototype.transaction=function(){throw Error('quota');};
 try{await f.w.shopAdd();assert.equal(f.$('shop-in').value,'Не потерять');assert.equal(f.server.requests.slice(before).filter(x=>x[0]==='/api/workspace/create').length,0);}finally{prototype.transaction=original;db.close();}
 }finally{await f.close();}
});
test('file bytes and original request ID survive a durable offline queue',async()=>{
 const f=await fixture({offline:true});try{const fd=new f.w.FormData();fd.append('record',JSON.stringify({type:'note',text:'',request_id:'files-original-0001'}));fd.append('files',new File(['exact bytes'],'a.txt',{type:'text/plain'}));const r=await f.w.fetch('/api/records/with-attachments',{method:'POST',body:fd});assert.equal(r.status,202);const op=(await f.W.operations())[0];assert.equal(op.token,'files-original-0001');assert.equal(await op.files[0].file.text(),'exact bytes');f.w.navigator.onLine=true;await f.W.flush();assert.equal(f.server.notes.length,1);}finally{await f.close();}
});
test('draft attachments survive reopening and deleting removes persisted files',async()=>{
 const f=await fixture();await f.w.qcOpen('note');await delay(10);f.type('qc-text','Файл');f.w._qcQueueFiles([new File(['draft bytes'],'a.txt',{type:'text/plain'})]);await f.W.persistFiles();const db=f.db,storage=f.saved();await f.close();
 const r=await fixture({db,storage});try{await r.w.qcOpen('note');await delay(20);assert.equal(await r.w._qcDrafts.note.files[0].file.text(),'draft bytes');await r.W.deleteDraft('qc-overlay:note:new');await delay(20);assert.equal(r.w._qcDrafts.note,undefined);}finally{await r.close();}
});
test('offline quick capture offers a manual type and persists the parsed draft',async()=>{
 const f=await fixture({offline:true});try{f.w.qaddOpen();await delay(10);f.type('qadd-in','Записать как задачу');await f.w.qaddGo();await delay(20);assert.equal(f.w.eval('_qaItems')[0].text,'Записать как задачу');assert.equal(f.w.eval('_qaItems')[0].type,'note');assert.equal(f.w._qaNoAi,true);assert.ok(f.W.drafts()['qadd-ov']);}finally{await f.close();}
});
test('today blocks can be hidden, reordered, compacted and shared across devices',async()=>{
 const f=await fixture();try{
   f.w.showTab('today');await f.w.loadToday();await delay(15);
   const week=f.$('workspace-today').querySelector('[data-workspace-block="week_overview"]');
   assert.ok(week);assert.ok(!week.hidden);
   f.W.showToday();
   const sheet=f.$('workspace-sheet');
   assert.ok(sheet.textContent.includes('Моя неделя'));
   assert.ok(sheet.textContent.includes('Скрыть расходы в «Моя неделя»'));
   sheet.remove();
   await f.W.saveToday({order:['qr','week_overview','shared'],hidden:['weather','countdown','week_overview'],compact:true,hide_week_expenses:true});
   assert.equal(f.$('cd-box').hidden,true);assert.equal(f.$('today-qr').style.order,'0');
   assert.equal(week.style.order,'1');assert.equal(week.hidden,true);
   assert.ok(f.$('workspace-today').classList.contains('workspace-compact'));
   const r=await fixture({server:f.server});try{
    assert.deepEqual(Array.from(r.W.preferences().today.hidden),['weather','countdown','week_overview']);
    assert.equal(r.W.preferences().today.hide_week_expenses,true);
   }finally{await r.close();}
 }finally{await f.close();}
});
test('unchanged workspace preferences skip redundant storage and DOM updates',async()=>{
 const f=await fixture();
 try {
  await f.W.sync();
  const original=f.w.Storage.prototype.setItem;
  let writes=0;
  f.w.Storage.prototype.setItem=function(key,value){if(key==='npcore_workspace_v1:507121583:preferences')writes++;return original.call(this,key,value);};
  try {
   await f.W.sync();await f.W.sync();
   assert.equal(writes,0,'unchanged settings must not rewrite local storage');
   f.server.prefs={ok:true,today:{order:['shared'],hidden:['weather'],compact:true},version:'two'};
   await f.W.sync();
   assert.equal(writes,1,'changed settings must persist once');
   assert.equal(f.W.preferences().today.compact,true);
   assert.equal(f.$('workspace-today').classList.contains('workspace-compact'),true);
   assert.equal(f.$('workspace-today').querySelector('[data-workspace-block="weather"]')?.hidden,true);
  }finally{f.w.Storage.prototype.setItem=original;}
 }finally{await f.close();}
});
test('offline today settings stay pending and a version conflict adopts the latest server settings',async()=>{
 const f=await fixture();try{f.w.navigator.onLine=false;await f.W.saveToday({order:[],hidden:['weather'],compact:false});assert.ok(f.saved()['npcore_workspace_v1:507121583:pending-today']);f.server.prefs={ok:true,today:{order:['qr'],hidden:['shared'],compact:true},version:'changed'};f.w.navigator.onLine=true;f.w.dispatchEvent(new f.w.Event('online'));await waitFor(()=>f.W.preferences().today.hidden.includes('shared'),'Latest Today preferences did not load');assert.deepEqual(Array.from(f.W.preferences().today.hidden),['shared']);}finally{await f.close();}
});
test('shop refresh retains input and unchanged cards while patching changed purchases',async()=>{
 const server=state();
 server.shop=[
  {id:1,text:'Молоко',done:false},
  {id:2,text:'Хлеб',done:false}
 ];
 const f=await fixture({server});
 try {
  f.w.showTab('shop');
  await f.w.loadShop();
  const input=f.$('shop-in');
  const first=f.$('shop-1');
  const second=f.$('shop-2');
  input.focus();
  f.type('shop-in','Купить яблоки');
  input.setSelectionRange(3,7);

  await f.w.loadShop();
  assert.equal(f.$('shop-in'),input);
  assert.equal(f.$('shop-1'),first);
  assert.equal(f.$('shop-2'),second);
  assert.equal(input.value,'Купить яблоки');
  assert.equal(f.w.document.activeElement,input);
  assert.equal(input.selectionStart,3);
  assert.equal(input.selectionEnd,7);

  server.shop[1]={id:2,text:'Ржаной хлеб',done:true};
  server.shop.push({id:3,text:'Яблоки',done:false});
  await f.w.loadShop();
  assert.equal(f.$('shop-1'),first);
  assert.equal(f.$('shop-2'),second);
  assert.equal(f.$('shop-2').querySelector('.shop-text').textContent,'Ржаной хлеб');
  assert.ok(f.$('shop-2').classList.contains('done'));
  assert.ok(f.$('shop-3'));
  assert.equal(f.$('shop-in'),input);

  server.shop=server.shop.filter(x=>x.id!==1);
  await f.w.loadShop();
  assert.equal(f.$('shop-1'),null);
  assert.equal(f.$('shop-2'),second);
  assert.equal(f.$('shop-in'),input);
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('notes refresh preserves unchanged cards and updates edited notes',async()=>{
 const server=state();
 server.notes=[
  {id:1,text:'Первая заметка',tags:[]},
  {id:2,text:'Вторая заметка',tags:[]}
 ];
 const f=await fixture({server});
 try {
  f.w.showTab('notes');
  await f.w.loadNotes();
  const first=f.$('note-1');
  const second=f.$('note-2');
  assert.ok(first);
  assert.ok(second);

  await f.w.loadNotes();
  assert.equal(f.$('note-1'),first);
  assert.equal(f.$('note-2'),second);

  server.notes[1]={id:2,text:'Вторая изменена',tags:[]};
  await f.w.loadNotes();
  assert.equal(f.$('note-1'),first);
  assert.equal(f.$('note-2').textContent.includes('Вторая изменена'),true);

  server.notes=server.notes.filter(n=>n.id!==1);
  await f.w.loadNotes();
  assert.equal(f.$('note-1'),null);
  assert.ok(f.$('note-2'));
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('todos refresh retains unchanged cards and updates changed tasks',async()=>{
 const server=state();
 server.todos=[
  {id:1,text:'Первая задача',list:'default',done:false},
  {id:2,text:'Вторая задача',list:'default',done:false}
 ];
 const f=await fixture({server});
 try {
  f.w.showTab('todos');
  await f.w.loadTodos();
  const first=f.$('todo-1');
  const second=f.$('todo-2');
  assert.ok(first);
  assert.ok(second);

  await f.w.loadTodos();
  assert.equal(f.$('todo-1'),first);
  assert.equal(f.$('todo-2'),second);

  server.todos[1]={...server.todos[1],text:'Обновлённая задача'};
  await f.w.loadTodos();
  assert.equal(f.$('todo-1'),first);
  assert.match(f.$('todo-2').textContent,/Обновлённая задача/);

  server.todos.push({
    id:3,text:'Третья задача',list:'default',done:false
  });
  await f.w.loadTodos();
  assert.equal(f.$('todo-1'),first);
  assert.ok(f.$('todo-3'));

  server.todos=server.todos.filter(t=>t.id!==1);
  await f.w.loadTodos();
  assert.equal(f.$('todo-1'),null);
  assert.ok(f.$('todo-2'));
  assert.ok(f.$('todo-3'));
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('background read-cache writes do not block foreground refresh',async()=>{
  const f=await fixture();
  const {IDBObjectStore}=require('fake-indexeddb');
  const original=IDBObjectStore.prototype.put;
  let inspected=0;
  try {
    await idleShopBeforeRemoteChange(f);
    IDBObjectStore.prototype.put=function(value,...args) {
      if (value?.kind === 'read-cache') {
        inspected++;
        assert.equal(f.W.isWriting(),false,
          'Persisting a background read-cache entry must not block view synchronization');
      }
      return original.call(this,value,...args);
    };
    await f.W.readJson('/api/shop');
    assert.ok(inspected>0,'Read cache must persist at least one entry');
  } finally {
    IDBObjectStore.prototype.put=original;
    await f.close();
  }
});
test('read-only IndexedDB operations do not flag foreground edits',async()=>{
  const f=await fixture();
  try {
    const loading=f.W.operations();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(f.W.isWriting(),false,
      'A read-only IndexedDB transaction must not block a remote refresh');
    await loading;
    assert.deepEqual(f.errors,[]);
  } finally { await f.close(); }
});
test('foreground sync defers during typing and preserves scroll after it resumes',async()=>{
 const f=await fixture();
 try {
  f.w.showTab('shop');
  await f.w.loadShop();
  f.$('shop-in').focus();
  f.type('shop-in','Набираю');
  f.server.shop.push({id:44,text:'С другого устройства'});
  f.server.revision='changed';
  await f.W.sync();
  assert.equal(f.$('shop-in').value,'Набираю');
  assert.equal(f.$('shop-44'),null,'Remote purchase must not replace an active editor');
  f.$('shop-in').blur();
  await f.W.sync();
  await waitFor(
   () => !!f.$('shop-44'),
   'Deferred shop refresh did not finish after blur; active=' +
     f.w.document.activeElement?.id +
     ', writing=' + f.W.isWriting() +
     ', refreshing=' + f.W.isRefreshing() +
     ', shopReads=' + f.server.requests.filter(([path]) => path === '/api/shop').length,
   12000
  );
  assert.equal(f.$('shop-in').value,'Набираю');
  assert.deepEqual(f.errors,[]);
 } finally { await f.close(); }
});
test('overlapping foreground sync requests wait for the current remote refresh',async()=>{
  const f=await fixture();
  let resume;
  try {
    f.w.showTab('shop');
    await f.w.loadShop();
    await idleShopBeforeRemoteChange(f);
    f.server.shop.push({id:319,text:'Изменение из другого окна'});
    f.server.revision='concurrent-sync';
    f.server.waitShop=new Promise(resolve=>{resume=resolve;});
    const before=f.server.requests.length;
    const first=f.W.sync();
    await waitFor(()=>f.server.requests.slice(before).some(([path])=>path==='/api/shop'),
      'Current refresh should start before another caller joins');
    let secondFinished=false;
    const second=f.W.sync().then(()=>{secondFinished=true;});
    await delay(20);
    assert.equal(secondFinished,false,'another caller must wait for the in-progress refresh');
    resume();resume=null;
    await Promise.all([first,second]);
    assert.ok(f.$('shop-319'),
      'the latest remote item must be visible when all callers finish' +
      '; active=' + f.w.document.activeElement?.id +
      '; writing=' + f.W.isWriting() +
      '; refreshing=' + f.W.isRefreshing() +
      '; shopReads=' + f.server.requests.filter(([path]) => path === '/api/shop').length +
      '; requests=' + JSON.stringify(f.server.requests.slice(-10)) +
      '; html=' + f.$('shop-list')?.innerHTML.slice(0,350));
    assert.deepEqual(f.errors,[]);
  }finally{if(resume)resume();await f.close();}
});
test('background refresh preserves a newer scroll position chosen while waiting for HTTP',async()=>{
 const f=await fixture();
 let resume;
 try{
  f.w.showTab('shop');await f.w.loadShop();
  await idleShopBeforeRemoteChange(f);
  // Force a stale foreground restore to remain queued until the next sync.
  const frames=[],realFrame=f.w.requestAnimationFrame;
  f.w._keepScroll('shop-list');
  const stale=f.w.document.createElement('span');
  f.w.requestAnimationFrame=callback=>{frames.push(callback);return frames.length;};
  f.$('shop-list').append(stale);
  await Promise.resolve();
  f.w.requestAnimationFrame=realFrame;
  assert.ok(frames.length,'foreground restore must have a queued frame');
  assert.equal(typeof f.w._npActiveScrollCleanup,'function');
  let y=180;const jumps=[];
  Object.defineProperty(f.w,'scrollY',{configurable:true,get:()=>y});
  f.w.scrollTo=(x,next)=>{jumps.push(next);y=next;};
  f.server.shop.push({id:211,text:'Изменение другого участника'});
  f.server.revision='scroll-remote-change';
  f.server.waitShop=new Promise(resolve=>{resume=resolve;});
  const since=f.server.requests.length;
  const refreshing=f.W.sync();
  assert.equal(f.w._npActiveScrollCleanup,undefined,'cancel before revision request completes');
  frames.forEach(callback=>callback());
  assert.deepEqual(jumps,[],'stale foreground callback cannot jump during preflight');
  assert.equal(y,180);
  await waitFor(()=>f.server.requests.slice(since).some(([path])=>path==='/api/shop'),'Shop refresh did not start; active='+f.w.document.activeElement?.id+'; writing='+f.W.isWriting()+'; refreshing='+f.W.isRefreshing()+'; requests='+JSON.stringify(f.server.requests.slice(-8)));
  y=650;
  f.w.dispatchEvent(new f.w.WheelEvent('wheel',{deltaY:470,bubbles:true}));
  resume();resume=null;
  await refreshing;
  assert.equal(y,650,'background update must not jump to the position captured earlier');
  assert.ok(f.$('shop-211'),'fresh remote item must still be rendered');
  assert.deepEqual(jumps,[],'user scrolling should not trigger window.scrollTo');
 }finally{if(resume)resume();await f.close();}
});
test('background refresh corrects a passive layout shift without user scrolling',async()=>{
 const f=await fixture();
 let resume;
 try{
  f.w.showTab('shop');await f.w.loadShop();
  await idleShopBeforeRemoteChange(f);
  let y=240;const jumps=[];
  Object.defineProperty(f.w,'scrollY',{configurable:true,get:()=>y});
  f.w.scrollTo=(x,next)=>{jumps.push(next);y=next;};
  f.server.shop.push({id:212,text:'Ещё одна покупка'});
  f.server.revision='layout-remote-change';
  f.server.waitShop=new Promise(resolve=>{resume=resolve;});
  const since=f.server.requests.length;
  const refreshing=f.W.sync();
  await waitFor(()=>f.server.requests.slice(since).some(([path])=>path==='/api/shop'),'Shop refresh did not start');
  y=295;
  resume();resume=null;
  await refreshing;
  assert.equal(y,240,'layout shift without user action should restore the previous scroll');
  assert.deepEqual(jumps,[240]);
  assert.ok(f.$('shop-212'));
 }finally{if(resume)resume();await f.close();}
});
test('conflicted offline edit remains visible in cached list while awaiting review',async()=>{
 const server=state();server.notes=[{id:1,text:'Исходная',tags:[]}];
 const f=await fixture({server});try{
  await f.W.readJson('/api/notes');
  f.w.navigator.onLine=false;
  const response=await f.w.fetch('/api/notes/1',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'Моя правка',tags:[],expected_text:'Исходная',expected_tags:[]})});
  assert.equal(response.status,202);
  server.notes[0].text='Изменение с другого устройства';
  f.w.navigator.onLine=true;
  await f.W.flush();
  const ops=await f.W.operations();
  assert.equal(ops.length,1);
  assert.equal(ops[0].state,'review');
  const visible=await f.W.readJson('/api/notes');
  assert.equal(visible[0].text,'Моя правка');
  assert.equal(visible[0].pending_sync,true);
  assert.equal(visible[0].pending_review,true);
  assert.equal(server.notes[0].text,'Изменение с другого устройства');
 }finally{await f.close();}
});
test('typing that begins while refresh waits for HTTP is not overwritten',async()=>{
 const f=await fixture();try{f.w.showTab('shop');await f.w.loadShop();await delay(20);f.server.revision='changed';let resolve;f.server.waitShop=new Promise(r=>resolve=r);const updating=f.W.sync();await delay(10);f.$('shop-in').focus();f.type('shop-in','Начал во время запроса');resolve();await updating;assert.equal(f.$('shop-in').value,'Начал во время запроса');}finally{await f.close();}
});
test('passwords and vault fields never enter local drafts or queue',async()=>{
 const f=await fixture();try{f.w.showTab('qa');f.$('qa-list').innerHTML='<input id="secret" type="password"><input id="vault-key"><input id="visible-note">';f.type('secret','do-not-store');f.type('vault-key','also-secret');f.type('visible-note','памятка');const serialized=JSON.stringify(f.W.drafts());assert.ok(!serialized.includes('do-not-store'));assert.ok(!serialized.includes('also-secret'));assert.equal(f.W.canQueue('/api/vault/items',{}),false);assert.equal(f.W.canQueue('/api/countdowns',{id:1}),false);assert.equal(f.W.canQueue('/api/reminders',{kind:'geo'}),false);}finally{await f.close();}
});
test('просмотр дня рождения не создаёт черновик при автоматическом снимке',async()=>{
  const f=await fixture();
  try {
    f.w.showTab('birthdays');
    await f.w.loadBirthdays();
    f.w.editBirthday(0);
    await delay(15);
    f.W.captureAll();
    assert.equal(f.W.drafts()['bday-overlay:0'],undefined,'Просмотр без правок не создаёт черновик');
    f.$('bday-day').value='11';
    f.W.captureAll();
    assert.equal(f.W.drafts()['bday-overlay:0'],undefined,'Фоновое изменение формы без события ввода не создаёт черновик');
    f.type('bday-name','Моя правка дня рождения');
    assert.equal(f.W.drafts()['bday-overlay:0']?.fields['bday-name'],'Моя правка дня рождения','Ввод пользователя сохраняется');
    f.w.closeBdayModal();
    f.W.captureAll();
    assert.ok(f.W.drafts()['bday-overlay:0'],'Незавершённый пользовательский черновик не теряется');
    assert.deepEqual(f.errors,[]);
  } finally { await f.close(); }
});
test('birthday index zero and subscription draft reopen in their own forms',async()=>{
 const f=await fixture();try{f.w.showTab('birthdays');await f.w.loadBirthdays();f.w.editBirthday(0);await delay(15);f.type('bday-name','Моё исправление');f.W.captureAll();f.w.closeBdayModal();await f.W.openDraft('bday-overlay:0');await delay(15);assert.equal(f.$('bday-name').value,'Моё исправление');f.w.closeBdayModal();f.w.subsOpenForm();await delay(15);f.type('subs-f-name','Подписка черновик');f.W.captureAll();f.w.subsCloseForm();await f.W.openDraft('subs-overlay:new');await delay(15);assert.equal(f.$('subs-f-name').value,'Подписка черновик');}finally{await f.close();}
});
test('empty form defaults never become drafts after change events or reopening',async()=>{
 const f=await fixture();try{
  f.w.subsOpenForm();f.type('subs-f-rb','2');f.$('subs-f-cur').value='USD';f.$('subs-f-cur').dispatchEvent(new f.w.Event('change',{bubbles:true}));
  f.W.captureAll();assert.equal(f.W.drafts()['subs-overlay:new'],undefined);f.w.subsCloseForm();
  f.w.openCreateModal();f.type('rem-geo-radius','200');f.W.captureAll();assert.equal(f.W.drafts()['modal-overlay:new'],undefined);f.w.closeModal();
  await f.w.qcOpen('todo');f.$('qc-list').dispatchEvent(new f.w.Event('change',{bubbles:true}));f.W.captureAll();assert.equal(f.W.drafts()['qc-overlay:todo:new'],undefined);f.w.qcClose();
  for(let i=0;i<3;i++){f.w.subsOpenForm();f.W.captureAll();f.w.subsCloseForm();await f.W.showDrafts();assert.equal(Object.keys(f.W.drafts()).length,0);f.$('workspace-sheet').remove();}
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('clearing the last content removes drafts even when dates and settings remain',async()=>{
 const f=await fixture();try{
  f.w.subsOpenForm();f.type('subs-f-name','Проверка');assert.ok(f.W.drafts()['subs-overlay:new']);f.type('subs-f-name','  ');assert.equal(f.W.drafts()['subs-overlay:new'],undefined);f.w.subsCloseForm();
  f.w.openCreateModal();f.type('rem-text','Напомнить');assert.ok(f.W.drafts()['modal-overlay:new']);f.type('rem-text','');assert.equal(f.W.drafts()['modal-overlay:new'],undefined);f.w.closeModal();
  f.w.openRecurringModal();f.type('rec-text','Повтор');assert.ok(f.W.drafts()['rec-overlay']);f.type('rec-text','');assert.equal(f.W.drafts()['rec-overlay'],undefined);f.w.closeRecurringModal();
  await f.w.qcOpen('todo');f.type('qc-text','Задача');assert.ok(f.W.drafts()['qc-overlay:todo:new']);f.type('qc-text','');assert.equal(f.W.drafts()['qc-overlay:todo:new'],undefined);
  f.W.captureAll();assert.equal(Object.keys(f.W.drafts()).length,0);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('legacy settings-only drafts are cleaned without deleting numeric text, amounts or edit work',async()=>{
 const key='npcore_workspace_v1:507121583:drafts';
 const storage={[key]:JSON.stringify({
  'subs-overlay:new':{root:'subs-overlay',fields:{'subs-f-rb':'2'},updated:1},
  'modal-overlay:new':{root:'modal-overlay',fields:{'rem-text':'','rem-time':'12:00','rem-geo-radius':'200'},updated:1},
  'qc-overlay:todo:new':{root:'qc-overlay',fields:{'qc-text':'','qc-list':'default','qc-priority':'normal'},updated:1},
  'qc-overlay:note:new':{root:'qc-overlay',fields:{'qc-text':'2'},updated:1},
  'exp-overlay:new':{root:'exp-overlay',fields:{'exp-f-amount':'2'},updated:1},
  'qc-overlay:note:8':{root:'qc-overlay',fields:{'qc-text':''},baseline:{'qc-text':'Удалить текст'},updated:1},
  'qa-list':{root:'qa-list',fields:{'ec-type':'number','td-cat':'number'},updated:1}
 })};
 const f=await fixture({storage});try{
  await f.W.ready;const all=f.W.drafts();assert.deepEqual(Object.keys(all).sort(),['exp-overlay:new','qc-overlay:note:8','qc-overlay:note:new']);
  assert.equal(all['qc-overlay:note:new'].fields['qc-text'],'2');assert.equal(all['exp-overlay:new'].fields['exp-f-amount'],'2');
  assert.equal(JSON.parse(f.w.localStorage.getItem(key))['subs-overlay:new'],undefined);await f.W.showDrafts();f.$('workspace-sheet').remove();
  f.w.subsOpenForm();f.W.captureAll();assert.equal(f.W.drafts()['subs-overlay:new'],undefined);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('only content appears in draft previews while companion settings still restore',async()=>{
 const f=await fixture();try{
  f.w.subsOpenForm();f.type('subs-f-name','Моя подписка');f.type('subs-f-amount','399');f.type('subs-f-rb','2');f.w.subsCloseForm();await f.W.showDrafts();
  assert.equal(f.$('workspace-sheet').querySelector('.workspace-card p').textContent,'Моя подписка · 399');
  await f.W.openDraft('subs-overlay:new');assert.equal(f.$('subs-f-rb').value,'2');assert.equal(f.$('subs-f-name').value,'Моя подписка');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('legacy list settings and untouched edit snapshots are removed before any tab opens',async()=>{
 const key='npcore_workspace_v1:507121583:drafts';
 const storage={[key]:JSON.stringify({
  'subs-list':{root:'subs-list',fields:{'subs-f-rb':'2'},updated:1},
  'subs-overlay:17':{root:'subs-overlay',fields:{'subs-f-rb':'2'},updated:1},
  'subs-overlay:18':{root:'subs-overlay',fields:{'subs-f-name':'Подписка','subs-f-rb':'2'},baseline:{'subs-f-name':'Подписка','subs-f-rb':'2'},updated:1},
  'todos-list':{root:'todos-list',fields:{'todos-autoclean-days':'30'},updated:1},
  'watch-list':{root:'watch-list',fields:{'wt-int':'2'},updated:1},
  'shared-list:21':{root:'shared-list',fields:{'sh-new-kind':'todo'},updated:1},
  'checks-list':{root:'checks-list',fields:{'remind-dt-0':'2026-12-01T12:00'},updated:1},
  'gpt-list':{root:'gpt-list',fields:{'gpt-model':'model-id'},updated:1}
 })};
 const f=await fixture({storage});try{
  await f.W.ready;assert.deepEqual(Object.keys(f.W.drafts()),[]);
  assert.deepEqual(JSON.parse(f.w.localStorage.getItem(key)),{});
  for(let i=0;i<3;i++){f.w.showTab('shared');await f.w.loadShared();await f.W.showDrafts();assert.equal(f.$('workspace-sheet').querySelectorAll('.workspace-card').length,0);f.$('workspace-sheet').remove();}
  f.w.showTab('todos');await f.w.loadTodos();f.$('todos-autoclean-days').value='2';f.$('todos-autoclean-days').dispatchEvent(new f.w.Event('change',{bubbles:true}));await delay(50);
  f.W.captureAll();assert.deepEqual(Object.keys(f.W.drafts()),[]);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('settings cleanup preserves numeric content and explicit edits including emptied text',async()=>{
 const key='npcore_workspace_v1:507121583:drafts';
 const retained={
  'subs-list':{root:'subs-list',fields:{'subs-quick-in':'2','subs-f-rb':'2'},updated:1},
  'shared-list:21':{root:'shared-list',fields:{'sh-add-in':'2'},updated:1},
  'qc-overlay:note:new':{root:'qc-overlay',fields:{'qc-text':'2'},updated:1},
  'subs-overlay:new':{root:'subs-overlay',fields:{'subs-f-amount':'2'},updated:1},
  'modal-overlay:7':{root:'modal-overlay',fields:{'rem-text':''},baseline:{'rem-text':'Удалить текст'},updated:1},
  'subs-overlay:8':{root:'subs-overlay',fields:{'subs-f-rb':'2'},baseline:{'subs-f-rb':'1'},updated:1},
  'qc-overlay:todo:9':{root:'qc-overlay',fields:{'qc-text':'Задача','qc-priority':'high'},baseline:{'qc-text':'Задача','qc-priority':'normal'},updated:1},
  'qc-overlay:todo:10':{root:'qc-overlay',fields:{'qc-text':'Задача','qc-deadline':'2026-12-01T12:00'},baseline:{'qc-text':'Задача'},updated:1},
  'qc-overlay:note:11':{root:'qc-overlay',fields:{'qc-text':'Новый текст'},baseline:{},updated:1},
  'notes-list':{root:'notes-list',fields:{'legacy-note-text':'2'},updated:1}
 };
 const f=await fixture({storage:{[key]:JSON.stringify(retained)}});try{
  await f.W.ready;assert.deepEqual(Object.keys(f.W.drafts()).sort(),Object.keys(retained).sort());
  for(const [id,draft] of Object.entries(retained))assert.deepEqual(JSON.parse(JSON.stringify(f.W.drafts()[id].fields)),draft.fields);
  await f.W.showDrafts();assert.equal(f.$('workspace-sheet').querySelectorAll('.workspace-card').length,Object.keys(retained).length);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('returning an edit to its original fields clears the draft but deadline-only work survives',async()=>{
 const server=state();server.todos=[{id:7,text:'Моя задача',list:'default',priority:'normal'}];const f=await fixture({server});try{
  f.w.showTab('todos');await f.w.loadTodos();await f.w.editTodo(7);f.type('qc-deadline','2026-12-01T12:00');assert.ok(f.W.drafts()['qc-overlay:todo:7']);
  f.type('qc-deadline','');assert.equal(f.W.drafts()['qc-overlay:todo:7'],undefined);f.type('qc-text','');assert.ok(f.W.drafts()['qc-overlay:todo:7']);
  f.type('qc-text','Моя задача');assert.equal(f.W.drafts()['qc-overlay:todo:7'],undefined);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('a file-only meme draft survives startup cleanup and is removed after its last attachment',async()=>{
 const f=await fixture();await f.w.qcOpen('meme');f.w._qcQueueFiles([new File(['meme bytes'],'meme.png',{type:'image/png'})]);await f.W.persistFiles();const storage=f.saved(),db=f.db;await f.close();
 const r=await fixture({storage,db});try{
  await r.W.ready;assert.ok(r.W.drafts()['qc-overlay:meme:new']);await r.W.openDraft('qc-overlay:meme:new');
  assert.equal(await r.w._qcDrafts.meme.files[0].file.text(),'meme bytes');r.w._qcRemoveDraftFile(r.w._qcDrafts.meme.files[0].key);await r.W.persistFiles();
  assert.equal(r.W.drafts()['qc-overlay:meme:new'],undefined);assert.deepEqual(r.errors,[]);
 }finally{await r.close();}
});
test('real numeric input and task planning survive while tool selectors alone do not create drafts',async()=>{
 const f=await fixture();try{
  await f.w.qcOpen('note');f.type('qc-text','2');assert.equal(f.W.drafts()['qc-overlay:note:new'].fields['qc-text'],'2');f.w.qcClose();
  f.w.subsOpenForm();f.type('subs-f-amount','2');assert.equal(f.W.drafts()['subs-overlay:new'].fields['subs-f-amount'],'2');f.w.subsCloseForm();
  await f.w.qcOpen('todo');f.type('qc-deadline','2026-12-01T12:00');assert.ok(f.W.drafts()['qc-overlay:todo:new']);f.type('qc-deadline','');assert.equal(f.W.drafts()['qc-overlay:todo:new'],undefined);f.w.qcClose();
  f.w.showTab('qa');f.$('qa-list').innerHTML='<select id="ec-type"><option>number</option><option>string</option></select><input id="ec-min">';
  f.$('ec-type').value='string';f.$('ec-type').dispatchEvent(new f.w.Event('change',{bubbles:true}));assert.equal(f.W.drafts()['qa-list'],undefined);
  f.type('ec-min','2');assert.equal(f.W.drafts()['qa-list'].fields['ec-min'],'2');f.type('ec-min','');assert.equal(f.W.drafts()['qa-list'],undefined);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('opening the draft drawer cannot overwrite an edit waiting for explicit restoration',async()=>{
 const server=state();server.notes=[{id:8,text:'Исходный текст',tags:[],user_id:507121583}];const f=await fixture({server});try{
  f.w.showTab('notes');await f.w.loadNotes();await f.w.editNote(8);f.type('qc-text','Мой незаконченный вариант');f.w.qcClose();await delay(10);
  server.notes[0].text='Новая версия с другого устройства';await f.W.openDraft('qc-overlay:note:8');f.W.captureAll();await f.W.showDrafts();
  assert.equal(f.$('qc-text').value,'Новая версия с другого устройства');assert.equal(f.W.drafts()['qc-overlay:note:8'].fields['qc-text'],'Мой незаконченный вариант');
  f.$('workspace-sheet').remove();f.$('qc-overlay').querySelector('[data-restore-draft]').click();assert.equal(f.$('qc-text').value,'Мой незаконченный вариант');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('QA and developer tools stay out of initial HTML and are loaded only when needed',async()=>{
 assert.ok(!htmlSource.includes('var ABOUT = {'));assert.ok(!htmlSource.includes('function _pwParse(text)'));assert.ok(htmlSource.includes('/miniapp/devtools.js'));assert.ok(coldScripts.reference.includes('/miniapp/qa-tools.js'));
 const f=await fixture();try{assert.equal(f.w.document.querySelector('script[src="/miniapp/qa-tools.js"]'),null);f.w.showTab('qa');await waitFor(()=>f.w.document.querySelector('script[src="/miniapp/qa-tools.js"]'),'QA tools loaded on demand');}finally{await f.close();}
});

test('new reminder draft restores when reopening the same form',async()=>{
 const f=await fixture();try{f.w.openCreateModal();await delay(10);f.type('rem-text','Позвонить завтра');f.W.captureAll();f.w.closeModal();await delay(10);f.w.openCreateModal();await delay(10);assert.equal(f.$('rem-text').value,'Позвонить завтра');}finally{await f.close();}
});
test('a changed server record needs explicit restoration of an old edit draft',async()=>{
  const server=state();server.notes=[{id:8,text:'Старая версия',tags:[],user_id:507121583}];const f=await fixture({server});try{
    f.w.showTab('notes');
    await f.w.loadNotes();
    f.w.editNote(8);
    f.type('qc-text','Мой незаконченный вариант');
    f.W.captureAll();
    f.w.qcClose();
    server.notes[0].text='Сохранено на другом устройстве';
    // The background/coalesced GET may still contain the original version.
    // Reopening a draft must validate against a NEW server response before applying it.
    const originalRead = f.W.readJson;
    f.W.readJson = (url, ...args) => url === '/api/notes'
      ? Promise.resolve([{id:8,text:'Старая версия',tags:[],user_id:507121583}])
      : originalRead(url,...args);
    const beforeFresh = server.requests.filter(([url,method])=>url==='/api/notes' && method==='GET').length;
    await f.W.openDraft('qc-overlay:note:8');
    assert.ok(server.requests.filter(([url,method])=>url==='/api/notes' && method==='GET').length > beforeFresh,
      'reopening an edit must fetch fresh remote state');
    assert.equal(f.$('qc-text').value,'Сохранено на другом устройстве');
    const recover=f.$('qc-overlay').querySelector('[data-restore-draft]');
    assert.ok(recover,'an explicitly recoverable draft is displayed');
    recover.click();
    assert.equal(f.$('qc-text').value,'Мой незаконченный вариант');
    assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
});
test('a deleted record stays a recoverable draft and never opens as a new record',async()=>{
 const server=state();server.notes=[{id:8,text:'Исходная запись',tags:[],user_id:507121583}];const f=await fixture({server});try{f.w.showTab('notes');await f.w.loadNotes();f.w.editNote(8);await delay(10);f.type('qc-text','Не потерять после удаления');f.W.captureAll();f.w.qcClose();await delay(10);server.notes=[];await f.W.openDraft('qc-overlay:note:8');assert.ok(f.W.drafts()['qc-overlay:note:8']);assert.equal(f.$('qc-overlay').classList.contains('show'),false);assert.equal(server.id,0);assert.ok(f.toasts.some(s=>s.includes('удалена')));}finally{await f.close();}
});
test('shared-list add drafts stay with the list they belong to',async()=>{
 const f=await fixture();try{f.w.showTab('shared');await f.w.shOpen(21);await waitFor(()=>f.$('sh-add-in'),'Shared list form did not load');f.$('sh-add-in').focus();f.type('sh-add-in','Для списка 21');f.W.captureAll();await f.w.shOpen(22);await delay(15);assert.equal(f.$('sh-add-in').value,'');f.type('sh-add-in','Для списка 22');f.W.captureAll();await f.w.shOpen(21);await delay(15);assert.equal(f.$('sh-add-in').value,'Для списка 21');}finally{await f.close();}
});
test('a file-only draft appears in the drafts drawer',async()=>{
 const f=await fixture();try{await f.w.qcOpen('note');await delay(10);f.w._qcQueueFiles([new File(['image bytes'],'image.png',{type:'image/png'})]);await f.W.persistFiles();assert.ok(f.W.drafts()['qc-overlay:note:new']);f.w.qcClose();await f.W.showDrafts();assert.ok(f.$('workspace-sheet').textContent.includes('Продолжить'));}finally{await f.close();}
});
test('simultaneous clicks share one creation intent and return independently readable responses',async()=>{
 const f=await fixture();try{const responses=await Promise.all([post(f,'/api/notes',{text:'Одна запись'}),post(f,'/api/notes',{text:'Одна запись'})]);assert.equal((await responses[0].json()).ok,true);assert.equal((await responses[1].json()).ok,true);assert.equal(f.server.notes.length,1);}finally{await f.close();}
});
test('unknown results cannot be changed into another operation; known rejection can be corrected atomically',async()=>{
 const f=await fixture();try{f.server.loseReply=true;await post(f,'/api/notes',{text:'Ответ потерян'});const waiting=(await f.W.operations())[0];await assert.rejects(f.W.correctRejected(waiting.id,{text:'Не отправлять второй'}),/Сначала проверить/);assert.equal((await f.W.operations()).length,1);await f.W.flush();assert.equal(f.server.notes.length,1);
 await post(f,'/api/notes',{text:'INVALID'});const invalid=(await f.W.operations())[0];const fixed=await f.W.correctRejected(invalid.id,{text:'Исправление'});assert.notEqual(fixed.token,invalid.token);assert.equal((await f.W.operations()).length,1);await f.W.flush();assert.equal(f.server.notes.length,2);assert.equal((await f.W.operations()).length,0);}finally{await f.close();}
});
test('malformed cached preferences do not break boot or original navigation',async()=>{
 const f=await fixture({storage:{'npcore_workspace_v1:507121583:preferences':'{"today":{"order":42,"hidden":"bad","compact":"yes"}}'}});try{assert.deepEqual(f.errors,[]);assert.ok(f.$('workspace-today'));assert.ok(f.w.document.querySelector('.tabs .tab'));}finally{await f.close();}
});
test('same-device HTTP cache is separate for accounts and never bypasses rejected authentication',async()=>{
 const server=state();server.notes=[{id:1,text:'Запись первого',user_id:507121583}];const first=await fixture({server});await first.w._cachedJson('/api/notes');const storage=first.saved();await first.close();
 const other=await fixture({uid:333,offline:true,storage});try{await assert.rejects(other.w._cachedJson('/api/notes'));}finally{await other.close();}
 const reopened=await fixture({storage,server});try{const previous=reopened.w.fetch;reopened.w.fetch=async()=>new Response(JSON.stringify({detail:'expired'}),{status:403});await assert.rejects(reopened.w._cachedJson('/api/notes'),/входа/);reopened.w.fetch=previous;}finally{await reopened.close();}
});
test('lazy QA helpers load once and their real parser remains functional',async()=>{
 const f=await fixture();try{const first=f.w.showTab('qa'),second=f.w.loadQA();await Promise.all([first,second]);assert.equal(f.w.document.querySelectorAll('script[src="/miniapp/qa-tools.js"]').length,1);assert.equal(typeof f.w._pwParse,'function');const parsed=f.w._pwParse('Color: red, blue\nSize: S, M');assert.ok(parsed);}finally{await f.close();}
});

test('the actual ordinary reminder form queues offline even with null geo fields',async()=>{
 const f=await fixture({offline:true});try{f.w.openCreateModal();await delay(10);f.type('rem-text','Позвонить');f.$('rem-datetime').value=new Date(Date.now()+3600000).toISOString().slice(0,16);await f.w.saveReminder();assert.equal((await f.W.operations()).length,1);assert.equal((await f.W.operations())[0].path,'/api/reminders');assert.equal(f.$('modal-overlay').classList.contains('show'),false);}finally{await f.close();}
});
test('own dictionary entry queues offline without expecting a server item in the local acknowledgement',async()=>{
 const f=await fixture();try{f.w.showTab('words');await f.w.loadWords();f.w.wdOwnOpen();await delay(10);f.type('wd-ed-w','слово');f.type('wd-ed-d','Моё определение');f.w.navigator.onLine=false;await f.w.wdOwnSave();assert.equal((await f.W.operations()).length,1);assert.equal(f.$('wd-ed-ov').classList.contains('show'),false);assert.equal(f.toasts.at(-1),'Сохранено на устройстве · ждёт отправки');}finally{await f.close();}
});
test('quick recurring reminder draft survives reopening and queues its calendar schedule offline',async()=>{
 const server=state();server.quickParse={ok:true,direct:true,ai:false,items:[{type:'reminder',text:'Записаться',when:null,at_ts:null,recurrence:{kind:'monthly',day:null,hhmm:null}}]};
 const f=await fixture({server});try{
   f.w.qaddOpen({autoVoice:false});f.type('qadd-in','Напомни каждый месяц записаться');
   await f.w.qaddGo();assert.equal(f.$('qa-rec-kind-0').value,'monthly');
   f.$('qa-rec-day-0').value='15';f.$('qa-rec-day-0').dispatchEvent(new f.w.Event('change',{bubbles:true}));
   f.$('qa-rec-hhmm-0').value='09:30';f.$('qa-rec-hhmm-0').dispatchEvent(new f.w.Event('change',{bubbles:true}));
   f.W.captureAll();f.w.qaddClose();await f.W.openDraft('qadd-ov');
   assert.equal(f.$('qa-rec-day-0').value,'15');assert.equal(f.$('qa-rec-hhmm-0').value,'09:30');
   f.w.navigator.onLine=false;await f.w.qaddGo();
   const operations=await f.W.operations();assert.equal(operations.length,1);
   assert.equal(operations[0].path,'/api/reminders/recurring');
   assert.equal(operations[0].body.kind,'monthly');assert.equal(operations[0].body.day,15);
   assert.equal(operations[0].body.hhmm,'09:30');assert.equal(operations[0].body.quick_recurrence,true);
   assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('recurring draft restores its fields and selected recurrence mode',async()=>{
 const f=await fixture();try{f.w.openRecurringModal();await delay(10);f.type('rec-text','Пить воду');f.$('rec-kind').value='weekly';f.$('rec-kind').dispatchEvent(new f.w.Event('change',{bubbles:true}));f.$('rec-time').value='12:35';f.W.captureAll();f.w.closeRecurringModal();await delay(10);await f.W.openDraft('rec-overlay');await delay(10);assert.equal(f.$('rec-text').value,'Пить воду');assert.equal(f.$('rec-kind').value,'weekly');assert.equal(f.$('rec-time').value,'12:35');assert.equal(f.$('rec-f-weekly').style.display,'block');}finally{await f.close();}
});
test('countdown draft can resume from the drafts drawer and queue a new countdown',async()=>{
 const f=await fixture();try{f.w.showTab('today');await f.w.cdLoad();f.w.cdForm(0);await delay(10);f.type('cd-title','Отпуск');f.$('cd-date').value='2027-01-01';f.W.captureAll();f.w.cdForm(0);await f.W.openDraft('cd-box:new');await delay(10);assert.equal(f.$('cd-title').value,'Отпуск');f.w.navigator.onLine=false;await f.w.cdSave(0);assert.equal((await f.W.operations()).length,1);assert.equal(f.$('cd-title'),null);assert.equal(f.W.drafts()['cd-box:new'],undefined);}finally{await f.close();}
});

test('task deadline and importance survive form close, switch to note and durable offline creation',async()=>{
 const f=await fixture({offline:true});try{
  await f.w.qcOpen('todo');f.type('qc-text','Оплатить');f.type('qc-deadline','2026-10-20T12:30');f.$('qc-priority').value='high';f.$('qc-priority').dispatchEvent(new f.w.Event('change',{bubbles:true}));
  f.w.qcClose();await f.w.qcOpen('note');assert.equal(f.$('qc-planning').hidden,true);f.w.qcClose();await f.w.qcOpen('todo');
  assert.equal(f.$('qc-priority').value,'high');assert.equal(f.$('qc-deadline').value,'2026-10-20T12:30');await f.w.qcSave();
  const operations=await f.W.operations();assert.equal(operations.length,1);assert.equal(operations[0].body.priority,'high');assert.equal(operations[0].body.deadline_at,'2026-10-20T12:30');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('planning sort, overdue marker, completed tasks and malicious text render safely',async()=>{
 const server=state();server.todos=[{id:1,text:'<img src=x onerror=alert(1)>',done:false,list:'default',priority:'high',deadline_at:Math.floor(Date.now()/1000)-60},{id:2,text:'Позже',done:false,list:'default',priority:'normal',deadline_at:Math.floor(Date.now()/1000)+3600},{id:3,text:'Готово',done:true,list:'default',priority:'high'}];
 const f=await fixture({server});try{f.w.localStorage.setItem('todos_plan_sort','plan');f.w.showTab('todos');await f.w.loadTodos();assert.ok(f.$('todos-list').querySelector('.card'),f.$('todos-list').textContent);assert.equal(f.$('todos-list').querySelector('.card').id,'todo-1');assert.ok(f.$('todo-1').querySelector('.record-overdue'));assert.equal(f.$('todo-3').querySelector('.record-overdue'),null);assert.equal(f.$('todos-list').querySelector('img'),null);await f.w.editTodo(1);assert.equal(f.$('qc-priority').value,'high');assert.ok(f.$('qc-deadline').value);assert.deepEqual(f.errors,[]);}finally{await f.close();}
});
test('semantic search submits filters explicitly, never while typing, and ignores outdated replies',async()=>{
 const server=state();let requests=[],release;server.meaning=async body=>{requests.push(body);if(body.q==='Первый')await new Promise(r=>release=r);return {q:body.q,notes:[{id:1,text:body.q}],todos:[],checks:[],reminders:[],semantic:true};};
 const f=await fixture({server});try{f.w.showTab('search');f.type('rc-in','Первый');f.$('search-kind').value='note';f.$('search-files').value='yes';const pending=f.w.doSearch('meaning');await delay(10);assert.equal(requests[0].kind,'note');assert.equal(requests[0].attachments,'yes');f.type('rc-in','Второй');await delay(400);assert.equal(requests.length,1);await f.w.doSearch('meaning');release();await pending;assert.match(f.$('search-results').textContent,/Второй/);assert.doesNotMatch(f.$('search-results').textContent,/Первый/);assert.equal(f.$('search-meaning-btn').getAttribute('aria-pressed'),'true');assert.deepEqual(f.errors,[]);}finally{await f.close();}
});
test('ordinary search supports filter-only queries and rejects inverted dates before HTTP',async()=>{
 const server=state();let captured;server.search=async(q,options)=>{captured=options;return{q,notes:[],todos:[],checks:[],reminders:[]};};
 const f=await fixture({server});try{f.w.showTab('search');f.$('search-kind').value='todo';f.$('search-status').value='active';await f.w.doSearch();assert.equal(captured.kind,'todo');assert.equal(captured.status,'active');assert.equal(captured.q,'');captured=null;f.$('search-after').value='2026-10-20';f.$('search-before').value='2026-10-01';await f.w.doSearch();assert.equal(captured,null);assert.match(f.$('search-results').textContent,/позже/);}finally{await f.close();}
});
test('persistent read cache survives reopening, filters offline records and is isolated by account',async()=>{
 const server=state();server.notes=[{id:1,text:'Моя подписка',tags:['дом'],user_id:507121583,created_at:'2026-10-01 09:00'}];server.todos=[{id:1,text:'Купить лампу',list:'Дом',done:false,attachments:[{id:'x',name:'фото.png',mime:'image/png'}]}];
 const first=await fixture({server});await first.w._cachedJson('/api/notes');await first.w._cachedJson('/api/todos');const saved=first.saved(),db=first.db;await first.close();
 const next=await fixture({server,db,storage:saved,offline:true});try{next.w.showTab('notes');await next.w.loadNotes();assert.match(next.$('notes-list').textContent,/Моя подписка/);assert.match(next.$('offline-bar').textContent,/Сохранённая копия/);assert.ok(/\d{2}\.\d{2}\.\d{4}/.test(next.$('offline-bar').textContent));next.w.showTab('search');next.type('rc-in','лампу');next.$('search-files').value='yes';await next.w.doSearch();assert.match(next.$('search-results').textContent,/Купить лампу/);await next.w.doSearch('meaning');assert.match(next.$('search-results').textContent,/нужна связь/);assert.deepEqual(next.errors,[]);}finally{await next.close();}
 const other=await fixture({uid:333,server,db,storage:saved,offline:true});try{await assert.rejects(other.W.readJson('/api/notes'));await assert.rejects(other.W.searchOffline('подписка'));}finally{await other.close();}
});
test('rejected authentication clears read snapshots and never falls back after a later network loss',async()=>{
 const server=state();server.notes=[{id:1,text:'Закрытые данные',user_id:507121583}];const f=await fixture({server});try{await f.W.readJson('/api/notes');const previous=f.w.fetch;f.w.fetch=async()=>new Response('{}',{status:403});await assert.rejects(f.W.readJson('/api/notes'),/входа/);f.w.fetch=previous;f.w.navigator.onLine=false;await assert.rejects(f.W.readJson('/api/notes'));await assert.rejects(f.W.searchOffline('данные'));}finally{await f.close();}
});
test('clearing offline record cache preserves unsent creation and drafts',async()=>{
 const f=await fixture({offline:true});try{await f.w.qcOpen('todo');f.type('qc-text','Новая задача');await f.w.qcSave();await f.w.qcOpen('note');f.type('qc-text','Мой черновик');await f.W.clearReadCache();assert.equal((await f.W.operations()).length,1);assert.ok(Object.values(f.W.drafts()).some(x=>x.fields['qc-text']==='Мой черновик'));}finally{await f.close();}
});
test('link sheet can open exact source, add and remove relationships',async()=>{
 const server=state();server.notes=[{id:1,text:'Моя заметка',user_id:507121583}];server.todos=[{id:2,text:'Моя задача'}];server.linked=[{type:'todo',id:2,text:'Моя задача'}];
 const f=await fixture({server});
 const findButton=match=>[...f.$('records-sheet').querySelectorAll('button')].find(match);
 try{
  await f.w.NPRecords.open('note',1);assert.match(f.$('records-sheet').textContent,/Моя задача/);
  await findButton(x=>x.textContent==='Убрать связь').onclick();
  assert.deepEqual(server.linkActions[0],['note',1,'DELETE',{type:'todo',id:2}]);
  // Removal already reloads the sheet. Await it instead of racing a second open.
  await waitFor(()=>findButton(x=>x.textContent==='Связать с записью'),'Link sheet did not reload after removal');
  findButton(x=>x.textContent==='Связать с записью').click();
  await waitFor(()=>findButton(x=>x.textContent.includes('Моя задача')),'Link candidates did not load');
  await findButton(x=>x.textContent.includes('Моя задача')).onclick();
  assert.deepEqual(server.linkActions[1],['note',1,'POST',{type:'todo',id:2}]);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('reminder source identity survives close and reopen without leaking its key into draft preview',async()=>{
 const server=state();server.todos=[{id:4,text:'Сделать отчет'}];const f=await fixture({server});try{await f.w.NPRecords.remind('todo',4,'Сделать отчет');f.type('rem-text','Вернуться к отчету');assert.equal(f.$('rem-link-kind').value,'todo');f.w.closeModal();f.w.openCreateModal();assert.equal(f.$('rem-link-id').value,'4');assert.equal(f.$('rem-link-key').value,'todo:4:stable');f.w.closeModal();await f.W.showDrafts();assert.doesNotMatch(f.$('workspace-sheet').textContent,/todo:4:stable/);f.$('workspace-sheet').remove();f.w.openCreateModal();f.w.navigator.onLine=false;await f.w.saveReminder();const op=(await f.W.operations())[0];assert.equal(op.body.link_to.key,'todo:4:stable');assert.deepEqual(f.errors,[]);}finally{await f.close();}
});
test('OCR preview preserves source and creates an editable task only after choosing that action',async()=>{
 const server=state();server.notes=[{id:1,text:'Оригинал',user_id:507121583,attachments:[{id:'abc',name:'чек.png',mime:'image/png'}]}];const f=await fixture({server});try{f.w.NPRecords.ocr('note',1,'abc','чек.png');const run=[...f.$('records-sheet').querySelectorAll('button')].find(x=>x.textContent==='Распознать');await run.onclick();const area=f.$('records-sheet').querySelector('textarea');assert.equal(area.value,'Распознанный текст');assert.equal(server.notes[0].text,'Оригинал');assert.equal(server.envelopes,undefined);area.value='Проверенный текст';await [...f.$('records-sheet').querySelectorAll('button')].find(x=>x.textContent==='В задачу').onclick();assert.equal(f.$('qc-text').value,'Проверенный текст');assert.equal(f.w._qcMode,'todo');assert.equal(server.envelopes,undefined);assert.deepEqual(f.errors,[]);}finally{await f.close();}
});
test('OCR page-range validation prevents oversized request and errors preserve the sheet',async()=>{
 const server=state();server.notes=[{id:1,text:'PDF',user_id:507121583}];let calls=0;server.ocr=body=>{calls++;return{ok:true,text:'Текст',total_pages:10,pages:[],truncated:true};};const f=await fixture({server});try{f.w.NPRecords.ocr('note',1,'abc','документ.pdf');const sheet=f.$('records-sheet'),run=[...sheet.querySelectorAll('button')].find(x=>x.textContent==='Распознать');const range=sheet.querySelectorAll('input');range[1].value='4';await run.onclick();assert.equal(calls,0);range[1].value='3';await run.onclick();assert.equal(calls,1);assert.match(sheet.textContent,/обрезан/);assert.deepEqual(f.errors,[]);}finally{await f.close();}
});

test('linked reminder retains its source through recurring conversion and offline reopening',async()=>{
 const server=state();server.todos=[{id:4,text:'Сделать отчет'}];const f=await fixture({server});try{
  await f.w.NPRecords.remind('todo',4,'Сделать отчет');f.type('rem-text','Вернуться к отчету');
  f.w.closeRemModalToRecurring();assert.equal(f.$('rec-link-key').value,'todo:4:stable');assert.equal(f.$('rec-text').value,'Вернуться к отчету');
  f.w.closeRecurringModal();f.w.openRecurringModal();assert.equal(f.$('rec-link-key').value,'todo:4:stable');
  f.w.closeRecurringModalToOnce();assert.equal(f.$('rem-link-key').value,'todo:4:stable');
  f.w.closeRemModalToRecurring();f.w.navigator.onLine=false;await f.w.saveRecurring();
  const op=(await f.W.operations())[0];assert.equal(op.path,'/api/reminders/recurring');assert.equal(op.body.link_to.key,'todo:4:stable');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('OCR controls handle quoted attachment names and MIME-only PDFs without executing metadata',async()=>{
 const f=await fixture();try{
  const holder=f.w.document.createElement('div');holder.innerHTML=f.w.NPRecords.ocrButton('/api/notes',1,{id:"x');window.pwned=true;//",name:'<img src=x onerror="window.pwned=true">',mime:'application/pdf'});f.w.document.body.append(holder);
  holder.querySelector('button').click();assert.equal(f.w.pwned,undefined);assert.equal(f.$('records-sheet').querySelectorAll('input').length,2);assert.equal(f.$('records-sheet').querySelector('p').textContent,'<img src=x onerror="window.pwned=true">');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('server deletion cannot be replaced by an older cached record detail',async()=>{
 const server=state();server.notes=[{id:1,text:'Удалённая запись'}];const f=await fixture({server});try{
  await f.W.readJson('/api/records/note/1');server.notes=[];await assert.rejects(f.W.readJson('/api/records/note/1'),/недоступна/);
 }finally{await f.close();}
});

test('ordinary search falls back after network failure even while navigator reports online',async()=>{
 const server=state();server.notes=[{id:1,text:'Найти сохранённый чек'}];const f=await fixture({server});try{
  await f.W.readJson('/api/notes');server.search=()=>{throw Error('network lost');};f.w.showTab('search');f.type('rc-in','чек');await f.w.doSearch();assert.match(f.$('search-results').textContent,/сохранённый чек/);assert.match(f.$('search-results').textContent,/сохранённых на устройстве/);assert.equal(f.w.navigator.onLine,true);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('opening an older linked note survives list loading and current tag filters',async()=>{
 const server=state();server.notes=[{id:9,text:'Старая связанная заметка',tags:['старое']}];const f=await fixture({server});try{
  const previous=f.w.fetch;f.w.fetch=async(input,opt)=>input==='/api/notes'?new Response(JSON.stringify([{id:10,text:'Последняя заметка',tags:['новое']}])):previous(input,opt);
  await f.w.showTab('notes');[...f.$('notes-chips').querySelectorAll('.note-chip')].find(x=>x.dataset.tag==='новое').click();
  await f.w.NPRecords.goto('note',9);await delay(100);assert.match(f.$('note-9').textContent,/Старая связанная заметка/);assert.ok(f.$('note-10'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('OCR image dialog shows an authenticated thumbnail instead of the filename',async()=>{
 const server=state();server.notes=[{id:1,text:'',attachments:[{id:'abc',name:'image.png',mime:'image/png'}]}];const f=await fixture({server});try{
  await f.w.showTab('notes');f.$('note-1').querySelector('.record-ocr-btn').click();await delay(30);const sheet=f.$('records-sheet'),preview=sheet.querySelector('img');
  assert.ok(preview);const url=new URL(preview.src);assert.equal(url.pathname,'/api/notes/1/attach/abc');assert.equal(url.searchParams.get('tgauth'),'signed');assert.doesNotMatch(sheet.textContent,/image\.png/);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('OCR translation initializes the real input before insertion and survives tab reopening',async()=>{
 const server=state();server.notes=[{id:1,text:'Источник'}];const f=await fixture({server});try{
  assert.equal(f.$('translator-input'),null);f.w.NPRecords.ocr('note',1,'abc','image.png');
  let sheet=f.$('records-sheet');await [...sheet.querySelectorAll('button')].find(b=>b.textContent==='Распознать').onclick();const text='github.com:Nikita-Postnov.';sheet.querySelector('textarea').value=text;
  [...sheet.querySelectorAll('button')].find(b=>b.textContent==='Перевести').click();await delay(40);
  assert.equal(f.$('translator-input').value,text);assert.equal(f.$('translator-count').textContent,Array.from(text).length+' / 8000');assert.equal(f.$('translator-go').disabled,false);assert.equal(f.$('records-sheet'),null);
  assert.deepEqual(Object.keys(f.W.drafts()['translator-list'].fields),['translator-input']);assert.equal(f.W.drafts()['translator-list'].fields['translator-input'],text);
  f.w.showTab('notes');f.w.showTab('translator');await delay(30);assert.equal(f.$('translator-input').value,text);assert.equal(server.requests.filter(([p,m])=>p==='/api/translator'&&m==='POST').length,0);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('changing translator languages with an empty input saves preferences without creating a draft',async()=>{
 const f=await fixture();try{
  f.w.showTab('translator');await f.w.loadTranslator();await delay(30);
  for(const [id,value] of [['translator-from','en'],['translator-to','ja']]){f.$(id).value=value;f.$(id).dispatchEvent(new f.w.Event('change',{bubbles:true}));}
  f.W.captureAll();assert.equal(f.W.drafts()['translator-list'],undefined);assert.deepEqual(JSON.parse(f.w.localStorage.getItem('translator_languages_v1:507121583')),{from:'English',to:'Japanese'});assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('legacy language-only drafts are removed while other drafts remain intact',async()=>{
 const key='npcore_workspace_v1:507121583:drafts';const other={root:'qc-overlay',fields:{'qc-text':'Важная заметка'},updated:1};const storage={[key]:JSON.stringify({'translator-list':{root:'translator-list',fields:{'translator-from':'en','translator-to':'ja','translator-input':'','translator-to-custom':'English'},updated:2},'qc-overlay:note:new':other})};
 const f=await fixture({storage});try{
  assert.equal(f.W.drafts()['translator-list'],undefined);assert.equal(f.W.drafts()['qc-overlay:note:new'].fields['qc-text'],'Важная заметка');assert.equal(JSON.parse(f.w.localStorage.getItem(key))['translator-list'],undefined);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('legacy translator text is restored with correct counters and independent saved languages',async()=>{
 const text='Мой незаконченный перевод';const storage={'npcore_workspace_v1:507121583:drafts':JSON.stringify({'translator-list':{root:'translator-list',fields:{'translator-input':text,'translator-from':'en','translator-to':'ja'},baseline:{'translator-input':''},updated:1}}),'translator_languages_v1:507121583':JSON.stringify({from:'English',to:'Russian'})};
 const f=await fixture({storage});try{
  f.w.showTab('translator');
  assert.equal(f.$('translator-input').value,text,'saved text must be restored when the field is created');
  await f.w.loadTranslator();await delay(30);
  assert.equal(f.$('translator-input').value,text);assert.equal(f.$('translator-count').textContent,Array.from(text).length+' / 8000');assert.equal(f.$('translator-from').value,'en');assert.equal(f.$('translator-to').value,'ru');assert.deepEqual(Object.keys(f.W.drafts()['translator-list'].fields),['translator-input']);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('OCR transfer keeps the result and existing translator draft when replacement is declined',async()=>{
 const server=state();server.notes=[{id:1,text:'Источник'}];const f=await fixture({server});try{
  f.w.showTab('translator');await f.w.loadTranslator();await delay(20);f.type('translator-input','Мой прежний текст');f.w.showTab('notes');f.w.NPRecords.ocr('note',1,'abc','image.png');const sheet=f.$('records-sheet');await [...sheet.querySelectorAll('button')].find(b=>b.textContent==='Распознать').onclick();sheet.querySelector('textarea').value='Проверенный результат';
  const transfer=[...sheet.querySelectorAll('button')].find(b=>b.textContent==='Перевести');let asked=0;f.w.confirm=()=>{asked++;return false;};transfer.click();await delay(30);assert.equal(asked,1);assert.equal(f.$('translator-input').value,'Мой прежний текст');assert.ok(f.$('records-sheet'));assert.equal(f.W.drafts()['translator-list'].fields['translator-input'],'Мой прежний текст');
  f.w.confirm=()=>true;transfer.click();await delay(30);assert.equal(f.$('translator-input').value,'Проверенный результат');assert.equal(f.$('records-sheet'),null);assert.equal(f.W.drafts()['translator-list'].fields['translator-input'],'Проверенный результат');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('holding the create button on tasks and notes cannot cover the editor with a reminder menu',async()=>{
 const f=await fixture();try{
  for(const tab of ['todos','notes']){
   f.w.showTab(tab);const fab=f.$('fab');
   fab.dispatchEvent(new f.w.MouseEvent('mousedown',{bubbles:true,button:0}));await delay(540);
   fab.dispatchEvent(new f.w.MouseEvent('mouseup',{bubbles:true,button:0}));fab.click();
   assert.equal(f.$('fab-popover-backdrop').style.display,'none');
   assert.equal(f.$('fab-popover').style.display,'none');
   assert.equal(f.w.document.activeElement,f.$('qc-text'));f.w.qcClose();
  }assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('opening any input form dismisses the create-menu backdrop before focusing',async()=>{
 const f=await fixture();try{
  // Finance loads lazily in production; this test checks handlers after module load.
  f.w.eval(financeSource);
  const forms=[['qc-text',()=>f.w.qcOpen('todo'),()=>f.w.qcClose()],['rem-text',()=>f.w.openCreateModal(),()=>f.w.closeModal()],['wd-ed-w',()=>f.w.wdOwnOpen(),()=>f.w.wdOwnClose()],['exp-f-amount',()=>f.w.expEdit(),()=>f.w.expClose()],['qadd-in',()=>f.w.qaddOpen(),()=>f.w.qaddClose()],['bday-name',()=>f.w.openBdayModal(),()=>f.w.closeBdayModal()],['rec-text',()=>f.w.openRecurringModal(),()=>f.w.closeRecurringModal()],['mtr-a-name',()=>f.w.mtrAddOpen(),()=>f.w.mtrAddClose()]];
  for(const [id,open,close] of forms){
   f.$('fab-popover-backdrop').style.display='block';f.$('fab-popover').style.display='block';
   open();assert.equal(f.$('fab-popover-backdrop').style.display,'none');assert.equal(f.$('fab-popover').style.display,'none');assert.equal(f.w.document.activeElement,f.$(id));close();await delay(30);
  }assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('focusing an already active field retries native focus without resetting the caret or selection',async()=>{
 const f=await fixture();try{
  f.w.qcOpen('todo');f.type('qc-text','Мой незаконченный текст');const input=f.$('qc-text');
  input.setSelectionRange(2,8,'backward');input.scrollTop=17;const native=input.focus.bind(input);let calls=0;
  input.focus=options=>{calls++;native(options);};f.w._focusField(input);
  assert.equal(calls,1);assert.equal(input.selectionStart,2);assert.equal(input.selectionEnd,8);assert.equal(input.selectionDirection,'backward');assert.equal(input.scrollTop,17);
  f.$('qc-priority').focus();await delay(300);assert.equal(f.w.document.activeElement,f.$('qc-priority'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('reopening a form while the keyboard stays open preserves its geometry before native focus',async()=>{
 const f=await fixture({viewport:true});try{
  f.w.qcOpen('note');f.w.visualViewport.height=500;f.w.visualViewport.dispatchEvent(new f.w.Event('resize'));f.w.qcClose();
  const field=f.$('qc-text'),native=field.focus.bind(field),before=[];field.focus=options=>{before.push(f.$('qc-overlay').classList.contains('kb-open'));native(options);};
  f.w.qcOpen('todo');assert.deepEqual(before,[true]);assert.equal(f.$('qc-overlay').classList.contains('kb-open'),true);
  f.w._kbReset();assert.equal(f.$('qc-overlay').classList.contains('kb-open'),true);
  f.w.visualViewport.height=800;f.w.visualViewport.dispatchEvent(new f.w.Event('resize'));assert.equal(f.$('qc-overlay').classList.contains('kb-open'),false);await delay(30);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('the reminder hold menu still opens and its timers cannot cover a newer editor',async()=>{
 const f=await fixture();try{
  f.w.showTab('reminders');const fab=f.$('fab');fab.dispatchEvent(new f.w.MouseEvent('mousedown',{bubbles:true,button:0}));await delay(540);
  assert.equal(f.$('fab-popover-backdrop').style.display,'block');
  const template=f.$('fab-row-soon').querySelector('button');template.click();assert.equal(f.$('fab-popover-backdrop').style.display,'none');assert.equal(f.w.document.activeElement,f.$('rem-text'));f.w.closeModal();
  fab.dispatchEvent(new f.w.MouseEvent('mousedown',{bubbles:true,button:0}));await delay(100);f.w.qcOpen('todo');await delay(540);
  assert.equal(f.$('fab-popover-backdrop').style.display,'none');assert.equal(f.w.document.activeElement,f.$('qc-text'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('new and existing tasks open and focus synchronously while list loading is stalled',async()=>{
 const server=state();server.todos=[{id:4,text:'Старая задача',list:'Работа'}];server.todoLists=()=>new Promise(()=>{});
 const f=await fixture({server});try{
  f.w._todosCache=server.todos;f.w.editTodo(4);
  assert.ok(f.$('qc-overlay').classList.contains('show'));assert.equal(f.w.document.activeElement,f.$('qc-text'));assert.equal(f.$('qc-text').value,'Старая задача');assert.equal(f.$('qc-list').value,'Работа');
  f.w.qcClose();f.w.qcOpen('todo');assert.equal(f.w.document.activeElement,f.$('qc-text'));assert.equal(f.$('qc-text').value,'');assert.equal(f.$('qc-list').value,'default');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('list refresh preserves a changed selection, custom text and input focus',async()=>{
 const server=state();let resolve;server.todos=[{id:4,text:'Задача',list:'Работа'}];server.todoLists=()=>new Promise(r=>{resolve=r;});
 const f=await fixture({server});try{
  f.w._todosCache=server.todos;f.w.qcOpen('todo');f.$('qc-list').value='__custom';f.$('qc-list').dispatchEvent(new f.w.Event('change',{bubbles:true}));
  assert.equal(f.w.document.activeElement,f.$('qc-list-custom'));f.type('qc-list-custom','Новый список');
  resolve(['default','Работа','Дом']);await delay(180);
  assert.equal(f.$('qc-list').value,'__custom');assert.equal(f.$('qc-list-custom').value,'Новый список');assert.equal(f.w.document.activeElement,f.$('qc-list-custom'));assert.ok([...f.$('qc-list').options].some(o=>o.value==='Дом'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('late list requests cannot overwrite a reopened task or a note form',async()=>{
 const server=state(),pending=[];server.todos=[{id:4,text:'Задача',list:'Работа'}];server.todoLists=()=>new Promise(r=>pending.push(r));
 const f=await fixture({server});try{
  f.w._todosCache=server.todos;f.w.qcOpen('todo');f.w.qcClose();f.w.editTodo(4);
  pending[1](['default','Работа','Новый']);await delay(20);pending[0](['default','Устаревший']);await delay(20);
  assert.equal(f.$('qc-list').value,'Работа');assert.ok([...f.$('qc-list').options].some(o=>o.value==='Новый'));assert.ok(![...f.$('qc-list').options].some(o=>o.value==='Устаревший'));
  f.w.qcClose();f.w.qcOpen('todo');f.w.qcOpen('note');f.$('qc-tags').focus();pending[2](['default','Поздний']);await delay(180);
  assert.equal(f.w._qcMode,'note');assert.equal(f.w.document.activeElement,f.$('qc-tags'));assert.ok(![...f.$('qc-list').options].some(o=>o.value==='Поздний'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('opening forms never steals focus later or resets the user selection',async()=>{
 const f=await fixture();try{
  f.w.qcOpen('note');assert.equal(f.w.document.activeElement,f.$('qc-text'));f.type('qc-text','Мой текст');f.$('qc-text').setSelectionRange(1,4);f.w._focusField('qc-text');assert.equal(f.$('qc-text').selectionStart,1);assert.equal(f.$('qc-text').selectionEnd,4);
  f.$('qc-tags').focus();await delay(300);assert.equal(f.w.document.activeElement,f.$('qc-tags'));
  f.w.qcClose();f.w.openCreateModal();assert.equal(f.w.document.activeElement,f.$('rem-text'));f.$('rem-time').focus();await delay(180);assert.equal(f.w.document.activeElement,f.$('rem-time'));
  f.w.closeModal();f.w.qaddOpen();assert.equal(f.w.document.activeElement,f.$('qadd-in'));f.w.qaddClose();f.w.openCreateModal();await delay(180);assert.equal(f.w.document.activeElement,f.$('rem-text'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('existing notes and purchases receive focus before their click handler returns',async()=>{
 const server=state();server.notes=[{id:1,text:'Заметка',tags:[]}];server.shop=[{id:2,text:'Хлеб',done:false}];const f=await fixture({server});try{
  f.w._notesCache=server.notes;f.w.editNote(1);assert.equal(f.w.document.activeElement,f.$('qc-text'));f.w.qcClose();
  f.w.showTab('shop');await waitFor(()=>f.$('shop-2'),'Existing purchase card did not load');f.w.shopEdit(2);assert.equal(f.w.document.activeElement,f.$('shop-edit-text'));f.w.shopEditClose();
  f.w.openCreateModal();await delay(180);assert.equal(f.w.document.activeElement,f.$('rem-text'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('OCR to note and task removes the covering sheet and focuses before returning',async()=>{
 const server=state();server.notes=[{id:1,text:'Источник'}];const f=await fixture({server});try{
  server.todoLists=()=>new Promise(()=>{});
  for(const [action,mode] of [['В заметку','note'],['В задачу','todo']]){
   f.w.NPRecords.ocr('note',1,'abc','image.png');const sheet=f.$('records-sheet');await [...sheet.querySelectorAll('button')].find(b=>b.textContent==='Распознать').onclick();sheet.querySelector('textarea').value='Проверенный текст '+mode;
   [...sheet.querySelectorAll('button')].find(b=>b.textContent===action).click();assert.equal(f.$('records-sheet'),null);assert.equal(f.w._qcMode,mode);assert.equal(f.w.document.activeElement,f.$('qc-text'));assert.equal(f.$('qc-text').value,'Проверенный текст '+mode);
   f.w.qcClose();
  }assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('declining OCR insertion retains text and focus in the covering dialog',async()=>{
 const server=state();server.notes=[{id:1,text:'Источник'}];const f=await fixture({server});try{
  f.w.qcOpen('note');f.type('qc-text','Свой черновик');f.w.qcClose();f.w.NPRecords.ocr('note',1,'abc','image.png');const sheet=f.$('records-sheet');await [...sheet.querySelectorAll('button')].find(b=>b.textContent==='Распознать').onclick();const area=sheet.querySelector('textarea');area.focus();f.w.confirm=()=>false;
  [...sheet.querySelectorAll('button')].find(b=>b.textContent==='В заметку').click();assert.equal(f.w.document.activeElement,area);assert.equal(f.$('qc-text').value,'Свой черновик');assert.ok(f.$('records-sheet'));await delay(180);assert.equal(f.w.document.activeElement,area);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('ordinary desktop focus keeps modal geometry stable and stale scrolling is ignored',async()=>{
 const f=await fixture();try{
  f.w.qcOpen('note');assert.equal(f.$('qc-overlay').classList.contains('kb-open'),false);
  let scrolled=0;const field=f.$('qc-text');field.getBoundingClientRect=()=>({top:-50,bottom:1000});field.scrollIntoView=()=>{scrolled++;};f.$('qc-tags').focus();await delay(300);assert.equal(scrolled,0);assert.equal(f.$('qc-overlay').classList.contains('kb-open'),false);
  f.w.qcClose();f.w.openCreateModal();f.w._focusField('qc-text');assert.equal(f.w.document.activeElement,f.$('rem-text'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('visible viewport changes still adapt the modal to the screen keyboard',async()=>{
 const f=await fixture({viewport:true});try{
  f.w.qcOpen('note');assert.equal(f.$('qc-overlay').classList.contains('kb-open'),false);
  f.w.visualViewport.height=500;f.w.visualViewport.dispatchEvent(new f.w.Event('resize'));assert.equal(f.$('qc-overlay').classList.contains('kb-open'),true);
  f.w.qcClose();f.w.openCreateModal();assert.equal(f.$('modal-overlay').classList.contains('kb-open'),true);
  f.w.visualViewport.height=800;f.w.visualViewport.dispatchEvent(new f.w.Event('resize'));assert.equal(f.$('modal-overlay').classList.contains('kb-open'),false);assert.equal(f.w.document.activeElement,f.$('rem-text'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('dictionary, expense and meter forms focus immediately without delayed overrides',async()=>{
 const f=await fixture();try{
  // Finance loads lazily in production; this test checks handlers after module load.
  f.w.eval(financeSource);
  f.w.wdOwnOpen();assert.equal(f.w.document.activeElement,f.$('wd-ed-w'));f.$('wd-ed-d').focus();await delay(160);assert.equal(f.w.document.activeElement,f.$('wd-ed-d'));f.w.wdOwnClose();
  f.w.expEdit();assert.equal(f.w.document.activeElement,f.$('exp-f-amount'));f.$('exp-f-note').focus();await delay(160);assert.equal(f.w.document.activeElement,f.$('exp-f-note'));f.w.expClose();
  f.w._mtrData={today:'2026-10-10',meters:[{id:1,name:'Вода',emoji:'💧'}]};f.w.mtrEnter();assert.equal(f.w.document.activeElement,f.$('mtr-r-1'));f.w.mtrEnterClose();f.w.openCreateModal();await delay(160);assert.equal(f.w.document.activeElement,f.$('rem-text'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('vault decryption does not steal focus from the selected field',async()=>{
 const f=await fixture();try{
  await f.w.showTab('vault');await delay(30);let resolve;f.w._vaultDecrypt=()=>new Promise(r=>{resolve=r;});f.w.eval("_vaultKey={};_vaultItems=[{id:1,title:'Аккаунт',nonce:'AA==',blob:'AA=='}]");
  f.w.vaultForm(1);assert.equal(f.w.document.activeElement,f.$('vf-title'));f.$('vf-login').focus();resolve('login|password');await delay(160);assert.equal(f.w.document.activeElement,f.$('vf-login'));assert.equal(f.$('vf-login').value,'login');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

function onlineMeme(id=1,kind='image') { return {id:String(id),title:'Мем '+id,kind,url:'https://example.org/meme.'+(kind==='video'?'mp4':kind==='gif'?'gif':'png'),source:'https://example.org/source',token:'token-'+id,preview_token:'preview-'+id,direct:true}; }
async function workspaceEntries(f,add) {
 return new Promise((resolve,reject)=>{const request=f.db.open('npcore_workspace_v1',1);request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result,tx=db.transaction('entries',add?'readwrite':'readonly'),store=tx.objectStore('entries');if(add)store.put(add);const get=store.getAll();let value;get.onsuccess=()=>{value=get.result;};tx.oncomplete=()=>{db.close();resolve(value);};tx.onerror=()=>reject(tx.error);};});
}
test('online Memes has internet search, safe thumbnails and no upload or editing buttons',async()=>{
 const server=state();server.internetMemes=[{...onlineMeme(),title:'<img src=x onerror=alert(1)>'}];const f=await fixture({server});try{
  await f.w.showTab('memes');const card=f.$('meme-1');assert.ok(card);assert.equal(card.querySelector('.meme-caption').textContent,'<img src=x onerror=alert(1)>');
  assert.equal(card.querySelectorAll('img').length,1);assert.equal(card.querySelector('img').loading,'lazy');assert.equal(new URL(card.querySelector('img').src).searchParams.get('tgauth'),'signed');
  assert.equal(f.$('memes-list').querySelector('[onclick="NPMemes.open()"]'),null);assert.ok(f.$('memes-kind'));
  card.querySelector('img').click();assert.ok(f.$('online-meme-view'));assert.equal(f.w.document.activeElement.textContent,'Закрыть');await delay(10);
  f.w.document.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(f.$('online-meme-view'),null);f.w.showTab('help');await waitFor(()=>f.w.document.querySelector('[data-help-id="memes"]'),'Memes guide not shown');f.w.document.querySelector('[data-help-id="memes"]').click();assert.match(f.$('np-help-results').textContent,/Ищу мемы в интернете/);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('internet queries and media types use server search without saving drafts, results or operations',async()=>{
 const server=state();server.internetMemes=[onlineMeme()];const f=await fixture({server});try{
  await f.w.showTab('memes');f.type('memes-search','кот пересыпал приправу');f.$('memes-kind').value='gif';f.$('memes-kind').dispatchEvent(new f.w.Event('change',{bubbles:true}));await f.w.NPMemes.search(1);
  const request=server.onlineRequests.at(-1);assert.equal(request.params.q,'кот пересыпал приправу');assert.equal(request.params.kind,'gif');assert.equal(request.cache,'no-store');
  f.W.captureAll();assert.equal(Object.keys(f.W.drafts()).some(k=>k.includes('memes')),false);assert.equal((await f.W.operations()).length,0);
  const entries=await workspaceEntries(f);assert.equal(entries.some(e=>e.id.includes('/api/memes')),false);assert.equal(entries.some(e=>JSON.stringify(e).includes('token-1')),false);
  assert.equal(JSON.stringify(f.saved()).includes('кот пересыпал приправу'),false);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('meme and note drafts stay separate including files and reopen from the drafts drawer',async()=>{
 const f=await fixture();try{
  f.w.qcOpen('note');f.type('qc-text','Мой обычный черновик');f.w.qcClose();
  f.w.NPMemes.open();assert.equal(f.w._qcMode,'meme');assert.equal(f.w.document.activeElement,f.$('qc-text'));f.type('qc-text','Подпись к мему');const paste=new f.w.Event('paste',{bubbles:true,cancelable:true});Object.defineProperty(paste,'clipboardData',{value:{items:[{type:'image/gif',getAsFile:()=>new File(['gif'],'cat.gif',{type:'image/gif'})}]}});f.$('qc-text').dispatchEvent(paste);assert.equal(paste.defaultPrevented,true);await f.W.persistFiles();f.w.qcClose();
  f.w.qcOpen('note');assert.equal(f.$('qc-text').value,'Мой обычный черновик');assert.equal(f.w._qcNewDraft().files.length,0);assert.equal(f.$('qc-attach-input').accept,'');f.w.qcClose();
  await f.W.openDraft('qc-overlay:meme:new');await delay(30);assert.equal(f.w.document.querySelector('.tab.active').dataset.tab,'memes');assert.equal(f.$('qc-text').value,'Подпись к мему');assert.equal(f.w._qcNewDraft().files[0].file.name,'cat.gif');assert.equal(f.$('qc-voice-btn').style.display,'none');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('attachment-only meme creation uses the durable outbox and the meme collection',async()=>{
 const f=await fixture({offline:true});try{
  f.w.NPMemes.open();f.w._qcQueueFiles([new File(['png'],'meme.png',{type:'image/png'})]);await f.w.qcSave();
  const op=(await f.W.operations())[0];assert.equal(op.path,'/api/records/with-attachments');assert.equal(op.body.type,'note');assert.equal(op.body.collection,'memes');assert.equal(op.body.text,'');assert.equal(op.files[0].name,'meme.png');assert.equal(f.W.drafts()['qc-overlay:meme:new'],undefined);await delay(40);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('legacy unfinished meme uploads can still finish and keep existing record identity',async()=>{
 const server=state();server.id=10;server.notes=[{id:1,text:'Старый мем',collection:'memes',attachments:[{id:'a',name:'m.png',mime:'image/png'}]}];const f=await fixture({server});try{
  await f.w.showTab('memes');f.w.NPMemes.open();f.type('qc-text','Новый текстовый мем');await f.w.qcSave();await delay(30);
  assert.equal(server.notes.at(-1).collection,'memes');assert.equal(server.notes.at(-1).text,'Новый текстовый мем');assert.equal(f.w._qcMode,null);
  f.w._notesCache=server.notes;f.w.editNote(1);assert.equal(f.w._qcMode,'meme');assert.equal(f.$('qc-tags-wrap').style.display,'none');assert.equal(f.w._qcAttachTarget().rec.id,1);f.type('qc-text','Исправленная подпись');await f.w.qcSave();await delay(30);
  assert.equal(server.notes[0].collection,'memes');assert.equal(server.notes[0].text,'Исправленная подпись');assert.equal(server.notes[0].attachments.length,1);assert.equal(f.$('meme-1'),null);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('image clipboard receives a promised PNG blob during the click and never copies a URL as an image',async()=>{
 const f=await fixture();try{
  let written;f.w.ClipboardItem=class {constructor(data){this.data=data;}};Object.defineProperty(f.w.navigator,'clipboard',{value:{write:async values=>{written=values;}},configurable:true});
  await f.w.NPMemes.copy(onlineMeme());assert.ok(written);assert.deepEqual(Object.keys(written[0].data),['image/png']);const blob=await written[0].data['image/png'];assert.equal(blob.type,'image/png');
  assert.equal(f.server.mediaRequests.at(-1).params.as_png,'true');assert.equal(f.server.mediaRequests.at(-1).cache,'no-store');assert.ok(f.toasts.includes('Картинка скопирована'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('an opened image warms one real PNG and the first copy click writes the ready Blob immediately',async()=>{
 const server=state();server.internetMemes=[onlineMeme()];const f=await fixture({server});try{
  let written,calls=0;f.w.ClipboardItem=class{constructor(data){this.data=data;}};
  Object.defineProperty(f.w.navigator,'clipboard',{value:{write:async values=>{calls++;written=values[0].data['image/png'];assert.ok(written instanceof Blob);}},configurable:true});
  await f.w.showTab('memes');assert.equal(server.mediaRequests,undefined);
  f.$('meme-1').querySelector('img').click();await delay(15);
  const button=f.$('online-meme-view').querySelector('[data-meme-copy]');const pending=button.onclick();
  assert.equal(calls,1);assert.equal(f.w.document.activeElement,button);await pending;
  assert.equal(written.type,'image/png');assert.equal(await written.text(),'media bytes');
  assert.equal(server.mediaRequests.length,1);assert.equal(button.disabled,false);assert.ok(f.toasts.includes('Картинка скопирована'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('slow image copying has one request and one clipboard write despite repeated taps',async()=>{
 const server=state();server.internetMemes=[onlineMeme()];let release;
 server.mediaResponse=()=>new Promise(resolve=>{release=()=>resolve(new Response('actual bytes',{headers:{'Content-Type':'image/png'}}));});
 const f=await fixture({server});try{
  let writes=0;f.w.ClipboardItem=class{constructor(data){this.data=data;}};
  Object.defineProperty(f.w.navigator,'clipboard',{value:{write:async values=>{writes++;await values[0].data['image/png'];}},configurable:true});
  await f.w.showTab('memes');const button=f.$('meme-1').querySelector('[data-meme-copy]');
  const first=button.onclick(),second=button.onclick();assert.equal(first,second);assert.equal(writes,1);
  assert.equal(button.disabled,true);assert.equal(button.textContent,'Копирую…');await delay(5);assert.equal(server.mediaRequests.length,1);
  release();await first;assert.equal(button.disabled,false);assert.equal(button.textContent,'Копировать картинку');assert.equal(f.toasts.filter(x=>x==='Картинка скопирована').length,1);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('first-click clipboard permission completion retries once with real bytes and denial never claims success',async()=>{
 const server=state();server.internetMemes=[onlineMeme()];const f=await fixture({server});try{
  let calls=0;f.w.ClipboardItem=class{constructor(data){this.data=data;}};
  Object.defineProperty(f.w.navigator,'permissions',{value:{query:async()=>({state:'granted'})},configurable:true});
  Object.defineProperty(f.w.navigator,'clipboard',{value:{write:async values=>{calls++;if(calls===1)throw new f.w.DOMException('first permission pending','NotAllowedError');assert.ok(values[0].data['image/png'] instanceof Blob);}},configurable:true});
  await f.w.showTab('memes');await f.$('meme-1').querySelector('[data-meme-copy]').onclick();assert.equal(calls,2);assert.ok(f.toasts.includes('Картинка скопирована'));
  f.toasts.length=0;calls=0;Object.defineProperty(f.w.navigator,'permissions',{value:{query:async()=>({state:'denied'})},configurable:true});
  await f.$('meme-1').querySelector('[data-meme-copy]').onclick();assert.equal(calls,1);assert.equal(f.toasts.some(x=>x==='Картинка скопирована'),false);assert.ok(f.toasts.some(x=>x.includes('Доступ к буферу закрыт')));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('video page previews use allowlisted players on demand and release them on hide or a new player',async()=>{
 const server=state();server.internetMemes=[{...onlineMeme(2,'video'),direct:false,embed_url:'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?playsinline=1&tgauth=leak'},onlineMeme(3,'video')];const f=await fixture({server});try{
  await f.w.showTab('memes');assert.equal(f.$('memes-gallery').querySelector('iframe'),null);
  await f.w.NPMemes.play(f.w.NPMemes.items[0],f.$('meme-2'));const frame=f.$('meme-2').querySelector('iframe');assert.ok(frame);
  assert.equal(frame.src,'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?playsinline=1');assert.doesNotMatch(frame.src,/tgauth|signed|token=/);
  assert.equal(frame.getAttribute('sandbox'),'allow-scripts allow-same-origin allow-presentation');assert.equal(frame.allowFullscreen,true);assert.equal(server.mediaRequests,undefined);
  assert.equal([...f.$('meme-2').querySelectorAll('button')].some(b=>b.textContent==='Скачать у источника'),true);
  await f.w.NPMemes.play(f.w.NPMemes.items[1],f.$('meme-3'));assert.equal(f.$('memes-gallery').querySelector('iframe'),null);assert.equal(frame.hasAttribute('src'),false);assert.ok(f.$('meme-2').querySelector('img'));assert.ok(f.$('meme-3').querySelector('video'));
  const video=f.$('meme-3').querySelector('video');video.dispatchEvent(new f.w.Event('error'));assert.match(f.$('meme-3').querySelector('.meme-status').textContent,/не загрузилось/);
  await f.w.showTab('notes');assert.equal(video.hasAttribute('src'),false);assert.equal(f.$('memes-gallery').children.length,0);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('late video resolution cannot replace a newer player and untrusted frame URLs are refused',async()=>{
 const server=state();server.internetMemes=[{...onlineMeme(2,'video'),direct:false},{...onlineMeme(3,'video'),direct:false,embed_url:'https://player.vimeo.com/video/76979871?playsinline=1'}];let release;
 server.resolveMeme=()=>new Promise(resolve=>{release=()=>resolve({ok:true,url:'https://example.org/video.mp4',token:'video'});});const f=await fixture({server});try{
  await f.w.showTab('memes');const pending=f.w.NPMemes.play(f.w.NPMemes.items[0],f.$('meme-2'));await delay(5);await f.w.NPMemes.play(f.w.NPMemes.items[1],f.$('meme-3'));release();await pending;
  assert.equal(f.$('meme-2').querySelector('video'),null);assert.ok(f.$('meme-3').querySelector('iframe'));
  await f.w.NPMemes.play({...onlineMeme(4,'video'),embed_url:'https://evil.example/player'},f.$('meme-2'));assert.equal(f.$('memes-gallery').querySelector('iframe'),null);assert.match(f.$('meme-2').querySelector('.meme-status').textContent,/не поддерживает/);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('unsupported video clipboard reports the limitation and link copying contains no Telegram credentials',async()=>{
 const f=await fixture();try{
  let written,files=0;f.w.ClipboardItem=class {static supports(){return false;}};Object.defineProperty(f.w.navigator,'clipboard',{value:{write:async()=>files++,writeText:async text=>{written=text;}},configurable:true});
  const item=onlineMeme(2,'video');await f.w.NPMemes.copy(item);assert.equal(files,0);assert.ok(f.toasts.some(x=>x.includes('не копирует видеофайлы')));
  await f.w.NPMemes.copyLink(item);assert.equal(written,item.url);assert.doesNotMatch(written,/tgauth|signed|token=/);assert.ok(f.toasts.includes('Ссылка скопирована'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('video file clipboard is offered only when supported and receives actual video bytes',async()=>{
 const server=state();server.internetMemes=[onlineMeme(2,'video')];server.mediaMime='video/mp4';const f=await fixture({server});try{
  await f.w.showTab('memes');assert.equal([...f.$('meme-2').querySelectorAll('button')].some(b=>b.textContent==='Копировать видео'),false);
  let written;f.w.ClipboardItem=class {constructor(data){this.data=data;}static supports(mime){return mime==='video/mp4';}};Object.defineProperty(f.w.navigator,'clipboard',{value:{write:async values=>{written=values;await values[0].data['video/mp4'];}},configurable:true});
  f.w.NPMemes.render();const copy=[...f.$('meme-2').querySelectorAll('button')].find(b=>b.textContent==='Копировать видео');assert.ok(copy);await copy.onclick();
  const blob=await written[0].data['video/mp4'];assert.equal(blob.type,'video/mp4');assert.equal(await blob.text(),'media bytes');assert.ok(f.toasts.includes('Видео скопировано'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('original GIF/video downloads preserve media type and temporary blob URLs are revoked',async()=>{
 const f=await fixture();try{
  let filename,revoked=0;f.w.HTMLAnchorElement.prototype.click=function(){filename=this.download;};f.w.URL.revokeObjectURL=()=>{revoked++;};
  f.server.mediaMime='image/gif';await f.w.NPMemes.download(onlineMeme(1,'gif'));assert.equal(filename,'meme.gif');assert.equal(f.server.mediaRequests.at(-1).params.download,'true');
  f.server.mediaMime='video/webm';await f.w.NPMemes.download(onlineMeme(2,'video'));assert.equal(filename,'meme.webm');await delay(1100);assert.equal(revoked,2);
  assert.equal((await f.W.operations()).length,0);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('mobile Telegram uses native download with an authenticated local URL',async()=>{
 const f=await fixture();try{
  let downloaded;f.w.Telegram.WebApp.platform='android';f.w.Telegram.WebApp.downloadFile=(data)=>{downloaded=data;};
  await f.w.NPMemes.download(onlineMeme(2,'video'));assert.equal(downloaded.file_name,'meme.mp4');const url=new URL(downloaded.url);assert.equal(url.origin,'https://miniapp.test');assert.equal(url.searchParams.get('tgauth'),'signed');
  assert.equal(f.server.mediaRequests,undefined);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('video media is requested only after play and unavailable source pages report a real failure',async()=>{
 const server=state();server.internetMemes=[{...onlineMeme(2,'video'),direct:false}];const f=await fixture({server});try{
  await f.w.showTab('memes');assert.equal(f.$('meme-2').querySelector('video'),null);const button=[...f.$('meme-2').querySelectorAll('button')].find(b=>b.textContent==='Смотреть');await button.onclick();
  const video=f.$('meme-2').querySelector('video');assert.ok(video);assert.equal(video.preload,'metadata');assert.equal(video.controls,true);assert.equal(new URL(video.src).searchParams.get('token'),'resolved-video');
  server.resolveMeme=()=>({ok:false,error:'Источник не отдаёт видеофайлом'});await f.w.NPMemes.download({...onlineMeme(3,'video'),direct:false});assert.ok(f.toasts.some(x=>x.includes('не отдаёт видеофайлом')));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('online results are released when leaving the tab and do not reopen offline',async()=>{
 const server=state();server.internetMemes=[onlineMeme()];const f=await fixture({server});await f.w.showTab('memes');const storage=f.saved(),db=f.db;
 await f.w.showTab('notes');assert.equal(f.w.NPMemes.items.length,0);assert.equal(f.$('memes-gallery').children.length,0);const count=server.onlineRequests.length;await f.w.loadMemes();assert.equal(server.onlineRequests.length,count);await f.close();
 const r=await fixture({server,storage,db,offline:true});try{await r.w.showTab('memes');assert.equal(r.$('meme-1'),null);assert.match(r.$('memes-status').textContent,/нужна связь/);assert.deepEqual(r.errors,[]);}finally{await r.close();}
});
test('old meme metadata caches are removed without touching unsent uploads or ordinary record caches',async()=>{
 const f=await fixture();const prefix='npcore_workspace_v1:507121583:';await workspaceEntries(f,{id:prefix+'cache:/api/memes',uid:507121583,kind:'read-cache',data:[{collection:'memes',text:'Старый кэш'}]});
 await workspaceEntries(f,{id:prefix+'cache:/api/notes',uid:507121583,kind:'read-cache',data:[{id:1,text:'Моя заметка'}]});
 await workspaceEntries(f,{id:prefix+'files',uid:507121583,kind:'draft-files',qc:{},items:[],files:[]});
 await f.W.clearLegacyMemeCache();const entries=await workspaceEntries(f);assert.equal(entries.some(e=>e.id===prefix+'cache:/api/memes'),false);assert.equal(entries.some(e=>e.id===prefix+'cache:/api/notes'),true);assert.equal(entries.some(e=>e.kind==='draft-files'),true);await f.close();
});
test('late feed responses and leaving the tab cannot restore stale internet results',async()=>{
  const server=state();let resolve;const f=await fixture({server});try{
   server.onlineFeed=()=>new Promise(r=>{resolve=r;});
   const first=f.w.showTab('memes');
   await waitFor(()=>typeof resolve==='function','First meme feed request did not start');
   const resolveFirst=resolve;
   server.onlineFeed=()=>({ok:true,items:[onlineMeme(2)],exhausted:true});
   await f.w.NPMemes.enter();
   resolveFirst({ok:true,items:[onlineMeme(1)],exhausted:true});
   await first;
   assert.ok(f.$('meme-2'));assert.equal(f.$('meme-1'),null);
   resolve=undefined;
   server.onlineFeed=()=>new Promise(r=>{resolve=r;});
   const late=f.w.NPMemes.enter();
   await waitFor(()=>typeof resolve==='function','Second meme feed request did not start');
   await f.w.showTab('notes');
   resolve({ok:true,items:[onlineMeme(3)],exhausted:true});
   await late;
   assert.equal(f.w.NPMemes.items.length,0);assert.equal(f.$('meme-3'),null);assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
});
test('feed appends unique batches and a server error preserves already loaded memes',async()=>{
  const server=state();let page=0;
  server.onlineFeed=()=>{
   const batch=++page;
   return {ok:true,items:Array.from({length:24},(_,i)=>onlineMeme(batch*100+i)),exhausted:false,page:batch};
  };
  const f=await fixture({server});try{
   await f.w.showTab('memes');assert.equal(f.w.NPMemes.items.length,24);
   assert.equal(f.$('memes-gallery').querySelectorAll('.meme-card').length,24);
   await f.w.NPMemes.loadMore();assert.equal(f.w.NPMemes.items.length,48);
   assert.equal(f.$('memes-gallery').querySelectorAll('.meme-card').length,48);
   assert.ok(f.$('meme-100'));assert.ok(f.$('meme-200'));
   server.onlineFeed=()=>({ok:false,error:'Поиск недоступен'});
   await f.w.NPMemes.loadMore();
   assert.equal(f.w.NPMemes.items.length,48);
   assert.equal(f.$('memes-feed-retry').hidden,false);
   assert.match(f.$('memes-feed-status').textContent,/Ошибка загрузки/);
   assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
});
test('system groups polling failures with their cause and safe wrapping',async()=>{
 const f=await fixture();
 try{
  const html=f.w._renderSystem({services:[],system:{},healthchecks:{},errors:[{
   src:'TG',text:'Exception happened while polling updates.',detail:'telegram.error.NetworkError: <proxy refused>',
   time:'2026-10-10 12:43:02',count:8
  }],ts:'2026-10-10'});
  const host=f.w.document.createElement('div');host.innerHTML=html;
  const row=host.querySelector('.sys-err');
  assert.match(row.textContent,/повторов: 8/);assert.match(row.textContent,/12:43/);
  assert.match(row.textContent,/NetworkError: <proxy refused>/);
  assert.equal(row.querySelector('proxy'),null);assert.equal(row.style.overflowWrap,'anywhere');
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('foreground retry reaches the server despite a stale browser offline flag',async()=>{
 const f=await fixture({offline:true});try{
  await post(f,'/api/shop',{text:'Хлеб, молоко, вода'});const token=(await f.W.operations())[0].token;
  f.server.reachable=true;assert.equal(f.w.navigator.onLine,false);
  f.w.dispatchEvent(new f.w.Event('focus'));
  await waitFor(async()=> (await f.W.operations()).length===0 && !/очередь/.test(f.$('workspace-drafts').textContent),'Foreground retry did not clear the queue and update its badge');
  assert.equal((await f.W.operations()).length,0);assert.equal(f.server.shop.length,1);
  assert.equal(f.server.envelopes[0].request_id,token);
  assert.match(f.$('workspace-drafts').textContent,/Мои черновики/);assert.doesNotMatch(f.$('workspace-drafts').textContent,/очередь/);
 }finally{await f.close();}
});

test('one invalid queued record cannot block the next independent record',async()=>{
 const f=await fixture({offline:true});try{
  await post(f,'/api/shop',{text:'INVALID'});await post(f,'/api/shop',{text:'Купить хлеб'});
  f.w.navigator.onLine=true;await f.W.flush();
  const remaining=await f.W.operations();assert.equal(remaining.length,1);assert.equal(remaining[0].state,'error');
  assert.equal(f.server.shop.length,1);assert.equal(f.server.shop[0].text,'Купить хлеб');
 }finally{await f.close();}
});

test('send now retries the chosen record instead of a failing head of the queue',async()=>{
 const f=await fixture({offline:true});try{
  await post(f,'/api/shop',{text:'Первый'});await post(f,'/api/shop',{text:'Второй'});const ops=await f.W.operations();
  f.server.reachable=true;f.server.workspaceTransport=async opt=>{
   const envelope=JSON.parse(opt.body);assert.equal(envelope.request_id,ops[1].token);
   return new Response(JSON.stringify({ok:true,id:77}),{headers:{'Content-Type':'application/json'}});
  };
  await f.W.showDrafts();const row=Array.from(f.w.document.querySelectorAll('[data-operation-id]')).find(x=>x.dataset.operationId===ops[1].id);
  await row.querySelector('[data-retry]').onclick();
  assert.deepEqual((await f.W.operations()).map(x=>x.token),[ops[0].token]);assert.equal(row.isConnected,false);
  assert.ok(f.toasts.includes('Запись отправлена'));
 }finally{await f.close();}
});

test('queue removal confirms inside the app, preserves cancellation and needs no native confirm',async()=>{
 const f=await fixture({offline:true});try{
  let confirms=0;f.w.confirm=()=>{confirms++;return false;};
  await post(f,'/api/shop',{text:'Удалить'});await post(f,'/api/shop',{text:'Оставить'});const ops=await f.W.operations();
  await f.W.showDrafts();const row=Array.from(f.w.document.querySelectorAll('[data-operation-id]')).find(x=>x.dataset.operationId===ops[0].id);
  const remove=Array.from(row.querySelectorAll('button')).find(x=>x.textContent==='Удалить из очереди');
  remove.click();assert.ok(row.querySelector('[data-remove-confirm]'));assert.equal((await f.W.operations()).length,2);
  Array.from(row.querySelectorAll('button')).find(x=>x.textContent==='Оставить').click();assert.equal(row.querySelector('[data-remove-confirm]'),null);
  remove.click();await row.querySelector('[data-remove-operation]').onclick();
  assert.equal(confirms,0);assert.equal(row.isConnected,false);assert.equal((await f.W.operations()).length,1);assert.match(f.$('workspace-drafts').textContent,/очередь 1/);
  f.w.navigator.onLine=true;await f.W.flush();assert.deepEqual(f.server.shop.map(x=>x.text),['Оставить']);
 }finally{await f.close();}
});

test('removing an attachment request releases its persisted file bytes without affecting drafts',async()=>{
 const f=await fixture({offline:true});try{
  await f.w.qcOpen('note');f.type('qc-text','Мой отдельный черновик');f.w.qcClose();
  const fd=new f.w.FormData();fd.append('record',JSON.stringify({type:'note',text:'',request_id:'queue-remove-files-0001'}));fd.append('files',new File(['saved bytes'],'a.txt',{type:'text/plain'}));
  await f.w.fetch('/api/records/with-attachments',{method:'POST',body:fd});const op=(await f.W.operations())[0];assert.equal(await op.files[0].file.text(),'saved bytes');
  await f.W.removeOperation(op.id);assert.equal((await f.W.operations()).length,0);assert.match(JSON.stringify(f.W.drafts()),/Мой отдельный черновик/);
  f.w.navigator.onLine=true;await f.W.flush();assert.equal(f.server.notes.length,0);
 }finally{await f.close();}
});

for(const outcome of ['failure','success'])test('late '+outcome+' cannot restore a removed in-flight request',async()=>{
 const f=await fixture({offline:true});try{
  await post(f,'/api/shop',{text:'Запрос в полёте'});const op=(await f.W.operations())[0];let release,started;
  const began=new Promise(r=>started=r);f.server.reachable=true;
  f.server.workspaceTransport=opt=>new Promise((resolve,reject)=>{started(opt.signal);release=()=>outcome==='failure'?reject(Error('late failure')):resolve(new Response(JSON.stringify({ok:true,id:8}),{headers:{'Content-Type':'application/json'}}));});
  const flush=f.W.flush();const signal=await began;await f.W.showDrafts();await f.W.removeOperation(op.id);assert.equal(signal.aborted,true);
  release();await flush;assert.equal((await f.W.operations()).length,0);assert.equal(f.w.document.querySelector('[data-operation-id]'),null);
  f.server.workspaceTransport=null;await f.W.flush();assert.equal(f.server.shop.length,0);
 }finally{await f.close();}
});

test('automatic and repeated manual sends share a single request with the original receipt key',async()=>{
 const f=await fixture({offline:true});try{
  await post(f,'/api/shop',{text:'Один раз'});const op=(await f.W.operations())[0];let release,started,calls=0;
  const began=new Promise(r=>started=r);f.server.reachable=true;
  f.server.workspaceTransport=opt=>{calls++;assert.equal(JSON.parse(opt.body).request_id,op.token);started();return new Promise(r=>release=()=>r(new Response(JSON.stringify({ok:true,id:8}),{headers:{'Content-Type':'application/json'}})));};
  const flush=f.W.flush();await began;await f.W.showDrafts();assert.equal(f.w.document.querySelector('[data-retry]').disabled,true);
  const one=f.W.retryOperation(op.id),two=f.W.retryOperation(op.id);await delay(10);assert.equal(calls,1);
  release();await Promise.all([flush,one,two]);assert.equal((await f.W.operations()).length,0);assert.equal(calls,1);
 }finally{await f.close();}
});

test('queue removal cannot delete another account operation or non-operation draft files',async()=>{
 const f=await fixture({offline:true});try{
  await post(f,'/api/shop',{text:'Моё'});const mine=(await f.W.operations())[0];
  const db=await new Promise((resolve,reject)=>{const r=f.db.open('npcore_workspace_v1');r.onsuccess=()=>resolve(r.result);r.onerror=reject;});
  const other={...mine,id:'npcore_workspace_v1:333:op:other',uid:333};
  await new Promise((resolve,reject)=>{const tx=db.transaction('entries','readwrite');tx.objectStore('entries').put(other);tx.oncomplete=resolve;tx.onerror=reject;});
  await f.W.removeOperation(other.id);await f.W.removeOperation('npcore_workspace_v1:507121583:files');
  const saved=await new Promise((resolve,reject)=>{const tx=db.transaction('entries');const r=tx.objectStore('entries').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=reject;});db.close();
  assert.ok(saved.some(x=>x.id===other.id));assert.ok(saved.some(x=>x.kind==='draft-files'));assert.equal((await f.W.operations()).length,1);
  f.w.Telegram.WebApp.initDataUnsafe.user.id=333;await assert.rejects(f.W.removeOperation(mine.id),/Открыть приложение/);
 }finally{await f.close();}
});

test('an active server receipt does not block subsequent records and keeps its original key',async()=>{
 const f=await fixture({offline:true});try{
  await post(f,'/api/shop',{text:'В обработке'});await post(f,'/api/shop',{text:'Следующий'});const [first,second]=await f.W.operations();
  f.server.reachable=true;const keys=[];f.server.workspaceTransport=async opt=>{
   const body=JSON.parse(opt.body);keys.push(body.request_id);
   return new Response(JSON.stringify(body.request_id===first.token?{ok:false,processing:true,error:'Запрос обрабатывается'}:{ok:true,id:2}),{status:body.request_id===first.token?202:200,headers:{'Content-Type':'application/json'}});
  };
  await f.W.showDrafts();await f.W.flush();assert.deepEqual(keys,[first.token,second.token]);
  const remaining=await f.W.operations();assert.equal(remaining.length,1);assert.equal(remaining[0].token,first.token);assert.equal(remaining[0].state,'waiting');
  assert.equal(f.w.document.querySelectorAll('[data-operation-id]').length,1);assert.match(f.w.document.querySelector('[data-operation-summary]').textContent,/Запрос обрабатывается/);
 }finally{await f.close();}
});

test('queue drawer updates correction controls after an automatic server rejection',async()=>{
 const f=await fixture({offline:true});try{
  await post(f,'/api/shop',{text:'INVALID'});await f.W.showDrafts();const row=f.w.document.querySelector('[data-operation-id]');assert.equal(row.querySelector('[data-correct]').hidden,true);
  f.w.navigator.onLine=true;await f.W.flush();assert.equal(row.querySelector('[data-correct]').hidden,false);await row.querySelector('[data-correct]').onclick();
  const input=row.querySelector('textarea');assert.ok(input);input.value='Исправлено';const save=Array.from(row.querySelectorAll('button')).find(x=>x.textContent==='Сохранить исправление');await save.onclick();
  assert.equal((await f.W.operations()).length,0);assert.equal(f.server.shop[0].text,'Исправлено');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('personal tabs hide only requested buttons, skip swipes and keep System accessible',async()=>{
 const f=await fixture();try {
  f.w.showTab('system');await delay(20);for (const id of ['today','system']) {const input=f.$('personal-tabs').querySelector('[data-tab-setting="'+id+'"]');assert.equal(input.checked,true);assert.equal(input.disabled,true);}
  f.w.showTab('notes');f.w.NPPersonal.change({hidden_tabs:['notes','memes','system','today']});await delay(20);
  assert.equal(f.w.eval('currentTab'),'system');assert.equal(f.w.document.querySelector('[data-tab="notes"]').classList.contains('np-tab-hidden'),true);assert.equal(f.w.document.querySelector('[data-tab="system"]').classList.contains('np-tab-hidden'),false);
  assert.deepEqual(f.server.uiPrefs.personal.hidden_tabs,['notes','memes']);f.w.showTab('reminders');
  assert.equal(typeof f.w._switchTabBy,'undefined');
  assert.equal(f.w.eval('currentTab'),'reminders');
  f.w.showTab('todos');
  assert.equal(f.w.eval('currentTab'),'todos');
  f.w.showTab('system');await delay(20);f.$('personal-tabs').querySelector('button').click();await delay(20);assert.equal(f.w.document.querySelectorAll('.np-tab-hidden').length,0);assert.equal(f.errors.length,0);
 }finally{await delay(50);await f.close();}
});
test('personal settings merge fields, restore on another device and retain guest permissions',async()=>{
 const server=state(),f=await fixture({server});let second,guest;try {
  f.w.NPPersonal.change({hidden_tabs:['game','map']});f.w.NPPersonal.change({rest_seconds:45});await waitFor(()=>server.uiPrefs.personal.rest_seconds===45,'Rest timer preference was not synced');assert.deepEqual(server.uiPrefs.personal,{hidden_tabs:['game','map'],rest_seconds:45});
  second=await fixture({server});assert.equal(second.w.document.querySelector('[data-tab="map"]').classList.contains('np-tab-hidden'),true);assert.equal(second.$('rest-seconds').value,'45');
  guest=await fixture({uid:333,server,storage:f.saved()});assert.equal(guest.w.document.querySelectorAll('.np-tab-hidden').length,0);assert.equal(guest.w.document.querySelector('[data-tab="system"]').style.display,'none');
  assert.equal(typeof guest.w._switchTabBy,'undefined');
  guest.w.showTab('reminders');
  assert.equal(guest.w.eval('currentTab'),'reminders');guest.W.captureAll();assert.equal(Object.keys(guest.W.drafts()).length,0);
 }finally{await delay(50);await f.close();second?.close();guest?.close();}
});
test('personal offline preferences survive reopening and stale reads cannot revert local edits',async()=>{
 const server=state(),f=await fixture({server});let reopened;try {
  f.w.navigator.onLine=false;f.w.NPPersonal.change({hidden_tabs:['memes']});const saved=f.saved();await f.close();reopened=await fixture({server,storage:saved,offline:true});assert.equal(reopened.w.document.querySelector('[data-tab="memes"]').classList.contains('np-tab-hidden'),true);
  reopened.w.navigator.onLine=true;await reopened.w.NPPersonal.sync();assert.deepEqual(server.uiPrefs.personal.hidden_tabs,['memes']);
  let resolve;server.uiPrefsRead=()=>new Promise(r=>{resolve=r;});const reading=reopened.w.NPPersonal.sync();await delay(10);reopened.w.NPPersonal.change({hidden_tabs:['map']});await delay(10);resolve({personal:{hidden_tabs:['memes'],rest_seconds:90},details:{}});await reading;
  assert.equal(reopened.w.document.querySelector('[data-tab="map"]').classList.contains('np-tab-hidden'),true);assert.equal(reopened.w.document.querySelector('[data-tab="memes"]').classList.contains('np-tab-hidden'),false);
 }finally{await delay(50);await f.close();reopened?.close();}
});
test('rest timer pauses exactly, uses a deadline, signals once and creates no drafts or reminders',async()=>{
 const f=await fixture();try {
  let now=100000;f.w.Date.now=()=>now;f.w.showTab('checks');await delay(20);assert.equal(f.$('rest-timer').style.display,'');f.$('rest-minutes').value='0';f.$('rest-seconds').value='10';f.$('rest-start').click();assert.equal(f.$('rest-countdown').textContent,'00:10');
  now+=3250;f.$('rest-pause').click();assert.equal(f.$('rest-countdown').textContent,'00:07');now+=60000;f.w.NPPersonal.tick();assert.equal(f.$('rest-countdown').textContent,'00:07');f.w.showTab('notes');assert.equal(f.$('rest-timer').style.display,'none');f.w.showTab('checks');assert.equal(f.$('rest-countdown').textContent,'00:07');
  f.$('rest-start').click();now+=6750;f.w.NPPersonal.tick();f.w.NPPersonal.tick();assert.equal(f.$('rest-countdown').textContent,'Отдых закончен');assert.equal(f.toasts.filter(x=>x.includes('Отдых закончен')).length,1);f.W.captureAll();assert.equal(Object.keys(f.W.drafts()).length,0);
  f.$('rest-start').click();now+=10000;f.w.NPPersonal.tick();assert.equal(f.toasts.filter(x=>x.includes('Отдых закончен')).length,2);f.$('rest-reset').click();assert.equal(f.$('rest-countdown').textContent,'Готов к отдыху');assert.equal(f.$('rest-pause').disabled,true);assert.equal(f.server.requests.some(([url,m])=>url==='/api/reminders'&&m==='POST'),false);
 }finally{await delay(50);await f.close();}
});
test('rest pause restores after reopening and invalid durations do not start a timer',async()=>{
 const server=state(),f=await fixture({server});let reopened;try {
  f.$('rest-minutes').value='0';f.$('rest-seconds').value='0';f.$('rest-start').click();assert.equal(f.$('rest-countdown').textContent,'Готов к отдыху');f.$('rest-seconds').value='60';f.$('rest-start').click();assert.equal(f.$('rest-countdown').textContent,'Готов к отдыху');
  f.$('rest-seconds').value='35';f.$('rest-start').click();f.$('rest-pause').click();await delay(20);reopened=await fixture({server,storage:f.saved()});assert.equal(reopened.$('rest-start').textContent,'Продолжить');assert.equal(reopened.$('rest-countdown').textContent,'00:35');assert.equal(reopened.$('rest-seconds').value,'35');
 }finally{await delay(50);await f.close();reopened?.close();}
});
test('Today shared list collapses and remembers state through refresh and another device',async()=>{
 const server=state(),f=await fixture({server});let second;try {
  const box=f.$('shared-widget');assert.equal(box.tagName,'DETAILS');assert.equal(box.open,true);box.open=false;await delay(20);await f.w.loadToday();assert.equal(f.$('shared-widget'),box);assert.equal(box.open,false);assert.equal(server.uiPrefs.details['shared-widget'],false);
  second=await fixture({server});assert.equal(second.$('shared-widget').open,false);second.w.showTab('notes');second.w.showTab('today');assert.equal(second.$('shared-widget').open,false);
 }finally{await delay(50);await f.close();second?.close();}
});
test('public transport sends selected coordinates to transit maps and never requests car routing',async()=>{
 const f=await fixture();try {
  f.w.loadMap();assert.deepEqual(Array.from(f.$('map-prof').options,o=>o.value),['driving-car','foot-walking','public-transport']);f.$('map-prof').value='public-transport';f.w.eval('_mapPts=[{lat:55.75,lon:37.61},{lat:55.8,lon:37.7}];');await f.w.mapRoute();assert.match(f.$('map-info').textContent,/Остановки и пересадки/);
  const links=[];f.w.Telegram.WebApp.openLink=url=>links.push(new URL(url));f.$('map-info').querySelectorAll('button').forEach(b=>b.click());assert.equal(links[0].searchParams.get('rtt'),'mt');assert.equal(links[0].searchParams.get('rtext'),'55.75,37.61~55.8,37.7');assert.equal(links[1].searchParams.get('travelmode'),'transit');assert.equal(f.server.requests.some(([url])=>url==='/api/map/route'),false);
  f.w.eval('_mapPts.push({lat:56,lon:38});');await f.w.mapRoute();assert.match(f.$('map-info').textContent,/две точки/);
 }finally{await delay(50);await f.close();}
});
test('image viewer puts Close after Download and removes copy on Desktop and Android',async()=>{
 for(const platform of ['tdesktop','android']) {const f=await fixture();try {
  f.w.Telegram.WebApp.platform=platform;f.w.ClipboardItem=class{};Object.defineProperty(f.w.navigator,'clipboard',{value:{write(){},writeText(){}}});f.w.openAttachLightbox('/api/attachments/test.png','test.png');const viewer=f.$('attach-lightbox'),buttons=Array.from(viewer.querySelectorAll('button'));
  assert.equal(buttons.length,4);assert.match(buttons[2].textContent,/Скачать/);assert.match(buttons[3].textContent,/Закрыть/);assert.equal(buttons[2].parentNode,buttons[3].parentNode);assert.doesNotMatch(viewer.textContent,/Копировать|Ссылка/);
  let download;f.w._attachSaveBlob=(...args)=>{download=args;};buttons[2].click();assert.deepEqual(download,['/api/attachments/test.png','test.png']);buttons[3].click();assert.equal(f.$('attach-lightbox'),null);
 }finally{await delay(50);await f.close();}}
});


test('Today restores from legacy local and server hidden settings without losing other preferences',async()=>{
 const server=state();server.uiPrefs.personal={hidden_tabs:['today','system','map'],rest_seconds:45};
 const storage={'np-personal-v1:507121583':JSON.stringify({prefs:{hidden_tabs:['today','system','map'],rest_seconds:45},pending:{}})};
 const f=await fixture({server,storage});try {
  assert.equal(f.w.eval('currentTab'),'today');
  for(const id of ['today','system']) assert.equal(f.w.document.querySelector('[data-tab="'+id+'"]').classList.contains('np-tab-hidden'),false);
  assert.equal(f.w.document.querySelector('[data-tab="map"]').classList.contains('np-tab-hidden'),true);
  assert.equal(f.$('rest-seconds').value,'45');
  const cached=JSON.parse(f.saved()['np-personal-v1:507121583']);assert.deepEqual(cached.prefs.hidden_tabs,['map']);
 }finally{await delay(50);await f.close();}
});


test('System tab settings collapse, remember state through refresh and restore on another device',async()=>{
 const server=state(),f=await fixture({server});let second;try {
  f.w.showTab('system');await delay(30);
  let section=f.$('personal-tabs-section');assert.equal(section.tagName,'DETAILS');assert.equal(section.open,false);
  assert.equal(f.$('personal-tabs').querySelector('p').textContent,'Система, Сегодня и Помощь всегда доступны');
  section.querySelector('summary').click();await delay(20);assert.equal(section.open,true);assert.equal(server.uiPrefs.details['personal-tabs-section'],true);
  const checkbox=section.querySelector('[data-tab-setting="memes"]');checkbox.checked=false;checkbox.dispatchEvent(new f.w.Event('change'));await delay(20);assert.equal(section.open,true);
  await f.w.loadSystem();section=f.$('personal-tabs-section');assert.equal(section.open,true);
  second=await fixture({server});second.w.showTab('system');await delay(30);assert.equal(second.$('personal-tabs-section').open,true);
  section.querySelector('summary').click();await delay(20);await f.w.loadSystem();assert.equal(f.$('personal-tabs-section').open,false);assert.equal(server.uiPrefs.details['personal-tabs-section'],false);
  f.w.showTab('notes');f.w.showTab('system');await delay(30);assert.equal(f.$('personal-tabs-section').open,false);
  f.W.captureAll();assert.equal(Object.keys(f.W.drafts()).length,0);
 }finally{await delay(50);await f.close();second?.close();}
});


test('System owner badge uses the IT emoji and displays the admin role as Пользователь without changing controls',async()=>{
 const server=state();server.users=[{id:507121583,name:'Никита',role:'owner',active:true},{id:333,name:'Администратор',role:'admin',active:true}];
 const f=await fixture({server});try {
  f.w.showTab('system');
  await waitFor(()=>f.$('users-box')?.querySelectorAll('.sys-row').length>=3,'System user rows did not load');
  const rows=f.$('users-box').querySelectorAll('.sys-row');assert.match(rows[0].textContent,/👨‍💻 владелец/);assert.doesNotMatch(f.$('users-box').textContent,/👑/);
  assert.equal(rows[0].querySelector('button.icon-btn.del'),null);assert.ok(rows[0].querySelector('button[aria-label="Изменить имя пользователя"]'));assert.match(rows[1].querySelector('span').textContent,/ · 333 · Пользователь · /);assert.ok(rows[1].querySelector('button[aria-label="Изменить имя пользователя"]'));assert.ok(rows[1].querySelector('button.icon-btn.del'));
 }finally{await delay(50);await f.close();}
});

test('central Help replaces System accordion and restores the formerly hidden Help tab',async()=>{
 const server=state();server.uiPrefs.personal.hidden_tabs=['help','map'];const f=await fixture({server});try {
  f.w.showTab('system');await delay(30);
  assert.equal(f.$('system-tab-help'),null);
  const helpTab=f.w.document.querySelector('.tab[data-tab="help"]');assert.equal(helpTab.classList.contains('np-tab-hidden'),false);
  assert.equal(f.$('personal-tabs').querySelector('[data-tab-setting="help"]').disabled,true);
  f.w.showTab('help');await waitFor(()=>f.$('np-help-guide'),'Central guide not shown');
  assert.equal(f.w.document.querySelectorAll('[data-help-id]').length,43);
  assert.equal(f.w.document.querySelectorAll('#np-help-guide img').length,0);
  f.W.captureAll();assert.equal(Object.keys(f.W.drafts()).length,0);
 }finally{await delay(50);await f.close();}
});

test('incoming private message monitoring is rendered and requested only for the creator',async()=>{
 for(const uid of [333,0,null,507121583]) {
  const f=await fixture({uid});
  try{
   f.$('system-list').innerHTML=f.w._renderSystem({});
   assert.equal(!!f.$('system-monitor'),uid===507121583);
   // Even a manually inserted switch or direct function call cannot issue a member request.
   if(!f.$('monitor-toggle'))f.$('system-list').insertAdjacentHTML('beforeend','<input id="monitor-toggle" type="checkbox" checked>');
   const before=f.server.requests.length;
   await f.w._loadMonitor();await f.w._saveMonitor();
   const requests=f.server.requests.slice(before).filter(([path])=>path==='/api/monitor');
   assert.equal(requests.length,uid===507121583?3:0);
   assert.equal((f.server.monitorWrites||[]).length,uid===507121583?1:0);
   assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
 }
});

const systemSections=['system-metrics-guide','system-aiops','system-errors','system-cache','system-integrity','system-monitor','system-metrics','system-users','system-update'];
test('System requested sections contain their content in independent collapsible blocks',async()=>{
 const server=state();server.users=[{id:507121583,name:'Никита',role:'owner',active:true}];server.system={errors:[{src:'TG',text:'Ошибка теста',detail:'<не HTML>',count:3}],ts:'2026-10-10 17:55'};
 server.metrics=[{ts:100,ram_used_pct:30,disk:20,load:0.1},{ts:200,ram_used_pct:40,disk:25,load:0.2}];
 const f=await fixture({server});try {
  f.w.showTab('system');await delay(100);
  for(const id of systemSections){const section=f.$(id);assert.equal(section.tagName,'DETAILS',id);assert.equal(section.parentNode,f.$('system-list'),id);assert.equal(section.open,false,id);assert.equal(section.firstElementChild.tagName,'SUMMARY',id);assert.equal(f.w.document.querySelectorAll('#'+id).length,1,id);}
  const children={'system-aiops':'aiops-box','system-errors':'selfcheck-result','system-integrity':'doctor-result','system-monitor':'monitor-toggle','system-metrics':'metrics-chart','system-users':'users-box'};
  for(const [section,child]of Object.entries(children))assert.equal(f.$(child).closest('details').id,section);
  assert.equal(f.$('system-errors').querySelector('.sys-err').closest('details').id,'system-errors');assert.match(f.$('system-errors').textContent,/Ошибка теста/);assert.equal(f.$('system-errors').querySelector('не'),null);
  assert.ok(f.$('metrics-chart').querySelector('svg'));assert.match(f.$('system-users').textContent,/👨‍💻 владелец/);assert.match(f.$('system-update').textContent,/Обновлено: 2026-10-10 17:55/);
  assert.doesNotMatch(f.$('system-cache').textContent,/Порядок вкладок|Как было/);assert.equal(f.$('system-list').querySelector('[onclick="tabOrderReset()"]'),null);assert.ok(f.$('system-cache').querySelector('button'));
  assert.equal(f.errors.length,0);
 }finally{await delay(50);await f.close();}
});

test('System fold states remain independent across refresh and devices, including user reload',async()=>{
 const server=state(),f=await fixture({server});let second;try {
  f.w.showTab('system');await delay(40);const opened=systemSections.filter((id,i)=>i%2===0||id==='system-users');
  for(const id of opened)f.$(id).querySelector('summary').click();await delay(30);
  await f.w.loadSystem();await delay(30);for(const id of systemSections)assert.equal(f.$(id).open,opened.includes(id),id);
  const users=f.$('system-users');await f.w.loadUsers();assert.equal(f.$('system-users'),users);assert.equal(users.open,true);
  second=await fixture({server});second.w.showTab('system');await delay(40);for(const id of systemSections)assert.equal(second.$(id).open,opened.includes(id),id);
  f.$('system-users').querySelector('summary').click();await delay(20);await f.w.loadUsers();assert.equal(users.open,false);assert.equal(server.uiPrefs.details['system-users'],false);
  f.W.captureAll();assert.equal(Object.keys(f.W.drafts()).length,0);
 }finally{await delay(50);await f.close();second?.close();}
});

test('System controls and timestamp refresh stay functional inside collapsed sections',async()=>{
 const server=state(),f=await fixture({server});try {
  f.w.showTab('system');await delay(80);
  const actions=[];f.w.sysSelfCheck=()=>actions.push('check');f.w.sysErrorsClear=()=>actions.push('clear-errors');f.w.doctorFix=()=>actions.push('doctor');f.w.cacheClearAll=()=>actions.push('cache');
  f.$('system-errors').querySelector('summary').click();f.$('system-errors').querySelectorAll('button')[0].click();f.$('system-errors').querySelectorAll('button')[1].click();
  f.$('system-integrity').querySelector('summary').click();f.$('system-integrity').querySelector('button').click();assert.deepEqual(actions,['check','clear-errors','doctor']);
  f.$('system-monitor').querySelector('summary').click();f.$('monitor-toggle').click();await delay(20);assert.deepEqual(server.monitorWrites,[{enabled:true}]);assert.equal(f.$('monitor-toggle').checked,true);
  f.$('system-users').querySelector('summary').click();f.$('user-id').value='444';f.$('user-name').value='Участник';f.$('users-box').querySelector('button').click();await delay(20);assert.deepEqual(server.usersWrites,[{id:'444',name:'Участник'}]);assert.equal(f.$('system-users').open,true);
  f.$('system-cache').querySelector('summary').click();await delay(20);f.$('system-cache').querySelector('button').click();await delay(40);assert.equal(actions.at(-1),'cache');assert.equal(f.$('system-cache').open,true);
  f.$('system-update').querySelector('summary').click();await delay(20);server.system={ts:'2026-10-10 18:00',errors:[]};f.$('system-update').querySelector('a').click();await delay(40);assert.match(f.$('system-update').textContent,/Обновлено: 2026-10-10 18:00/);assert.equal(f.$('system-update').open,true);assert.equal(f.errors.length,0);
 }finally{await delay(50);await f.close();}
});

const taskCards=f=>[...f.$('todos-list').querySelectorAll('.card')].map(card=>Number(card.id.slice(5)));
test('completed tasks are below ALL open lists in both created directions and planning sort',async()=>{
 const server=state();server.todos=[{id:9,text:'Готовая дома',done:true,list:'default'},{id:1,text:'Дома',list:'default'},{id:2,text:'Работа',list:'Работа'},{id:10,text:'Готовая работа',done:true,list:'Работа'}];
 const f=await fixture({server});try{
  for(const mode of ['created','plan','manual'])for(const dir of ['asc','desc']){
   f.w.localStorage.setItem('todos_plan_sort',mode);f.w._todosSortDir=dir;await f.w.loadTodos();
   const cards=taskCards(f);assert.ok(cards.indexOf(1)<cards.indexOf(9));assert.ok(cards.indexOf(2)<cards.indexOf(9));assert.ok(cards.indexOf(1)<cards.indexOf(10));assert.ok(cards.indexOf(2)<cards.indexOf(10));
   assert.equal(f.$('todo-'+cards[0]).querySelector('[data-direction="-1"]').disabled,true);
   assert.equal(f.$('todo-'+cards[1]).querySelector('[data-direction="1"]').disabled,true);
   assert.equal(f.$('todo-'+cards[2]).querySelector('[data-direction="-1"]').disabled,true);
   assert.equal(f.$('todo-'+cards[3]).querySelector('[data-direction="1"]').disabled,true);
  }
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('vertical movement switches to saved manual order and survives fresh session/device, completion and new records',async()=>{
 const server=state();server.todos=[{id:1,text:'Дом',list:'default'},{id:2,text:'Работа',list:'Работа'},{id:3,text:'Выполненная',done:true,list:'default'},{id:4,text:'Выполненная работа',done:true,list:'Работа'}];
 const f=await fixture({server});let saved;
 try{
  await f.w.showTab('todos');await f.w.loadTodos();assert.deepEqual(taskCards(f),[1,2,3,4]);
  await f.w.NPRecords.moveTask(2,-1);assert.deepEqual(taskCards(f),[2,1,3,4]);
  assert.equal(f.w.localStorage.getItem('todos_plan_sort'),'manual');assert.deepEqual(server.orderWrites[0].ids,[2,1,3,4]);
  assert.equal(f.w.document.activeElement.closest('.card').id,'todo-2');
  await f.w.NPRecords.moveTask(3,1);assert.deepEqual(taskCards(f),[2,1,4,3]);
  await f.w.NPRecords.moveTask(1,1);assert.equal(server.orderWrites.length,2); // completion boundary
  const event=new f.w.Event('touchstart',{bubbles:true});Object.defineProperty(event,'touches',{value:[{clientX:50,clientY:50}]});f.$('todo-1').querySelector('.todo-move').dispatchEvent(event);await delay(520);assert.equal(!!f.w._selMode,false);
  saved=f.saved();assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
 for(const storage of [saved,{}]){
  const fresh=await fixture({server,storage});try{await fresh.w.loadTodos();assert.deepEqual(taskCards(fresh),[2,1,4,3]);assert.equal(fresh.w.NPRecords.taskOrderMode(server.todos),'manual');}finally{await fresh.close();}
 }
 server.todos.find(t=>t.id===2).done=true;server.todos.push({id:5,text:'Новая',list:'default'});
 const fresh=await fixture({server,storage:saved});try{await fresh.w.loadTodos();assert.deepEqual(taskCards(fresh),[5,1,2,4,3]);}finally{await fresh.close();}
});

test('failed, offline and overlapping moves never claim a saved order or create a draft',async()=>{
 const server=state();server.todos=[{id:1,text:'Один'},{id:2,text:'Два'}];const f=await fixture({server});
 try{
  await f.w.showTab('todos');await f.w.loadTodos();const before=taskCards(f);
  server.orderWrite=()=> 'Задачи изменились';await f.w.NPRecords.moveTask(before[0],1);
  assert.deepEqual(taskCards(f),before);assert.equal(f.w.localStorage.getItem('todos_plan_sort'),null);assert.match(f.toasts.at(-1),/Задачи изменились/);
  f.w.navigator.onLine=false;await f.w.NPRecords.moveTask(before[0],1);assert.match(f.toasts.at(-1),/нужна связь/);assert.equal(server.orderWrites.length,1);
  f.w.navigator.onLine=true;let release;server.orderWrite=()=>new Promise(r=>release=r);
  const moving=f.w.NPRecords.moveTask(before[0],1);await delay(10);assert.ok([...f.$('todos-list').querySelectorAll('.todo-move')].every(b=>b.disabled));
  await f.w.NPRecords.moveTask(before[1],-1);assert.equal(server.orderWrites.length,2);release();await moving;
  assert.deepEqual(taskCards(f),before.slice().reverse());f.W.captureAll();assert.equal(Object.keys(f.W.drafts()).length,0);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('late task order save never takes focus from a newly opened editor or another tab',async()=>{
 for(const otherTab of [false,true]){
  const server=state();server.todos=[{id:1,text:'Один'},{id:2,text:'Два'}];let release;server.orderWrite=()=>new Promise(r=>release=r);
  const f=await fixture({server});try{
   await f.w.showTab('todos');await f.w.loadTodos();const moving=f.w.NPRecords.moveTask(2,1);await delay(10);
   if(otherTab)await f.w.showTab('notes');await f.w.qcOpen('note');f.type('qc-text','Моя новая заметка');f.$('qc-text').focus();
   release();await moving;assert.equal(f.w.document.activeElement,f.$('qc-text'));assert.equal(f.$('qc-text').value,'Моя новая заметка');assert.deepEqual(server.orderWrites[0].ids,[1,2]);assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
 }
});

test('task steps survive offline creation and reopening with stable IDs, edits retain completed steps',async()=>{
 const f=await fixture({offline:true});try {
  await f.w.qcOpen('todo');f.type('qc-text','Подготовиться');f.type('qc-subtasks','Документы\nБилеты');
  const steps=f.w.NPRecords.taskFields().subtasks;assert.equal(steps.length,2);assert.equal(new Set(steps.map(s=>s.id)).size,2);steps.forEach(s=>assert.match(s.id,/^[a-f0-9]{32}$/));
  f.w.qcClose();await f.w.qcOpen('todo');assert.equal(f.$('qc-subtasks').value,'Документы\nБилеты');assert.deepEqual(JSON.parse(JSON.stringify(f.w.NPRecords.taskFields().subtasks)),JSON.parse(JSON.stringify(steps)));
  await f.w.qcSave();await delay(20);const queue=await f.W.operations();assert.deepEqual(JSON.parse(JSON.stringify(queue[0].body.subtasks)),JSON.parse(JSON.stringify(steps)));
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
 const server=state();server.todos=[{id:1,text:'Задача',list:'default',done:false,_revision:'r1',subtasks:[{id:'a'.repeat(32),text:'Готовый шаг',done:true},{id:'b'.repeat(32),text:'Открытый шаг',done:false}]}];
 const g=await fixture({server});try {
  g.w.showTab('todos');await g.w.loadTodos();assert.match(g.$('todo-1').textContent,/1 из 2/);await g.w.editTodo(1);
  g.type('qc-subtasks','Готовый шаг с новым названием\nОткрытый шаг');const fields=g.w.NPRecords.taskFields();assert.equal(fields.subtasks[0].id,'a'.repeat(32));assert.equal(fields.subtasks[0].done,true);
  const saved=g.saved();const h=await fixture({server,storage:saved});try{await h.w.loadTodos();await h.w.editTodo(1);assert.equal(h.$('qc-subtasks').value,'Готовый шаг с новым названием\nОткрытый шаг');assert.equal(h.w.NPRecords.taskFields().subtasks[0].done,true);assert.deepEqual(h.errors,[]);}finally{await h.close();}
  assert.deepEqual(g.errors,[]);
 }finally{await g.close();}
});

test('step checkbox sends desired state once, preserves progress and never steals a newer input focus',async()=>{
 const server=state(),sid='a'.repeat(32);server.todos=[{id:1,text:'Задача',list:'default',done:false,_revision:'r1',subtasks:[{id:sid,text:'<img src=x onerror=alert(1)>',done:false}]}];
 let release;const writes=[];server.managementTransport=async(path,opt,json)=>{writes.push([path,JSON.parse(opt.body)]);await new Promise(r=>release=r);server.todos[0].subtasks[0].done=true;server.todos[0]._revision='r2';return json({ok:true,record:server.todos[0]});};
 const f=await fixture({server});try{
  f.w.showTab('todos');await f.w.loadTodos();assert.equal(f.$('todo-1').querySelector('img'),null);const node=f.$('todo-1').querySelector('[data-task-step]');node.focus();node.checked=true;const request=f.w.NPRecords.setStep(node);await delay(10);
  assert.equal(node.disabled,true);await f.w.qcOpen('note');f.type('qc-text','Продолжаю писать');f.$('qc-text').focus();release();await request;
  assert.deepEqual(writes,[['/api/todos/1/subtasks/'+sid,{done:true,expected:'r1'}]]);assert.equal(f.w.document.activeElement.id,'qc-text');assert.match(f.$('todo-1').textContent,/1 из 1/);assert.equal(f.$('todo-1').querySelector('[data-task-step]').checked,true);assert.equal(f.$('qc-text').value,'Продолжаю писать');assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('history safely previews text, cancellation saves nothing and restore uses the displayed revision',async()=>{
 const server=state();server.notes=[{id:1,text:'Сейчас',tags:[],_revision:'r1'}];const calls=[];
 server.managementTransport=(path,opt,json)=>{calls.push([path,opt.method || 'GET',opt.body && JSON.parse(opt.body)]);if(path.endsWith('/history'))return json({ok:true,revision:'r1',current:{state:{text:'Сейчас',tags:[]}},versions:[{version:'old',at:1791694127,state:{text:'<img src=x onerror=alert(1)>',tags:['дом']}}]});server.notes[0].text='Вернул';return json({ok:true});};
 const f=await fixture({server});try{
  await f.w.loadNotes();await f.w.NPRecords.history('note',1);assert.equal(f.$('records-sheet').querySelector('img'),null);assert.match(f.$('records-sheet').textContent,/<img/);assert.equal(Object.keys(f.W.drafts()).length,0);
  f.w.confirm=()=>false;f.$('records-sheet').querySelector('[data-restore-version]').click();await delay(10);assert.equal(calls.length,1);
  f.w.confirm=()=>true;f.$('records-sheet').querySelector('[data-restore-version]').click();await waitFor(()=>f.$('records-sheet')===null,'History restore did not close the sheet');assert.deepEqual(calls[1],['/api/records/note/1/restore','POST',{version:'old',expected:'r1'}]);assert.equal(f.$('records-sheet'),null);assert.equal(Object.keys(f.W.drafts()).length,0);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('batch selection retains revisions through refresh, cancel is inert and conflict requires new selection',async()=>{
 const server=state();server.todos=[{id:1,text:'Один',list:'default',_revision:'r1'},{id:2,text:'Два',list:'default',_revision:'r2'}];const writes=[];
 server.managementTransport=(path,opt,json)=>{writes.push(JSON.parse(opt.body));return json({ok:false,detail:'Запись уже изменилась'},409);};
 const f=await fixture({server});try{
  f.w.showTab('todos');await f.w.loadTodos();f.w.enterSelMode('todo');f.w.toggleSel('todo',1);f.w.toggleSel('todo',2);
  assert.equal(f.w._selIds.size,2);server.todos[0]._revision='changed';await f.w.loadTodos();f.w.NPRecords.bulk();const apply=f.$('records-sheet').querySelector('[data-record-bulk-apply]');
  f.w.confirm=()=>false;apply.click();await delay(10);assert.equal(writes.length,0);assert.equal(f.w._selIds.size,2);
  f.$('record-bulk-action').value='priority';f.$('record-bulk-action').dispatchEvent(new f.w.Event('change'));f.$('record-bulk-value').value='high';f.w.confirm=()=>true;apply.click();apply.click();await waitFor(()=>!f.w.NPRecords.isMutating(),'Batch conflict handling did not finish');
  assert.equal(writes.length,1);assert.deepEqual(writes[0],{type:'todo',ids:[1,2],expected:[{id:1,revision:'r1'},{id:2,revision:'r2'}],action:'priority',value:'high'});assert.equal(f.w._selMode,false);assert.equal(f.$('records-sheet'),null);assert.equal(Object.keys(f.W.drafts()).length,0);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('note batch tag action reviews the chosen records and leaves selection only after a successful commit',async()=>{
 const server=state();server.notes=[{id:1,text:'A',tags:[],_revision:'r1'},{id:2,text:'B',tags:[],_revision:'r2'}];let release;const writes=[];
 server.managementTransport=async(path,opt,json)=>{writes.push(JSON.parse(opt.body));await new Promise(r=>release=r);return json({ok:true,count:2});};
 const f=await fixture({server});try{
  await f.w.loadNotes();f.w.enterSelMode('note',1);f.w.toggleSel('note',2);f.w.NPRecords.bulk();f.$('record-bulk-value').value='дом, работа';const apply=f.$('records-sheet').querySelector('[data-record-bulk-apply]');apply.click();await waitFor(()=>typeof release==='function','Batch tag request did not start');assert.equal(f.w._selMode,true);assert.equal(apply.disabled,true);assert.equal(f.w.NPRecords.isMutating(),true);
  release();await waitFor(()=>!f.w.NPRecords.isMutating(),'Batch tag save did not finish');assert.equal(writes.length,1);assert.deepEqual(writes[0].value,['дом','работа']);assert.equal(f.w._selMode,false);assert.equal(f.$('records-sheet'),null);assert.equal(f.w.NPRecords.isMutating(),false);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('the selection Delete button opens review, sends guarded batch and offers the existing undo action',async()=>{
 const server=state();server.notes=[{id:1,text:'Удалить',tags:[],_revision:'r1'}];const writes=[];
 server.managementTransport=async(path,opt,json)=>{writes.push([path,JSON.parse(opt.body)]);await delay(150);server.notes=[];return json({ok:true,count:1});};
 const f=await fixture({server});try{
  await f.w.loadNotes();f.w.enterSelMode('note',1);f.$('sel-actions').querySelector('.sel-del').click();await delay(10);assert.equal(writes.length,0);assert.equal(f.$('record-bulk-action').value,'delete');
  f.$('records-sheet').querySelector('[data-record-bulk-apply]').click();await waitFor(()=>!f.w.NPRecords.isMutating() && f.$('undo-bar').classList.contains('show'),'Batch deletion did not finish and show Undo');assert.deepEqual(writes,[['/api/records/bulk',{type:'note',ids:[1],expected:[{id:1,revision:'r1'}],action:'delete',value:null}]]);
  assert.equal(f.w._selMode,false);assert.ok(f.$('undo-bar').classList.contains('show'));assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});


test('drafts shortcut is hidden without work and only shown on editing tabs with pending work',async()=>{
 const f=await fixture();
 try{
  const bar=f.$('workspace-bar'),drafts=f.$('workspace-drafts');
  assert.ok(drafts);
  assert.equal(bar.hidden,true,'initially no draft');
  f.w.showTab('reminders');
  assert.equal(bar.hidden,true,'blank reminders page');
  f.w.openCreateModal();await delay(10);
  f.type('rem-text','Позвонить завтра');
  await waitFor(()=>Object.keys(f.W.drafts()).length>0&&!bar.hidden,'Drafts shortcut should appear for an unsaved reminder');
  assert.equal(bar.dataset.pending,'1');
  f.w.closeModal();
  f.w.showTab('search');
  assert.equal(bar.hidden,true,'search does not expose the drafts shortcut');
  f.w.showTab('calculator');
  assert.equal(bar.hidden,true,'calculator does not expose the drafts shortcut');
  f.w.showTab('today');
  assert.equal(bar.hidden,false,'Today provides access to pending work');
  f.w.showTab('reminders');
  assert.equal(bar.hidden,false,'editable tabs provide access to pending work');
  const ids=Object.keys(f.W.drafts());
  for(const id of ids)await f.W.deleteDraft(id);
  await waitFor(()=>bar.hidden,'Empty drafts shortcut should disappear');
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('training background refresh never forces scroll restoration', async () => {
  for (const tab of ['checks', 'checks2']) {
    const f = await fixture();
    try {
      f.w.showTab(tab);
      await f.w.loadChecks(
        tab === 'checks2' ? 'general' : 'sport',
        tab + '-list'
      );

      // НП: Ожидаем завершения начального обновления.
      await f.W.sync();
      await delay(100);

      let y = 240;
      const jumps = [];
      Object.defineProperty(f.w, 'scrollY', {
        configurable: true,
        get: () => y
      });
      f.w.scrollTo = (x, next) => {
        jumps.push(next);
        y = next;
      };

      // НП: Имитируем смещение прокрутки при настоящей загрузке списка.
      const original = f.w.loadChecks;
      let loaderCalled = false;
      f.w.loadChecks = async (...args) => {
        loaderCalled = true;
        y = 295;
        return original(...args);
      };

      f.server.revision = 'training-scroll-' + tab;
      await f.W.sync();

      assert.equal(loaderCalled, true);
      assert.equal(y, 295);
      assert.deepEqual(jumps, []);
    } finally {
      await f.close();
    }
  }
});

// Постнов Никита
// Проверяем последовательные изменения одной записи без интернета.
// NPCORE_OFFLINE_MULTI_EDIT_TEST
test('offline sequential note edits preserve their order and final content', async () => {
  const server = state();
  server.notes = [{id:1,text:'Исходная',tags:[]}];
  const f = await fixture({server});
  try {
    await f.W.readJson('/api/notes');
    f.w.navigator.onLine = false;

    const edit = text => f.w.fetch('/api/notes/1', {
      method:'PUT',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({text,tags:[]})
    });

    assert.equal((await edit('Первая правка')).status, 202);
    assert.equal((await edit('Вторая правка')).status, 202);

    const ops = await f.W.operations();
    assert.equal(ops.length, 2);
    assert.equal(ops[0].base.text, 'Исходная');
    assert.equal(ops[1].base.text, 'Первая правка');

    f.w.navigator.onLine = true;
    await f.W.flush();

    assert.equal(server.notes[0].text, 'Вторая правка');
    assert.equal((await f.W.operations()).length, 0);
  } finally {
    await f.close();
  }
});

// Постнов Никита
// Чужая правка не должна быть перезаписана офлайн-очередью.
test('offline sequential edits cannot overwrite a newer server version', async () => {
  const server = state();
  server.notes = [{id:1,text:'Исходная',tags:[]}];
  const f = await fixture({server});
  try {
    await f.W.readJson('/api/notes');
    f.w.navigator.onLine = false;

    for (const value of ['Первая правка','Вторая правка']) {
      const response = await f.w.fetch('/api/notes/1', {
        method:'PUT',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({text:value,tags:[]})
      });
      assert.equal(response.status, 202);
    }

    server.notes[0].text = 'Изменено на другом устройстве';
    f.w.navigator.onLine = true;
    await f.W.flush();

    assert.equal(server.notes[0].text, 'Изменено на другом устройстве');

    const ops = await f.W.operations();
    assert.equal(ops.length, 2);
    assert.ok(ops.some(op => op.state === 'review'));
  } finally {
    await f.close();
  }
});

// Постнов Никита
// Проверяем, что запрос изменений не ждёт ответа настроек.
test('workspace revision request runs while preferences response is delayed', async () => {
  const f = await fixture();
  let release;
  try {
    await f.W.ready;
    await f.W.sync();
    await delay(50);

    f.server.waitWorkspacePrefs = new Promise(resolve => {
      release = resolve;
    });

    const before = f.server.requests.length;
    const syncing = f.W.sync();

    await waitFor(
      () => f.server.requests.slice(before)
        .some(([path]) => path === '/api/workspace/preferences'),
      'Запрос настроек не начался'
    );

    assert.ok(
      f.server.requests.slice(before)
        .some(([path]) => path === '/api/workspace/revision'),
      'Проверка версии ожидает ответа настроек'
    );

    release();
    await syncing;
    assert.deepEqual(f.errors, []);
  } finally {
    if (release) release();
    await f.close();
  }
});

// Постнов Никита
// Одновременные чтения задач должны использовать один HTTP-запрос.
test('simultaneous todo reads use one HTTP request', async () => {
  const server = state();
  server.todos = [{id:1,text:'Проверка',done:false}];
  const f = await fixture({server});
  let release;
  try {
    await f.W.ready;

    server.waitTodosRead = new Promise(resolve => {
      release = resolve;
    });

    const before = server.requests.filter(
      ([path]) => path === '/api/todos'
    ).length;

    const first = f.W.readJson('/api/todos');
    const second = f.W.readJson('/api/todos');

    await delay(30);

    const count = server.requests.filter(
      ([path]) => path === '/api/todos'
    ).length - before;

    release();
    const [a,b] = await Promise.all([first,second]);

    assert.deepEqual(a,b);
    assert.equal(count,1,
      'Одновременные чтения создают лишние HTTP-запросы');
  } finally {
    if(release) release();
    await f.close();
  }
});

// Постнов Никита
// После завершения первого чтения следующий запрос получает свежие задачи.
test('todo reads after completion fetch fresh server data', async () => {
  const server = state();
  server.todos = [{id:1,text:'Старая задача',done:false}];
  const f = await fixture({server});
  try {
    const before = server.requests.filter(
      ([path]) => path === '/api/todos'
    ).length;

    const first = await f.W.readJson('/api/todos');
    server.todos = [{id:1,text:'Новая задача',done:false}];
    const second = await f.W.readJson('/api/todos');

    const count = server.requests.filter(
      ([path]) => path === '/api/todos'
    ).length - before;

    assert.equal(count,2);
    assert.equal(first[0].text,'Старая задача');
    assert.equal(second[0].text,'Новая задача');
    assert.deepEqual(f.errors,[]);
  } finally {
    await f.close();
  }
});

// Постнов Никита
// При неизменных данных сохраняем существующие элементы экрана Сегодня.
test('unchanged Today data preserves existing DOM nodes', async () => {
  const server = state();
  server.todos = [{id:1,text:'Проверка Сегодня',done:false}];
  const f = await fixture({server});

  try {
    f.w.showTab('today');
    await f.w.loadToday();

    const box = f.$('today-list');
    const first = box.firstElementChild;

    assert.ok(first);

    await f.w.loadToday();

    assert.equal(box.firstElementChild, first);

    server.todos = [{id:1,text:'Обновлённая задача',done:false}];
    await f.w.loadToday();

    assert.match(box.textContent,/Обновлённая задача/);
    assert.deepEqual(f.errors,[]);
  } finally {
    await f.close();
  }
});


test('workspace keyboard shortcuts do not steal focus from an open note editor',async()=>{
  // The actual CSS z-index determines which editor is on top. Do not remove it in fast mode.
  const f=await fixture({fullStyles:true});
  try {
    f.W.showToday();
    assert.ok(f.$('workspace-sheet'),'workspace sheet must exist');
    f.w.qcOpen('note');
    const field=f.$('qc-text');
    f.w._focusField(field);
    assert.equal(f.w.document.activeElement,field,'note editor should keep focus');
    const tab=new f.w.KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true});
    field.dispatchEvent(tab);
    assert.equal(tab.defaultPrevented,false,'background workspace sheet must not trap Shift+Tab');
    assert.equal(f.w.document.activeElement,field,'workspace must not move focus');
    field.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    assert.ok(f.$('workspace-sheet'),'workspace must not close from another editor');
    f.type('qc-text','Длинная строка кириллицы: привет');
    assert.equal(field.value,'Длинная строка кириллицы: привет');
    assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
});

test('Today resumes the latest actual draft without microphone and never confuses an outbox item',async()=>{
 const server=state();server.quickParse={ok:true,direct:true,ai:false,items:[{type:'reminder',text:'Проверить фильтр',when:null,at_ts:null,recurrence:{kind:'monthly',day:null,hhmm:null}}]};
 const f=await fixture({server});
 try{
   f.w.eval(fs.readFileSync(__dirname+'/miniapp_next.js','utf8'));
   f.w.showTab('notes');await f.w.qcOpen('note');f.type('qc-text','Синтетический старый черновик');f.w.qcClose();
   await delay(15);
   f.w.showTab('today');f.w.qaddOpen({autoVoice:false});f.type('qadd-in','Напомни каждый месяц проверять фильтр');
   await f.w.qaddGo();
   f.$('qa-rec-day-0').value='15';f.$('qa-rec-day-0').dispatchEvent(new f.w.Event('change',{bubbles:true}));
   f.$('qa-rec-hhmm-0').value='09:30';f.$('qa-rec-hhmm-0').dispatchEvent(new f.w.Event('change',{bubbles:true}));
   f.W.captureAll();f.w.qaddClose();
   await waitFor(()=>f.$('np-next-continue')?.textContent==='Продолжить черновик','Missing resume shortcut');
   assert.equal(f.W.latestResumableDraft(),'qadd-ov');
   assert.equal(f.$('np-next-continue').hidden,false);
   let microphones=0;f.w.qaddMic=()=>microphones++;
   const original=f.w.Telegram.WebApp.initDataUnsafe.user.id;
   const stale=f.$('np-next-continue').onclick;
   f.w.Telegram.WebApp.initDataUnsafe.user.id=999;
   stale();
   assert.equal(f.$('qadd-ov').classList.contains('show'),false,'Stale shortcut cannot open another account');
   f.w.Telegram.WebApp.initDataUnsafe.user.id=original;
   f.w.NPMiniappNext.refreshContinue();
   f.$('np-next-continue').click();
   await waitFor(()=>f.$('qadd-ov').classList.contains('show'),'Did not open latest draft');
   assert.equal(microphones,0);
   assert.equal(f.$('qa-rec-day-0').value,'15');assert.equal(f.$('qa-rec-hhmm-0').value,'09:30');
   f.w.navigator.onLine=false;await f.w.qaddGo();
   const ops=await f.W.operations();assert.equal(ops.length,1);assert.equal(ops[0].body.kind,'monthly');
   assert.equal(f.W.latestResumableDraft(),'qc-overlay:note:new','Queue is not a draft');
   await f.W.deleteDraft('qc-overlay:note:new');f.$('workspace-sheet')?.remove();
   await waitFor(()=>f.$('np-next-continue')?.textContent!=='Продолжить черновик','Queue must not remain a draft shortcut');
   assert.equal(f.W.latestResumableDraft(),null);
   assert.equal((await f.W.operations()).length,1);
   f.w.localStorage.setItem('npcore_workspace_v1:999:drafts',JSON.stringify({'qadd-ov':{root:'qadd-ov',fields:{'qadd-in':'other fixture'},updated:Date.now()+10000}}));
   assert.equal(f.W.latestResumableDraft(),null);
   assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('manual recurring editor starts clean, restores selected weekdays and queues only one submission',async()=>{
 const f=await fixture();try {
   f.w.openRecurringModal();
   assert.equal(f.$('rec-kind').value,'daily');
   assert.equal(f.$('rec-f-yearly').style.display,'none','Daily must not show year fields');
   f.type('rec-text','Синтетическое повторение');
   f.$('rec-kind').value='multi_weekly';f.$('rec-kind').dispatchEvent(new f.w.Event('change',{bubbles:true}));
   for(const id of ['rec-mwd-0','rec-mwd-2']){f.$(id).checked=true;f.$(id).dispatchEvent(new f.w.Event('change',{bubbles:true}));}
   f.W.captureAll();f.w.closeRecurringModal();f.w.openRecurringModal();
   assert.equal(f.$('rec-kind').value,'multi_weekly');
   assert.equal(f.$('rec-mwd-0').checked,true);assert.equal(f.$('rec-mwd-2').checked,true);
   assert.equal(f.$('rec-mwd-1').checked,false);
   f.w.navigator.onLine=false;
   await Promise.all([f.w.saveRecurring(),f.w.saveRecurring()]);
   const operations=await f.W.operations();assert.equal(operations.length,1);
   assert.deepEqual(Array.from(operations[0].body.weekdays),[0,2]);
   assert.equal(f.$('rec-overlay').style.display,'none');
   assert.equal(f.W.drafts()['rec-overlay'],undefined);
   assert.ok(f.toasts.includes('Сохранено на устройстве · ждёт отправки'));
   assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('manual recurring submission blocks reopening or switching during save and retains fields on rejection',async()=>{
 const f=await fixture();try{
   f.w.openRecurringModal();f.type('rec-text','Тестовый черновик');
   let resolve,calls=0;const alerts=[],original=f.w.fetch;f.w.alert=msg=>alerts.push(msg);
   f.w.fetch=(path,opt)=>{if(path==='/api/reminders/recurring'){calls++;return new Promise(r=>resolve=r);}return original(path,opt);};
   const pending=f.w.saveRecurring();
   assert.equal(f.$('rec-save').disabled,true);assert.equal(f.$('rec-save').textContent,'Создаю…');
   assert.equal(f.$('rec-cancel').disabled,true);assert.equal(f.$('rec-switch-once').disabled,true);
   f.w.closeRecurringModalToOnce();f.w.openRecurringModal();await f.w.saveRecurring();
   assert.equal(f.$('rec-overlay').style.display,'flex');
   assert.equal(f.$('modal-overlay').classList.contains('show'),false);assert.equal(calls,1);
   resolve(new Response(JSON.stringify({ok:false,error:'fixture'}),{status:422}));
   await pending;
   assert.equal(f.$('rec-save').disabled,false);assert.equal(f.$('rec-save').textContent,'Создать');
   assert.equal(f.$('rec-text').value,'Тестовый черновик');
   assert.equal(f.$('rec-text').disabled,false);
   assert.equal(f.$('rec-overlay').style.display,'flex');assert.match(alerts.at(-1),/fixture/);
   assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('quick task deadline is a draft field, survives reopening, and queues the exact Moscow time',async()=>{
 const f=await fixture({offline:true});try{
   await f.w.qcOpen('todo');f.type('qc-text','Синтетическая задача');
   const original=f.w.Date.now;f.w.Date.now=()=>Date.parse('2026-12-31T20:30:00Z');
   try{
     f.$('qc-deadline-presets').querySelector('[data-qc-deadline="tomorrow"]').click();
     assert.equal(f.$('qc-deadline').value,'2027-01-01T09:00');
     assert.equal((await f.W.operations()).length,0,'Preset never submits');
     f.W.captureAll();f.w.qcClose();await f.w.qcOpen('todo');
     assert.equal(f.$('qc-deadline').value,'2027-01-01T09:00');
     assert.equal(f.$('qc-text').value,'Синтетическая задача');
     await f.w.qcSave();
     const ops=await f.W.operations();assert.equal(ops.length,1);assert.equal(ops[0].body.deadline_at,'2027-01-01T09:00');
   }finally{f.w.Date.now=original;}
   assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('task card deadline chip opens the existing record without mutating it or focusing the text keyboard',async()=>{
 const server=state();server.todos=[{id:4,text:'Синтетическая карточка',done:false,priority:'normal',list:'default'}];const f=await fixture({server});
 try{
   await f.w.showTab('todos');await f.w.loadTodos();
   const chip=f.$('todo-4')?.querySelector('.record-deadline-btn');assert.ok(chip);assert.match(chip.textContent,/Назначить срок/);
   chip.click();await waitFor(()=>f.$('qc-overlay').classList.contains('show'),'Existing editor was not opened');
   assert.equal(f.$('qc-text').value,'Синтетическая карточка');
   assert.equal(f.w.document.activeElement.id,'qc-deadline-wheel');
   assert.equal((await f.W.operations()).length,0);
   assert.equal(server.todos[0].deadline_at,undefined);
   f.w.qcClose();assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('compact task menu retains every secondary action and dispatches exactly the chosen action',async()=>{
 const server=state();server.todos=[{id:1,text:'Синтетическая первая',done:false,list:'default'},{id:2,text:'Синтетическая вторая',done:false,list:'default'}];const f=await fixture({server});
 try{
   await f.w.showTab('todos');await f.w.loadTodos();
   const id=f.w._todosDisplayed[0].id,card=f.$('todo-'+id),trigger=card.querySelector('.todo-more-button');
   assert.ok(trigger);assert.equal(card.querySelectorAll('.todo-secondary-action').length,7);
   const actions=[],R=f.w.NPRecords;
   R.moveTask=(i,d)=>actions.push(['move',i,d]);R.history=(k,i)=>actions.push(['history',k,i]);
   R.open=(k,i)=>actions.push(['links',k,i]);f.w.convertRecord=(k,i)=>actions.push(['convert',k,i]);
   f.w.copyNoteText=text=>actions.push(['copy',text]);f.w.delTodo=i=>actions.push(['delete',i]);
   function open(){trigger.click();const box=f.$('records-sheet');assert.ok(box);return box;}
   let box=open();const get=(key)=>box.querySelector('[data-todo-menu-action="'+key+'"]');
   assert.deepEqual(Array.from(box.querySelectorAll('[data-todo-menu-action]'),b=>b.dataset.todoMenuAction),['up','down','history','links','convert','copy','delete']);
   assert.equal(get('up').disabled,true);assert.equal(get('down').disabled,false);
   assert.equal(actions.length,0);get('down').click();assert.equal(f.$('records-sheet'),null);
   for(const kind of ['history','links','convert','copy','delete']){box=open();get(kind).click();assert.equal(f.$('records-sheet'),null);}
   assert.deepEqual(actions,[['move',id,1],['history','todo',id],['links','todo',id],['convert','todo',id],['copy',f.w._todosCache.find(t=>t.id===id).text],['delete',id]]);
   box=open();box.querySelector('.todo-menu-close').click();assert.equal(f.$('records-sheet'),null);
   const filtered=f.w.NPRecordQuick.filtered;
   try{f.w.NPRecordQuick.filtered=k=>k==='todo';box=open();assert.equal(get('up').disabled,true);assert.equal(get('down').disabled,true);box.querySelector('.todo-menu-close').click();}
   finally{f.w.NPRecordQuick.filtered=filtered;}
   assert.equal(actions.length,6);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('task menu checks live account, filtered order and deletion still uses the original confirmation',async()=>{
 const server=state();server.todos=[{id:1,text:'Фикстура задачи',done:false,list:'default'}];const f=await fixture({server});
 try{
   await f.w.showTab('todos');await f.w.loadTodos();const trigger=f.$('todo-1').querySelector('.todo-more-button');
   trigger.click();let box=f.$('records-sheet');assert.ok(box);
   assert.equal(box.querySelector('[data-todo-menu-action="up"]').disabled,true);assert.equal(box.querySelector('[data-todo-menu-action="down"]').disabled,true);
   const original=f.w.Telegram.WebApp.initDataUnsafe.user.id;let deletes=0;const actual=f.w.delTodo;f.w.delTodo=()=>{deletes++;};
   f.w.Telegram.WebApp.initDataUnsafe.user.id=999;box.querySelector('[data-todo-menu-action="delete"]').click();
   assert.equal(deletes,0);assert.equal(f.$('records-sheet'),null);
   f.w.Telegram.WebApp.initDataUnsafe.user.id=original;f.w.delTodo=actual;
   let confirms=0;f.w.confirm=()=>{confirms++;return false;};
   trigger.click();box=f.$('records-sheet');box.querySelector('[data-todo-menu-action="delete"]').click();
   assert.equal(confirms,1);assert.equal(server.todos.length,1);assert.equal(f.$('records-sheet'),null);
   f.w.editTodo(1);trigger.click();assert.equal(f.$('records-sheet'),null);assert.equal(f.$('qc-overlay').classList.contains('show'),true);
   assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('leaving a selection tab cancels its pending press and hides the batch bar',async()=>{
 const server=state();server.todos=[{id:1,text:'Task',list:'default',done:false,_revision:'r1'}];const writes=[];
 server.managementTransport=(path,opt,json)=>{writes.push(path);return json({ok:true});};
 const f=await fixture({server});try{
   f.w.showTab('todos');await f.w.loadTodos();
   f.w.enterSelMode('todo',1);assert.equal(f.w._selMode,true);
   assert.ok(f.$('sel-bar').classList.contains('show'));
   f.w.showTab('todos');assert.equal(f.w._selMode,true);
   let fired=false;f.w._lpTimer=f.w.setTimeout(()=>{fired=true;},100);
   f.w.showTab('dayplans');await delay(150);
   assert.equal(f.w._selMode,false);assert.equal(f.w._selIds.size,0);
   assert.equal(f.$('sel-bar').classList.contains('show'),false);
   assert.equal(fired,false);assert.equal(f.w._lpTimer,null);
   assert.deepEqual(writes,[]);assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('Inbox quick capture survives offline and syncs once',async()=>{
  const f=await fixture();try{
    const code=fs.readFileSync(__dirname+'/miniapp_productivity.js','utf8');
    f.w.eval(code.slice(code.lastIndexOf('/* NPCore Inbox:')));
    f.w.showTab('inbox');
    await waitFor(()=>f.$('inbox-text'),'Inbox did not mount');
    await f.w.loadInbox();
    f.w.navigator.onLine=false;
    f.type('inbox-text','Сохранить без интернета');
    f.$('inbox-text').form.dispatchEvent(new f.w.Event('submit',{cancelable:true}));
    await waitFor(()=>f.$('inbox-text').value==='','Inbox submission did not clear');
    const ops=await f.W.operations();assert.equal(ops.length,1);assert.equal(ops[0].path,'/api/notes');assert.equal(ops[0].body.text,'Сохранить без интернета');assert.deepEqual(Array.from(ops[0].body.tags),['входящие']);
    assert.equal(f.server.notes.length,0);
    f.w.navigator.onLine=true;await f.W.flush();await f.w.loadInbox();
    assert.equal(f.server.notes.length,1);assert.deepEqual(f.server.notes[0].tags,['входящие']);
    assert.match(f.$('inbox-list').textContent,/Сохранить без интернета/);
  }finally{await f.close();}
});

test('unified record menu preserves real deletion confirmation and selection protection',async()=>{
 const server=state();server.notes=[{id:7,text:'Заметка',tags:[]}];server.reminders=[{id:8,text:'Тест напоминания',kind:'once',status:'active',next_run_utc_ts:2000000000}];
 const f=await fixture({server});try{
   let confirmations=[];f.w.confirm=text=>{confirmations.push(text);return false;};
   for(const [tab,id,kind,label] of [['notes','note-7','note','🗑 Удалить заметку'],['reminders','rem-8','reminder','🗑 Удалить напоминание']]){
     f.w.showTab(tab);await (tab==='notes'?f.w.loadNotes():f.w.loadReminders());
     const card=f.$(id),trigger=card.querySelector('.record-more-button');
     assert.ok(trigger&&card.querySelector('button[title="Изменить"]'));
     const writes=server.requests.filter(x=>x[1]==='DELETE').length;
     trigger.click();const box=f.$('records-sheet');assert.ok(box);
     const original=[...card.querySelectorAll('button[data-record-action]')],menu=[...box.querySelectorAll('[data-record-menu-action]')];
     assert.equal(menu.length,original.length);
     assert.deepEqual(new Set(menu.map(b=>b.dataset.recordMenuAction)),new Set(original.map(b=>b.dataset.recordAction)));
     assert.equal(menu.at(-1).dataset.recordMenuAction,label);
     const deleteControl=original.find(b=>b.dataset.recordAction===label);let originalClicks=0;
     // jsdom's inert template ownerDocument does not compile reminder
     // inline handlers on adoption. Real Chromium covers the native handler.
     if(kind==='reminder'&&!deleteControl.onclick)deleteControl.addEventListener('click',()=>f.w.delRem(8));
     deleteControl.addEventListener('click',()=>originalClicks++);
     menu.at(-1).click();assert.equal(f.$('records-sheet'),null);
     assert.equal(originalClicks,1);
     assert.equal(server.requests.filter(x=>x[1]==='DELETE').length,writes);
     assert.equal(confirmations.length,kind==='note'?1:2);
     if(kind==='note'){
       f.w.enterSelMode('note',7);trigger.click();assert.equal(f.$('records-sheet'),null);f.w.showTab('reminders');
     }
   }
   assert.deepEqual(confirmations,['Удалить заметку #7?','Удалить напоминание #8?']);
   assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});


test('modern note cards use identity summary without a redundant reminder request or redraw', async()=>{
 const server=state();server.notes=[{id:15,text:'Замечание',tags:[]}];server.summary={'note:15':{reminder:true}};
 const f=await fixture({server});
 try{
   // Let the ordinary offline boot warm-up finish so it cannot be confused
   // with the legacy reminder lookup attached to the note renderer.
   await delay(1100);
   f.w.NPRecords.summaryDrop();
   const before=server.requests.filter(([url,method])=>url==='/api/reminders'&&method==='GET').length;
   f.w.showTab('notes');await f.w.loadNotes();
   assert.ok(f.$('note-15').querySelector('.bell-on'));
   await delay(30);
   f.w.renderNotes();await delay(30);
   const extra=server.requests.filter(([url,method])=>url==='/api/reminders'&&method==='GET').length-before;
   assert.equal(extra,0,'modern notes unnecessarily fetch the legacy reminder list');
 }finally{await f.close();}
});

test('tasks and identity link-summary begin in parallel while the task list is delayed',async()=>{
 const server=state();server.todos=[{id:16,text:'Дело',done:false}];server.summary={'todo:16':{reminder:true}};
 const f=await fixture({server});let release;
 try{
   await delay(1100);f.w.NPRecords.summaryDrop();
   server.waitTodosRead=new Promise(r=>release=r);
   const before=server.requests.length;
   f.w.showTab('todos');
   const loading=f.w.loadTodos();
   await waitFor(()=>server.requests.slice(before).some(([p])=>p==='/api/todos'),'Task read did not start');
   await delay(30);
   const parallel=server.requests.slice(before).some(([p])=>p==='/api/records/link-summary');
   release();await loading;
   assert.equal(parallel,true,'link summary waited for task list before starting');
   assert.ok(f.$('todo-16').querySelector('.bell-on'));
 }finally{release?.();await f.close();}
});

test('equivalent parallel Today and shared reads share a request, never explicit fresh or completed reads',async()=>{
 const f=await fixture();let release;
 try {
   // Use actual readJson and its native fetch transport; only hold delayed
   // responses from the two safe, parameter-free list routes.
   await delay(1100);
   const original=f.w.fetch;
   for(const path of ['/api/today','/api/shared','/api/shared/42']){
     const calls=[];let resolve;
     const gate=new Promise(r=>resolve=r);release=resolve;
     f.w.fetch=async(p,opt)=>{
       if(p!==path)return original(p,opt);
       calls.push(opt);await gate;return original(p,opt);
     };
     const a=f.W.readJson(path),b=f.W.readJson(path);
     const explicit=f.W.readJson(path,{cache:'no-store'});
     await delay(25);const count=calls.length;
     resolve();
     const [first,second]=await Promise.all([a,b,explicit]);
     assert.deepEqual(first,second);
     assert.notEqual(first,second,'callers own distinct data');
     assert.equal(count,2,path+' should use one shared GET and one explicitly fresh GET');
     await f.W.readJson(path);assert.equal(calls.length,3,'completed read may not serve another online read');
     f.w.fetch=original;
   }
 }finally{release?.();await f.close();}
});

for(const [mode,options] of [['default',undefined],['explicit fresh',{cache:'no-store'}]])test('a successful mutation detaches earlier '+mode+' Today reads and cannot overwrite fresh offline data',async()=>{
 const server=state();const f=await fixture({server});let release;
 try{
   await delay(1100);
   const previous=f.w.fetch,gate=new Promise(r=>release=r);let first=true,started=false;
   f.w.fetch=async(path,opt)=>{
     if(path==='/api/today'&&first){
       first=false;started=true;
       const stale=new Response(JSON.stringify({ok:true,reminders:[],todos:[],birthdays:[],date:'2026-10-10'}));
       await gate;return stale;
     }
     return previous(path,opt);
   };
   const earlier=f.W.readJson('/api/today',options);
   await waitFor(()=>started,'Old Today read not started');
   const saved=await post(f,'/api/todos',{text:'После записи'});
   assert.equal((await saved.json()).ok,true);
   const now=f.W.readJson('/api/today');
   // The fresh post-mutation request must finish without waiting for the
   // old delayed transport.
   const fresh=await Promise.race([now,delay(2500).then(()=>null)]);
   release();
   assert.ok(fresh?.todos?.some(t=>t.text==='После записи'),'new readers joined the earlier stale GET');
   assert.ok((await earlier).todos.some(t=>t.text==='После записи'),'old response must not supersede fresh records');
   f.w.navigator.onLine=false;
   assert.ok((await f.W.readJson('/api/today')).todos.some(t=>t.text==='После записи'),'old response replaced fresh offline cache');
   assert.deepEqual(f.errors,[]);
 }finally{release?.();await f.close();}
});

test('coalesced Today response is rejected after account changes and after reauthentication is required', async()=>{
 for(const mode of ['owner','auth']){
   const f=await fixture();let release,oldOwner;
   try{
     await delay(1100);
     const previous=f.w.fetch,gate=new Promise(r=>release=r);oldOwner=f.w.Telegram.WebApp.initDataUnsafe.user.id;
     f.w.fetch=async(path,opt)=>{
       if(path==='/api/today'){await gate;return new Response(JSON.stringify({ok:true,todos:[{id:7,text:'private synthetic marker'}]}));}
       if(path==='/api/notes'&&mode==='auth')return new Response(JSON.stringify({detail:'expired'}),{status:403});
       return previous(path,opt);
     };
     const a=f.W.readJson('/api/today'),b=f.W.readJson('/api/today');
     const outcomes=Promise.allSettled([a,b]);
     if(mode==='owner')f.w.Telegram.WebApp.initDataUnsafe.user.id=99999;
     else await assert.rejects(f.W.readJson('/api/notes'),/входа/);
     release();
     for(const result of await outcomes)assert.equal(result.status,'rejected','stale private response must not reach a different or expired identity');
     assert.deepEqual(f.errors,[]);
   }finally{
     if(oldOwner!=null)f.w.Telegram.WebApp.initDataUnsafe.user.id=oldOwner;
     release?.();await f.close();
   }
 }
});

test('offline search matches exact tags, dates and reordered words including task steps',async()=>{
 const server=state();server.todos=[{id:1,text:'Отчёт',list:'Моё дело',tags:['Работа'],plan_day:'2026-12-26',subtasks:[{text:'Проверить чертёж'}]},{id:2,text:'Работа',list:'Моё дело',tags:['Работать'],created_at:'2026-12-26'}];
 const f=await fixture({server});try{
   await f.W.readJson('/api/todos');
   const exact=await f.W.searchOffline('#работа 26.12.2026',{kind:'todo'});
   assert.deepEqual(Array.from(exact.todos,x=>x.id),[1]);assert.equal(exact.todos[0].search_date_label,'План');
   const reordered=await f.W.searchOffline('чертеж проверить',{kind:'todo',list:'МОЕ ДЕЛО'});
   assert.deepEqual(Array.from(reordered.todos,x=>x.id),[1]);
   await assert.rejects(f.W.searchOffline('31.02.2026',{kind:'todo'}),/Неверная дата/);
 } finally {await f.close();}
});

test('background update of another note does not borrow the editor baseline or clear the draft',async()=>{
 const server=state();server.notes=[{id:8,text:'Исходная заметка',tags:[],user_id:507121583},{id:9,text:'Другая заметка',tags:[],user_id:507121583}];
 const f=await fixture({server});
 try{
  f.w.showTab('notes');await f.w.loadNotes();f.w.editNote(8);
  f.type('qc-text','Незавершённая правка');f.W.captureAll();
  const response=await f.w.fetch('/api/notes/9',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'Прочее изменение',tags:[]})});
  assert.equal((await response.json()).ok,true);
  assert.equal(f.W.drafts()['qc-overlay:note:8'].fields['qc-text'],'Незавершённая правка');
  assert.equal(f.$('qc-text').value,'Незавершённая правка');
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('switching records removes stale restore action for the previous editor',async()=>{
 const server=state();server.notes=[{id:8,text:'Первая заметка',tags:[],user_id:507121583},{id:9,text:'Вторая заметка',tags:[],user_id:507121583}];
 const f=await fixture({server});
 try{
  f.w.showTab('notes');await f.w.loadNotes();f.w.editNote(8);f.type('qc-text','Мой черновик первой');f.w.qcClose();
  server.notes[0].text='Новая серверная версия';
  await f.W.openDraft('qc-overlay:note:8');
  assert.ok(f.$('qc-overlay').querySelector('[data-restore-draft]'));
  f.w.qcClose();f.w.editNote(9);
  assert.equal(f.$('qc-overlay').querySelector('[data-restore-draft]'),null);
  assert.equal(f.$('qc-text').value,'Вторая заметка');
  assert.equal(f.W.drafts()['qc-overlay:note:8'].fields['qc-text'],'Мой черновик первой');
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('confirmed edit clears pending flags even when the subsequent GET is unavailable',async()=>{
 const server=state();server.notes=[{id:1,text:'Initial',tags:[]}];
 const f=await fixture({server});try{
   await f.W.readJson('/api/notes');f.w.navigator.onLine=false;
   const pending=await f.w.fetch('/api/notes/1',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'Saved edit',tags:[]})});
   assert.equal(pending.status,202);
   const preview=await f.W.readJson('/api/notes');assert.equal(preview[0].pending_sync,true);
   server.failNotesRead=true;f.w.navigator.onLine=true;
   await f.W.flush();
   assert.equal((await f.W.operations()).length,0);
   f.w.navigator.onLine=false;
   const cached=await f.W.readJson('/api/notes');
   assert.equal(cached[0].text,'Saved edit');
   assert.equal(cached[0].pending_sync,undefined);
   assert.equal(cached[0].pending_review,undefined);
   assert.equal(f.W.pendingMarkup(cached[0]),'');
 }finally{await f.close();}
});
test('review compares the live server version without replacing the unsent edit',async()=>{
 const server=state();server.notes=[{id:1,text:'Original',tags:[],user_id:507121583}];
 const f=await fixture({server});try{
   await f.W.readJson('/api/notes');f.w.navigator.onLine=false;
   await f.w.fetch('/api/notes/1',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'My unsent edit',tags:['local']})});
   server.notes[0].text='Server <new> edit';server.notes[0].tags=['remote'];f.w.navigator.onLine=true;await f.W.flush();
   const op=(await f.W.operations())[0];assert.equal(op.state,'review');
   await f.w.loadNotes();assert.match(f.$('note-1').textContent,/Нужно проверить синхронизацию/);
   await f.W.showDrafts();const row=f.w.document.querySelector('[data-operation-id]');
   const updates=server.requests.filter(([url])=>url==='/api/workspace/update').length;
   await row.querySelector('[data-compare]').onclick();
   assert.match(row.querySelector('[data-compare-result]').textContent,/На сервере: Server <new> edit/);
   assert.match(row.querySelector('[data-compare-result]').textContent,/Моя правка: My unsent edit/);
   assert.match(row.querySelector('[data-compare-result]').textContent,/На сервере: remote/);
   assert.equal(row.querySelector('new'),null);
   assert.equal(server.requests.filter(([url])=>url==='/api/workspace/update').length,updates);
   assert.equal((await f.W.operations())[0].token,op.token);
   assert.equal(server.notes[0].text,'Server <new> edit');
   f.w.navigator.onLine=false;await row.querySelector('[data-compare]').onclick();
   assert.match(row.querySelector('[data-compare-result]').textContent,/Не удалось сравнить/);
   assert.doesNotMatch(row.querySelector('[data-compare-result]').textContent,/На сервере:/);
 }finally{await f.close();}
});
test('queue counters and explicit saved notices distinguish confirmation from a local receipt',async()=>{
 const f=await fixture({offline:true});try{
   await post(f,'/api/shop',{text:'Queued first'});
   await post(f,'/api/shop',{text:'INVALID'});
   assert.match(f.$('workspace-status').textContent,/Ждут отправки: 2/);
   f.W.noticeSaved({ok:true},'Создано');
   assert.equal(f.toasts.at(-1),'Создано');
   f.W.noticeSaved({ok:true,queued:true},'Создано');
   assert.equal(f.toasts.at(-1),'Сохранено на устройстве · ждёт отправки');
   await f.W.showDrafts();
   assert.equal(f.w.document.querySelector('[data-queue-heading]').textContent,'Очередь отправки · 2');
   f.w.navigator.onLine=true;await f.W.flush();
   assert.match(f.$('workspace-status').textContent,/Исправить: 1/);
   assert.equal(f.w.document.querySelector('[data-queue-heading]').textContent,'Очередь отправки · 1');
   const [op]=await f.W.operations();await f.W.removeOperation(op.id);
   assert.equal(f.w.document.querySelector('[data-queue-heading]').textContent,'Очередь отправки · 0');
   assert.match(f.w.document.querySelector('[data-queue-info]').textContent,/Нет ожидающих отправки/);
 }finally{await f.close();}
});
test('online conflict receipt shows review status instead of pretending it awaits ordinary sending',async()=>{
 const server=state();server.notes=[{id:1,text:'Original',tags:[]}];
 const f=await fixture({server});try{
   await f.W.readJson('/api/notes');server.notes[0].text='Changed remotely';
   const response=await f.w.fetch('/api/notes/1',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'My edit',tags:[],expected_text:'Original',expected_tags:[]})});
   const data=await response.json();assert.equal(response.status,202);assert.equal(data.queue_state,'review');
   f.W.noticeSaved(data,'Сохранено');
   assert.equal(f.toasts.at(-1),'Правка на устройстве · нужно проверить синхронизацию');
 }finally{await f.close();}
});


test('quick snooze preserves the occurrence shown on the card in a durable offline request',async()=>{
 const server=state(),due=Math.floor(Date.now()/1000)+3600;
 server.reminders=[{id:14,text:'Reminder',kind:'once',status:'active',next_run_utc_ts:due}];
 const f=await fixture({server});try{
   await f.W.readJson('/api/reminders');
   // The cache may have been refreshed since the user saw the card.
   const displayedDue=due-600;
   f.w.navigator.onLine=false;
   await f.w.snoozeMin(14,60,displayedDue);
   const op=(await f.W.operations())[0];
   assert.equal(op.base.next_run_utc_ts,displayedDue);
   assert.equal(op.body.expected_next_run_utc_ts,displayedDue);
   assert.equal(op.state,'waiting');
   assert.ok(f.toasts.includes('Сохранено на устройстве · ждёт отправки'));
 }finally{await f.close();}
});

test('history mutations stay scoped to the original sheet and a stale conflict reloads only its own view',async()=>{
 const server=state();server.notes=[{id:1,text:'Первая',tags:[],_revision:'r1'},{id:2,text:'Вторая',tags:[],_revision:'r2'}];
 let release;let writes=0,reads=0,conflict=false;
 server.managementTransport=(path,opt,json)=>{
   if((opt.method||'GET')==='GET'){
     reads++;
     const first=path.includes('/note/1/');
     return json({ok:true,revision:first?'r1':'r2',current:{state:{text:first?'Первая':'Вторая',tags:[]}},
       versions:[{version:'old',at:1791694127,state:{text:'Старая версия',tags:[]}}]});
   }
   writes++;
   if(conflict)return json({ok:false,detail:'Запись изменена'},409);
   return new Promise(resolve=>{release=()=>resolve(json({ok:true}));});
 };
 const f=await fixture({server});
 try{
   f.w.confirm=()=>true;
   await f.w.loadNotes();await f.w.NPRecords.history('note',1);
   const old=f.$('records-sheet'),restore=old.querySelector('[data-restore-version]');
   restore.click();await waitFor(()=>typeof release==='function','history request was not sent');
   restore.click();assert.equal(writes,1);
   await f.w.NPRecords.history('note',2);const newer=f.$('records-sheet');
   release();await delay(60);
   assert.equal(f.$('records-sheet'),newer);assert.match(newer.textContent,/Вторая/);
   conflict=true;newer.querySelector('[data-restore-version]').click();
   await waitFor(()=>newer.textContent.includes('История изменилась')&&reads===3,'conflict history did not reload');
   assert.equal(f.$('records-sheet'),newer);
   assert.equal(writes,2);
   assert.equal(newer.querySelector('[data-restore-version]').disabled,false);
   assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});
test('task history shows current plan date and earlier undated version before confirmation',async()=>{
 const server=state();server.todos=[{id:1,text:'Запланировано',list:'Планы на день',_revision:'r1'}];let writes=0;
 server.managementTransport=(path,opt,json)=>{
   if((opt.method||'GET')!=='GET'){writes++;return json({ok:true});}
   return json({ok:true,revision:'r1',current:{state:{text:'Сейчас',list:'Планы на день',done:false,plan_day:'2027-01-02',plan_time:'13:30'}},
     versions:[{version:'old',at:1791694127,state:{text:'Было',list:'default',done:false}}]});
 };
 const f=await fixture({server});
 try{
   f.w.confirm=()=>false;
   await f.w.NPRecords.history('todo',1);
   const sheet=f.$('records-sheet');
   assert.equal(sheet.querySelector('details').open,true);
   assert.match(sheet.textContent,/02\.01\.2027 13:30 МСК/);
   assert.match(sheet.textContent,/План: дата не назначена/);
   sheet.querySelector('[data-restore-version]').click();
   assert.equal(writes,0);
 }finally{await f.close();}
});

test('task Date action confirms exact plan date and preserves original selected revisions',async()=>{
 const server=state();server.todos=[{id:1,text:'Один',list:'default',plan_day:'2027-01-02',plan_time:'13:40',_revision:'r1'},{id:2,text:'Два',list:'default',_revision:'r2'}];const writes=[],prompts=[];
 server.managementTransport=(path,opt,json)=>{const body=JSON.parse(opt.body);writes.push(body);return json({ok:true,count:2});};
 const f=await fixture({server});try{
  f.w.showTab('todos');await f.w.loadTodos();f.w.enterSelMode('todo',1);f.w.toggleSel('todo',2);
  [...f.$('sel-actions').querySelectorAll('button')].find(x=>x.textContent==='Дата…').click();
  assert.equal(f.$('record-bulk-action').value,'plan_day');assert.equal(f.$('record-bulk-value').type,'date');
  assert.match(f.$('records-sheet').textContent,/сроки и все напоминания останутся прежними/);
  const apply=f.$('records-sheet').querySelector('[data-record-bulk-apply]');apply.click();await delay(5);assert.equal(writes.length,0);
  f.$('record-bulk-value').value='2027-01-12';f.w.confirm=text=>{prompts.push(text);return false;};apply.click();assert.equal(writes.length,0);assert.match(prompts.at(-1),/12\.01\.2027.*2 записей.*напоминания не изменятся/);
  f.w.confirm=text=>{prompts.push(text);return true;};f.w.navigator.onLine=false;apply.click();await waitFor(()=>!f.w.NPRecords.isMutating(),'Offline date action did not finish');assert.equal(writes.length,0);assert.equal(f.w._selMode,true);assert.equal((await f.W.operations()).length,0);
  f.w.navigator.onLine=true;apply.click();apply.click();await waitFor(()=>!f.w.NPRecords.isMutating(),'Date action did not finish');
  assert.deepEqual(writes,[{type:'todo',ids:[1,2],expected:[{id:1,revision:'r1'},{id:2,revision:'r2'}],action:'plan_day',value:'2027-01-12'}]);assert.equal(f.w._selMode,false);assert.equal(f.$('records-sheet'),null);
 }finally{await f.close();}
});

test('existing deadline batch states reminder consequences separately from plan date',async()=>{
 const server=state();server.todos=[{id:1,text:'Task',list:'default',_revision:'r1'}];let prompt='',writes=[];
 server.managementTransport=(path,opt,json)=>{writes.push(JSON.parse(opt.body));return json({ok:true,count:1});};
 const f=await fixture({server});try{
  f.w.showTab('todos');await f.w.loadTodos();f.w.enterSelMode('todo',1);f.w.NPRecords.bulk('deadline_at');
  assert.equal(f.$('record-bulk-value').type,'datetime-local');assert.match(f.$('records-sheet').textContent,/Срок — не дата плана.*Автоматические напоминания/);
  f.$('record-bulk-value').value='2027-01-12T10:30';f.w.confirm=text=>{prompt=text;return false;};f.$('records-sheet').querySelector('[data-record-bulk-apply]').click();
  assert.match(prompt,/2027-01-12 10:30 МСК.*Автоматические напоминания.*отдельные напоминания и даты планов не изменятся/);assert.equal(writes.length,0);
 }finally{await f.close();}
});

test('cold watch draft waits for actual module and keeps text through restoration',async()=>{
 const server=state();server.coldDelay={watch:250};
 const key='npcore_workspace_v1:507121583:drafts',storage={[key]:JSON.stringify({'watch-list':{root:'watch-list',fields:{'wt-url':'https://example.test/synthetic','wt-cond':'ниже 100'},baseline:{'wt-url':'','wt-cond':''},updated:1}})};
 const f=await fixture({server,storage});
 try{
   assert.equal(f.$('wt-url'),null);
   await f.W.openDraft('watch-list');
   await waitFor(()=>f.$('wt-url')?.value==='https://example.test/synthetic','cold watch draft restored');
   assert.equal(f.$('wt-cond').value,'ниже 100');
   assert.equal(f.W.drafts()['watch-list'].fields['wt-url'],'https://example.test/synthetic');
   assert.equal(f.w.document.querySelectorAll('script[src*="/miniapp/watch.js?"]').length,1);
 }finally{await f.close();}
});
test('cold word editor restores its draft after the shared dictionary becomes available',async()=>{
 const server=state();server.coldDelay={words:250};
 const key='npcore_workspace_v1:507121583:drafts',storage={[key]:JSON.stringify({'wd-ed-ov:new':{root:'wd-ed-ov',fields:{'wd-ed-w':'синтетическое слово','wd-ed-d':'синтетическое определение'},baseline:{'wd-ed-w':'','wd-ed-d':''},updated:1}})};
 const f=await fixture({server,storage});
 try{
   assert.equal(f.$('wd-in'),null);
   await f.W.openDraft('wd-ed-ov:new');
   await waitFor(()=>f.$('wd-ed-w')?.value==='синтетическое слово','cold word draft restored');
   assert.equal(f.$('wd-ed-d').value,'синтетическое определение');
   assert.equal(f.W.drafts()['wd-ed-ov:new'].fields['wd-ed-d'],'синтетическое определение');
   assert.equal(f.w.document.querySelectorAll('script[src*="/miniapp/words.js?"]').length,1);
 }finally{await f.close();}
});

test('quick input checkpoints remaining items before transmitting the next one',async()=>{
 const server=state();server.quickParse={ok:true,ai:true,items:[{type:'note',text:'Первая'},{type:'todo',text:'Вторая'}]};
 const f=await fixture({server});
 let resume;
 try {
  f.w.qaddOpen({autoVoice:false});f.type('qadd-in','Две записи');await f.w.qaddGo();
  let requests=0;
  server.workspaceTransport=async opt=>{
   const env=JSON.parse(opt.body);requests++;
   if(requests===2) await new Promise(resolve=>{resume=resolve;});
   return new Response(JSON.stringify({ok:true,id:requests}),{status:200});
  };
  const saving=f.w.qaddGo();
  await waitFor(()=>typeof resume==='function','Second save never started');
  const draft=f.W.drafts()['qadd-ov'];
  try {assert.deepEqual(Array.from(draft?.items || [],x=>x.text),['Вторая']);}
  finally {resume();await saving;}
 } finally {await f.close();}
});

test('quick input reload after commit reuses the saved receipt without duplicating',async()=>{
 const server=state();server.quickParse={ok:true,ai:true,items:[{type:'note',text:'После обрыва'}]};
 const f=await fixture({server});let crashStorage, token;
 try {
   f.w.qaddOpen({autoVoice:false});f.type('qadd-in','После обрыва');await f.w.qaddGo();
   server.workspaceTransport=async opt=>{
     const envelope=JSON.parse(opt.body);token=envelope.request_id;
     server.receipts.set('507121583:'+token,{ok:true,id:1});
     server.notes.push({id:1,text:envelope.body.text,user_id:507121583,tags:[]});
     server.id=1; crashStorage=f.saved();
     return new Response(JSON.stringify({ok:true,id:1}));
   };
   await f.w.qaddGo();
   assert.ok(crashStorage);assert.ok(token);
 } finally {await f.close();}
 server.workspaceTransport=null;
 const reopened=await fixture({server,storage:crashStorage,db:f.db});
 try {
   await reopened.W.openDraft('qadd-ov');
   assert.equal(reopened.w.eval('_qaItems')[0].workspaceReceipt,token);
   await reopened.w.qaddGo();
   assert.equal(server.envelopes.at(-1).request_id,token);
   assert.equal(server.notes.length,1);
 } finally {await reopened.close();}
});

test('same-window account change blocks stale mutations instead of bypassing queue',async()=>{
 const f=await fixture();
 try{
   const before=f.server.requests.length;
   f.w.Telegram.WebApp.initDataUnsafe.user.id=333;
   await assert.rejects(post(f,'/api/notes',{text:'Старый черновик'}),/Аккаунт изменился/);
   assert.equal(f.server.requests.slice(before).filter(([path,method])=>path==='/api/notes'&&method==='POST'||path==='/api/workspace/create').length,0);
 }finally{f.w.Telegram.WebApp.initDataUnsafe.user.id=507121583;await f.close();}
});

test('offline shared duplicate rejection never silently resends and can be confirmed with a new receipt',async()=>{
 const server=state(),requests=[];let writes=0,confirmations=0;
 server.workspaceTransport=opt=>{
  const envelope=JSON.parse(opt.body);requests.push(envelope);
  return envelope.body.confirmed_duplicates.includes('Молоко')
    ? (writes++,new Response(JSON.stringify({ok:true,ids:[7]}),{status:200}))
    : new Response(JSON.stringify({ok:false,duplicate_names:['Молоко'],error:'Уже есть в списке: Молоко'}),{status:422});
 };
 const f=await fixture({server,offline:true});try{
  const path='/api/shared/9/items',body={text:'Молоко',quantity:'1',unit:'л',confirmed_duplicates:[]};
  const saved=await post(f,path,body);assert.equal(saved.status,202);
  await f.W.showDrafts();const row=f.w.document.querySelector('[data-operation-id]');
  f.w.navigator.onLine=true;await f.W.flush();
  assert.equal(writes,0);assert.equal((await f.W.operations())[0].state,'error');
  const confirm=row.querySelector('[data-confirm-duplicates]');assert.equal(confirm.hidden,false);
  await f.W.flush();assert.equal(requests.length,1);
  f.w.confirm=()=>{confirmations++;return false;};await confirm.onclick();
  assert.equal(requests.length,1);
  f.w.confirm=()=>{confirmations++;return true;};await confirm.onclick();
  assert.equal(writes,1);assert.equal(requests.length,2);assert.equal(confirmations,2);
  assert.notEqual(requests[0].request_id,requests[1].request_id);
  assert.deepEqual(requests[1].body.confirmed_duplicates,['Молоко']);
  assert.equal((await f.W.operations()).length,0);
 }finally{await f.close();}
});

test('online duplicate race leaves the shopping draft and no phantom queued operation',async()=>{
 const server=state(),requests=[];
 server.workspaceTransport=opt=>{
  requests.push(JSON.parse(opt.body));
  return new Response(JSON.stringify({ok:false,duplicate_names:['Молоко'],error:'Уже есть в списке: Молоко'}),{status:422});
 };
 const f=await fixture({server});try{
   f.w.showTab('shared');await f.w.shOpen(9);
   f.type('sh-add-in','Молоко');
   await f.w.shAdd();
   assert.equal(requests.length,1);
   assert.deepEqual(requests[0].body.confirmed_duplicates,[]);
   assert.equal(f.$('sh-add-in').value,'Молоко');
   assert.equal((await f.W.operations()).length,0);
   assert.ok(f.toasts.some(x=>x.includes('Уже есть в списке')));
 }finally{await f.close();}
});


test('manual store visit uses authenticated online request once, preserves draft, and hides bought items only while active',async()=>{
 const server=state(),requests=[];let active=false,rev=1;
 const uid=507121583,until=Date.now()/1000+3600;
 const items=[{id:7,text:'Хлеб',done:false,quantity:'1',unit:'шт',version:1,added_by:'Я'},
  {id:8,text:'Сыр',done:true,quantity:'1',unit:'шт',version:1,done_by:'Я'}];
 server.sharedDetail=()=>({ok:true,id:9,items:items.slice(),members:[{uid,name:'Я',status:'active',role:'owner',me:true}],
  groups:[],title:'Продукты',kind:'shop',role:'owner',rev,store_visits:active?
  [{uid,name:'Я',me:true,session_id:requests[0].body.request_id,start_item_id:8,expires_at:until,started_at:until-3600}]:[]});
 server.storeVisitTransport=(path,opt,json)=>{
  requests.push({path,body:JSON.parse(opt.body),auth:new Headers(opt.headers).get('X-Telegram-Init-Data')});
  active=requests.at(-1).body.action==='start';rev++;
  return json({ok:true,active,changed:true,recipients:active?1:0});
 };
 const f=await fixture({server});try{
   f.w.showTab('shared');await f.w.shOpen(9);f.type('sh-add-in','Черновик');
   assert.ok(f.$('sh-item-8'));
   f.w.confirm=()=>false;await f.W.changeStoreVisit(9);assert.equal(requests.length,0);
   f.w.confirm=()=>true;f.w.navigator.onLine=false;await f.W.changeStoreVisit(9);assert.equal(requests.length,0);
   f.w.navigator.onLine=true;
   await Promise.all([f.W.changeStoreVisit(9),f.W.changeStoreVisit(9)]);
   assert.equal(requests.length,1);assert.equal(requests[0].auth,'signed');assert.equal(requests[0].body.action,'start');
   assert.match(requests[0].body.request_id,/^[a-f0-9]{32}$/);
   assert.equal(f.$('sh-add-in').value,'Черновик');assert.equal(f.$('sh-item-8'),null);
   items.push({id:9,text:'Молоко',done:false,quantity:'1',unit:'л',version:1,added_by:'Другой'});rev++;
   await f.w._shLoadList(true);
   assert.ok(f.$('sh-item-9').querySelector('.np-store-new-tag'));
   assert.ok(!f.$('sh-item-7').querySelector('.np-store-new-tag'));
   await f.W.changeStoreVisit(9);
   assert.deepEqual(requests[1].body,{action:'finish',session_id:requests[0].body.request_id});
   assert.ok(f.$('sh-item-8'));assert.equal(f.$('sh-add-in').value,'Черновик');
   assert.equal((await f.W.operations()).length,0);
 }finally{await f.close();}
});

test('stalled shared GET releases the read slot, uses cached records and then recovers',async()=>{
 const server=state();server.notes=[{id:1,text:'Сохранённая копия',user_id:507121583}];
 const f=await fixture({server});const old=f.w.fetch,oldTimer=f.w.setTimeout;
 try{
  await f.W.readJson('/api/notes');
  f.w.setTimeout=(fn,ms,...rest)=>oldTimer.call(f.w,fn,ms===12000?25:ms,...rest);
  let calls=0;
  f.w.fetch=(path,opt)=>{
   if(path!=='/api/notes')return old(path,opt);
   calls++;
   return new Promise((resolve,reject)=>{
    assert.ok(opt.signal);
    opt.signal.addEventListener('abort',()=>reject(Error('timed out')),{once:true});
   });
  };
  const [a,b]=await Promise.all([f.W.readJson('/api/notes'),f.W.readJson('/api/notes')]);
  assert.equal(calls,1);assert.equal(a[0].text,'Сохранённая копия');assert.deepEqual(a,b);
  f.w.fetch=old;server.notes[0].text='Свежая копия';
  assert.equal((await f.W.readJson('/api/notes'))[0].text,'Свежая копия');
 }finally{f.w.fetch=old;f.w.setTimeout=oldTimer;await f.close();}
});

test('first shopping load failure offers a working retry and preserves existing input on subsequent failure',async()=>{
 const f=await fixture();const old=f.w.fetch;
 try{
  await f.W.clearReadCache();
  f.w.fetch=(path,opt)=>path==='/api/shop'?Promise.reject(Error('offline')):old(path,opt);
  f.w.showTab('shop');await f.w.loadShop();
  const box=f.$('shop-list');
  assert.match(box.textContent,/Ошибка загрузки/);
  assert.equal(box.querySelector('.loading'),null);
  const retry=box.querySelector('button');assert.equal(retry.textContent,'Повторить');
  f.w.fetch=old;retry.click();await waitFor(()=>f.$('shop-in'),'Retry did not render the shopping list');
  f.type('shop-in','Не потерять текст');
  await f.W.clearReadCache();
  f.w.fetch=(path,opt)=>path==='/api/shop'?Promise.reject(Error('offline')):old(path,opt);
  await f.w.loadShop();assert.equal(f.$('shop-in').value,'Не потерять текст');
 }finally{f.w.fetch=old;await f.close();}
});

test('changing rest settings in focused workout never creates a checklist draft',async()=>{
 const server=state();server.checks=[{name:'Зал',kind:'sport',total:1,done:0,items:[{t:'Приседания',d:false}]}];
 const f=await fixture({server});try{
  f.w.HTMLElement.prototype.scrollIntoView=function(){};
  f.w.eval(fs.readFileSync(__dirname+'/miniapp_modules/workout.js','utf8'));
  f.w.showTab('checks');await f.w.loadChecks('sport','checks-list');f.w.NPWorkout.sync();
  f.$('check-card-0').querySelector('.npw-mode').click();
  assert.ok(f.$('checks-list').contains(f.$('rest-timer')));
  f.type('rest-minutes','2');f.$('rest-minutes').dispatchEvent(new f.w.Event('change',{bubbles:true}));
  f.W.captureAll();assert.equal(f.W.drafts()['checks-list'],undefined);
  assert.equal(f.$('rest-minutes').value,'2');
  f.$('check-card-0').querySelector('.npw-mode').click();
  f.type('add-check-0','Новое упражнение');
  assert.equal(f.W.drafts()['checks-list'].fields['add-check-0'],'Новое упражнение');
  assert.equal(f.W.drafts()['checks-list'].fields['rest-minutes'],undefined);
 }finally{await f.close();}
});
test('birthday search is not an unfinished record',async()=>{
 const f=await fixture();try{
  f.w.showTab('birthdays');await f.w.loadBirthdays();
  f.type('bday-search','Человек');f.W.captureAll();
  assert.equal(f.W.drafts()['birthdays-list'],undefined);assert.equal(f.$('bday-search').value,'Человек');
  f.w.editBirthday(0);f.type('bday-name','Моя правка');
  assert.equal(f.W.drafts()['bday-overlay:0'].fields['bday-name'],'Моя правка');
 }finally{await f.close();}
});
test('old search and rest snapshots are cleaned without discarding real typed exercises',async()=>{
 const key='npcore_workspace_v1:507121583:drafts',storage={[key]:JSON.stringify({
  'checks-list':{root:'checks-list',fields:{'rest-minutes':'2','rest-seconds':'10','rest-auto':true,'add-check-0':'Моё новое упражнение'},baseline:{'rest-minutes':'1','rest-seconds':'30','rest-auto':true,'add-check-0':''},updated:1},
  'birthdays-list':{root:'birthdays-list',fields:{'bday-search':'Человек'},updated:1},
  'checks2-list':{root:'checks2-list',fields:{'rest-minutes':'2','rest-seconds':'10','rest-auto':true},updated:1},
  'qc-overlay:note:new':{root:'qc-overlay',fields:{'qc-text':'Настоящий черновик'},updated:1}
 })};
 const f=await fixture({storage});try{
  const all=f.W.drafts();assert.deepEqual(Object.keys(all).sort(),['checks-list','qc-overlay:note:new']);
  assert.deepEqual(JSON.parse(JSON.stringify(all['checks-list'].fields)),{'add-check-0':'Моё новое упражнение'});
  assert.deepEqual(JSON.parse(JSON.stringify(all['checks-list'].baseline)),{'add-check-0':''});
  assert.equal(all['qc-overlay:note:new'].fields['qc-text'],'Настоящий черновик');
 }finally{await f.close();}
});

test('successful direct birthday edit removes exact draft, rejected edit remains, other drafts survive',async()=>{
 const server=state(),f=await fixture({server});
 try{
  f.w.showTab('birthdays');await f.w.loadBirthdays();f.w.editBirthday(0);
  f.type('bday-name','Моя сохранённая правка');
  assert.ok(f.W.drafts()['bday-overlay:0']);
  server.formTransport=(path,opt,json)=>json({ok:false,error:'Отказ'},422);
  await f.w.saveBirthday();assert.ok(f.W.drafts()['bday-overlay:0']);assert.ok(f.$('bday-overlay').classList.contains('show'));
  server.formTransport=(path,opt,json)=>{server.birthdays=[{idx:0,...JSON.parse(opt.body)}];return json({ok:true});};
  await f.w.saveBirthday();f.W.captureAll();
  assert.equal(f.W.drafts()['bday-overlay:0'],undefined);
  await f.W.showDrafts();assert.match(f.$('workspace-sheet').textContent,/Черновики · 0/);
 }finally{await f.close();}
});
test('successful direct subscription, expense, meter edit and meter readings clear their own drafts',async()=>{
 const server=state(), f=await fixture({server});
 server.formTransport=(path,opt,json)=>json({ok:true,saved:1});
 try{
  f.w.subsOpenForm({id:9,name:'Подписка',amount:12,currency:'RUB',period:'month'});f.type('subs-f-name','Новое имя');
  assert.ok(f.W.drafts()['subs-overlay:9']);await f.w.subsSave();assert.equal(f.W.drafts()['subs-overlay:9'],undefined);
  f.w.eval(financeSource);f.w._expData={today:'2026-10-10',days:[{items:[{id:7,amount:20,note:'Расход',day:'2026-10-10',category:'other'}]}]};
  f.w.expEdit(7);f.type('exp-f-note','Новый расход');assert.ok(f.W.drafts()['exp-overlay:7']);await f.w.expSave();assert.equal(f.W.drafts()['exp-overlay:7'],undefined);
  f.w._mtrData={today:'2026-10-10',kinds:[{id:'cold',title:'Вода',emoji:'💧',unit:'м³'}],meters:[{id:1,name:'Вода',kind:'cold',unit:'м³',emoji:'💧'}]};
  f.w.mtrAddOpen(1);f.type('mtr-a-name','Новый счётчик');assert.ok(f.W.drafts()['mtr-add-overlay:1']);await f.w.mtrAddSave();assert.equal(f.W.drafts()['mtr-add-overlay:1'],undefined);
  f.w._mtrData={today:'2026-10-10',meters:[{id:1,name:'Вода',emoji:'💧'}]};f.w.mtrEnter();f.type('mtr-r-1','17');assert.ok(f.W.drafts()['mtr-overlay']);await f.w.mtrEnterSave();assert.equal(f.W.drafts()['mtr-overlay'],undefined);
 }finally{await f.close();}
});
test('late save response preserves a newer unsaved edit and reopening the same form',async()=>{
 const f=await fixture();try{
  f.w.showTab('birthdays');await f.w.loadBirthdays();f.w.editBirthday(0);f.type('bday-name','Первый вариант');
  const checkpoint=f.W.saveCheckpoint('bday-overlay');f.type('bday-name','Новый вариант');
  await f.W.acknowledgeSaved(checkpoint);assert.equal(f.W.drafts()['bday-overlay:0'].fields['bday-name'],'Новый вариант');
  f.w.closeBdayModal();f.w.editBirthday(0);f.type('bday-name','Третья правка');
  await f.W.acknowledgeSaved(checkpoint);assert.equal(f.W.drafts()['bday-overlay:0'].fields['bday-name'],'Третья правка');
 }finally{await f.close();}
});
test('fresh birthday list reconciles only completely identical saved edits, not new or different drafts',async()=>{
 const fields={'bday-name':'ДР человека','bday-day':'7','bday-month':'1','bday-year':'','bday-gifts':''};
 const keys=Object.assign({},fields,{'bday-name':'Настоящий черновик'});
 const storage={'npcore_workspace_v1:507121583:drafts':JSON.stringify({
  'bday-overlay:0':{root:'bday-overlay',fields,baseline:keys,updated:1},
  'bday-overlay:1':{root:'bday-overlay',fields:keys,baseline:fields,updated:2},
  'bday-overlay:new':{root:'bday-overlay',fields,updated:3}
 })};
 const server=state();server.birthdays=[{idx:0,name:fields['bday-name'],day:7,month:1},{idx:1,name:'Иное',day:7,month:1}];
 const f=await fixture({server,storage});try{
  await f.w.loadBirthdays();
  assert.equal(f.W.drafts()['bday-overlay:0'],undefined);
  assert.ok(f.W.drafts()['bday-overlay:1']);assert.ok(f.W.drafts()['bday-overlay:new']);
 }finally{await f.close();}
});

test('saving one checklist field cannot erase another unfinished exercise',async()=>{
 const server=state(),f=await fixture({server});try{
   f.w.showTab('checks');await waitFor(()=>f.w.eval('currentTab')==='checks','Checklists tab');
   const root=f.$('checks-list');
   root.innerHTML='<input id="add-check-0"><input id="add-check-1">';
   f.w._checksCache=[{name:'Первая',items:[]},{name:'Вторая',items:[]}];
   f.W.formOpened('checks-list');
   f.type('add-check-0','Сохранить');f.type('add-check-1','Оставить черновик');
   const savedField=f.W.fieldCheckpoint(f.$('add-check-0'));
   const r=await post(f,'/api/checks/add',{name:'Первая',text:'Сохранить'});
   assert.equal((await r.json()).ok,true);
   f.W.acknowledgeField(savedField);
   assert.equal(f.W.drafts()['checks-list'].fields['add-check-0'],'');
   assert.equal(f.W.drafts()['checks-list'].fields['add-check-1'],'Оставить черновик');
 }finally{await f.close();}
});
test('new birthday online and durable offline save have no duplicate draft',async()=>{
 const f=await fixture();try{
   f.w.showTab('birthdays');await f.w.loadBirthdays();
   f.w.openBdayModal();f.type('bday-name','ДР нового человека');
   assert.ok(f.W.drafts()['bday-overlay:new']);await f.w.saveBirthday();f.W.captureAll();
   assert.equal(f.W.drafts()['bday-overlay:new'],undefined);
   f.w.openBdayModal();f.type('bday-name','ДР офлайн');f.w.navigator.onLine=false;
   await f.w.saveBirthday();f.W.captureAll();assert.equal(f.W.drafts()['bday-overlay:new'],undefined);
   assert.ok((await f.W.operations()).some(x=>x.body.name==='ДР офлайн'));
 }finally{await f.close();}
});
test('birthday default title and date alone are not a record draft',async()=>{
 const f=await fixture();try{
   f.w.openBdayModal();f.type('bday-day','7');f.W.captureAll();
   assert.equal(f.W.drafts()['bday-overlay:new'],undefined);
   f.type('bday-name','ДР человека');assert.ok(f.W.drafts()['bday-overlay:new']);
 }finally{await f.close();}
});
test('direct geo reminder creation and edit clear confirmed drafts only',async()=>{
 const server=state(),f=await fixture({server});
 let writes=[];
 try{
   f.w.openCreateModal();f.type('rem-text','Встреча в парке');
   f.$('rem-datetime').value=new Date(Date.now()+3600000).toISOString().slice(0,16);
   f.$('rem-geo-enabled').checked=true;f.$('rem-geo-enabled').dispatchEvent(new f.w.Event('change',{bubbles:true}));
   f.type('rem-geo-coords','55.7, 37.6');f.type('rem-geo-name','Парк');
   assert.ok(f.W.drafts()['modal-overlay:new']);
   server.formTransport=(path,opt,json)=>{writes.push([path,opt.method,JSON.parse(opt.body)]);return json({ok:false,error:'Отказ'},422)};
   await f.w.saveReminder();assert.ok(f.W.drafts()['modal-overlay:new']);
   server.formTransport=(path,opt,json)=>{writes.push([path,opt.method,JSON.parse(opt.body)]);return json({ok:true,id:31})};
   await f.w.saveReminder();assert.equal(f.W.drafts()['modal-overlay:new'],undefined);
   assert.equal(writes.at(-1)[0],'/api/reminders');assert.equal(writes.at(-1)[2].geo_lat,55.7);
   assert.equal((await f.W.operations()).length,0);
   f.w.openEditModal({id:31,text:'Встреча в парке',datetime_local:new Date(Date.now()+3600000).toISOString().slice(0,16),geo_lat:55.7,geo_lon:37.6,geo_place_name:'Парк'});
   f.type('rem-text','Новая встреча');assert.ok(f.W.drafts()['modal-overlay:31']);
   await f.w.saveReminder();assert.equal(f.W.drafts()['modal-overlay:31'],undefined);
   assert.equal(writes.at(-1)[0],'/api/reminders/31');assert.equal(writes.at(-1)[2].geo_lat,55.7);
   assert.equal((await f.W.operations()).length,0);
 }finally{await f.close();}
});

test('event preparation sheet uses linked records, keeps unrelated drafts, and confirms exact departure time',async()=>{
 const server=state(),when='2030-01-13T19:00';
 let event={id:25,text:'Концерт',datetime:when,location:'',route_url:'',version:'a'.repeat(64)},items=[],created=[];
 server.eventTransport=(path,opt,json)=>{
  if(path.endsWith('/preparation')){
   if(opt.method==='PATCH'){
    const body=JSON.parse(opt.body);assert.equal(body.expected,event.version);event={...event,location:body.location,route_url:body.route_url,version:'b'.repeat(64)};return json({ok:true,event});
   }
   return json({ok:true,event,items});
  }
  if(path.endsWith('/prepare-link'))return json({ok:true,key:'calendar_event:25:stable'});
  if(path.includes('/todo_done/')){items.find(x=>x.type==='todo').done=JSON.parse(opt.body).done;return json({ok:true});}
  if(path.endsWith('/links')&&opt.method==='DELETE'){const target=JSON.parse(opt.body);items=items.filter(x=>x.id!==target.id||x.type!==target.type);return json({ok:true});}
  return json({ok:true,items});
 };
 server.workspaceTransport=async(opt,w)=>{
  let record,path;
  if(opt.body instanceof FormData){record=JSON.parse(opt.body.get('record'));path='/api/records/with-attachments';assert.equal(opt.body.getAll('files')[0].name,'ticket.pdf');}
  else {const envelope=JSON.parse(opt.body);record=envelope.body;path=envelope.path;}
  assert.deepEqual(record.link_to,{type:'calendar_event',id:25,key:'calendar_event:25:stable'});
  created.push({record,path});
  const kind=record.type||path.split('/').pop().replace(/s$/,''),id=100+created.length;
  items.push({type:kind,id,text:record.text,done:false,status:'active',datetime_local:record.datetime||null,
    attachments:path.includes('attachments')?[{id:'a1',name:'ticket.pdf',mime:'application/pdf'}]:[]});
  return new Response(JSON.stringify({ok:true,id}),{status:200,headers:{'Content-Type':'application/json'}});
 };
 const f=await fixture({server});try{
   await f.w.qcOpen('note');f.type('qc-text','Независимый черновик');
   await f.w.NPRecords.open('calendar_event',25);
   const box=f.$('records-sheet'),control=label=>[...box.querySelectorAll('button')].find(x=>x.textContent===label);
   const change=(label,value)=>{const input=box.querySelector('[aria-label="'+label+'"]');input.value=value;input.dispatchEvent(new f.w.Event('input',{bubbles:true}));};
   assert.match(box.textContent,/Подготовка к событию.*Концерт/s);
   assert.equal(f.w.NPRecords.eventDepartureTime(when,60),'2030-01-13T18:00');
   assert.equal(f.w.NPRecords.eventDepartureTime('2030-01-13T00:15',30),'2030-01-12T23:45');
   change('Адрес события','Зал');change('Ссылка на маршрут','https://example.test/route');control('Сохранить маршрут').click();
   await waitFor(()=>event.location==='Зал'&&!control('Сохранить маршрут').disabled,'Route did not save');
   change('Новая задача к событию','Распечатать билеты');control('Добавить задачу').click();
   await waitFor(()=>box.textContent.includes('Распечатать билеты')&&!control('Добавить задачу').disabled,'Task not linked');
   control('✓ Выполнить').click();await waitFor(()=>box.textContent.includes('Готово: 1 из 1')&&!control('Прикрепить файлы').disabled,'Task completion not reflected');
   const file=box.querySelector('input[type=file]');Object.defineProperty(file,'files',{value:[new File(['fixture'],'ticket.pdf',{type:'application/pdf'})],configurable:true});
   control('Прикрепить файлы').click();await waitFor(()=>box.textContent.includes('ticket.pdf')&&!control('Прикрепить файлы').disabled,'Ticket not linked');
   change('За сколько минут выйти','45');control('Создать напоминание о выходе').click();
   await waitFor(()=>box.textContent.includes('Выходить: Концерт')&&!control('Создать напоминание о выходе').disabled,'Reminder not linked');
   assert.equal(created.at(-1).record.datetime,'2030-01-13T18:15');
   control('Создать напоминание о выходе').click();await waitFor(()=>box.textContent.includes('Такое напоминание уже связано'),'Duplicate departure not blocked');
   assert.equal(created.length,3);
   assert.equal(f.W.drafts()['qc-overlay:note:new'].fields['qc-text'],'Независимый черновик');
   assert.equal((await f.W.operations()).length,0);
 }finally{await f.close();}
});

'use strict';
// Local HTTP server and real Chrome Resource Timing; synthetic Telegram and records.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const {chromium}=require('playwright');
const fixture=fs.readFileSync('test_workspace.cjs','utf8');
const start=fixture.indexOf('const fetchMock=async'),end=fixture.indexOf('// НП: Тестовый XMLHttpRequest',start);
assert.ok(start>=0&&end>start);
const mock=fixture.slice(start,end);
const prelude=String.raw`
const w=window,uid=507121583;
const server=window.__browserServer={
  notes:[],todos:[],shop:[],revision:'one',
  prefs:{today:{order:[],hidden:[],compact:false},version:'one',ok:true},
  uiPrefs:{personal:{hidden_tabs:[],rest_seconds:90},details:{}},
  receipts:new Map(),id:0,requests:[],loseReply:false,status:0,waitShop:null
};
const nativeFetch=window.fetch.bind(window);
window.Telegram={WebApp:{initData:'SYNTHETIC_AUTH_MARKER',initDataUnsafe:{user:{id:uid}},
 platform:'android',themeParams:{},colorScheme:'dark',ready(){},expand(){},onEvent(){},offEvent(){},
 isVersionAtLeast:()=>false,HapticFeedback:{impactOccurred(){},notificationOccurred(){}},
 BackButton:{show(){},hide(){},onClick(){},offClick(){}}}};
`;
const suffix=String.raw`
window.fetch=async (input,opt={})=>{
 const u=new URL(typeof input==='string'?input:input.url,location.href),p=u.pathname;
 if(u.origin!==location.origin)return new Response('',{status:404});
 if(['/api/today','/api/notes','/api/workspace/create','/api/todo_done/987654321'].includes(p))return nativeFetch(input,opt);
 if(p==='/api/watch')return new Response(JSON.stringify({ok:true,items:[],intervals:[{value:180,label:'3 h'}],default_interval:180}),{headers:{'Content-Type':'application/json'}});
 if(p.startsWith('/api/')||p==='/miniapp/version')return fetchMock(input,opt);
 return nativeFetch(input,opt);
};
`;
const requests=[],notes=[];let failNotes=false,stallNotes=false,stallToday=false,done=false,posts=0;
const json=(res,value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
const server=http.createServer(async(req,res)=>{
 const path=new URL(req.url,'http://local').pathname;
 requests.push({path,method:req.method});
 if(path==='/api/today'){
  await new Promise(r=>setTimeout(r,stallToday?2400:65));
  return json(res,{ok:true,date:'2026-12-26',reminders:[],birthdays:[],todos:done?[]:[{id:987654321,text:'SYNTHETIC_TODAY_TASK',list:'Test',priority:'normal',done:false}]});
 }
 if(path==='/api/notes'){
  if(stallNotes){
   res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
   res.write('['); // Headers arrive, but the JSON body does not.
   await new Promise(r=>setTimeout(r,700));
   if(!res.destroyed)res.end(']');
   return;
  }
  await new Promise(r=>setTimeout(r,35));
  return failNotes?json(res,{ok:false,error:'Synthetic unavailable'},503):json(res,notes);
 }
 if(path==='/api/workspace/create'){
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const envelope=JSON.parse(Buffer.concat(chunks).toString());posts++;
  assert.equal(envelope.path,'/api/notes');
  await new Promise(r=>setTimeout(r,90));
  const note={id:notes.length+1,text:envelope.body.text,tags:[],created_at:'2026-12-26 12:00',attachments:[]};
  notes.push(note);return json(res,{ok:true,id:note.id});
 }
 if(path==='/api/todo_done/987654321'){
  await new Promise(r=>setTimeout(r,70));done=true;return json(res,{ok:true});
 }
 if(path==='/telegram-web-app.js'){res.writeHead(200,{'Content-Type':'application/javascript'});return res.end();}
 let name=path==='/miniapp'?'miniapp.html':path.match(/^\/miniapp\/([a-z0-9-]+)\.js$/)?.[1];
 if(!name){res.writeHead(404);return res.end();}
 if(name!=='miniapp.html')name='miniapp_'+name.replace(/-/g,'_')+'.js';
 if(!fs.existsSync(name)){res.writeHead(404);return res.end();}
 res.writeHead(200,{'Content-Type':name==='miniapp.html'?'text/html; charset=utf-8':'application/javascript; charset=utf-8','Cache-Control':'no-store'});
 res.end(fs.readFileSync(name));
});
(async()=>{
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
  const context=await browser.newContext({viewport:{width:360,height:800},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  try{
   await context.addInitScript({content:'(()=>{'+prelude+mock+suffix+'})();'});
   let outside=0;await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():(outside++,r.abort()));
   const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto(origin+'/miniapp',{waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>window.NPMiniappPerformance&&window.NPWorkspace?.ready&&document.getElementById('np-next-menu-button'));
   await page.evaluate(async()=>{await NPWorkspace.ready;});
   await page.waitForFunction(()=>!document.documentElement.classList.contains('np-first-frame-pending'));
   if(await page.getByRole('button',{name:'Закрыть поиск',exact:true}).isVisible())await page.getByRole('button',{name:'Закрыть поиск',exact:true}).click();
   await page.getByText('SYNTHETIC_TODAY_TASK',{exact:true}).first().waitFor();
   const snapshot=()=>page.evaluate(()=>NPMiniappPerformance.snapshot());
   await page.waitForFunction(()=>NPMiniappPerformance.snapshot().api.count>=1);
   const initial=await snapshot();
   assert.ok(initial.todayReady>0&&initial.todayRendered!==null&&initial.domReady>0);
   assert.ok(initial.api.max>=55&&initial.api.traffic.network>=1);
   assert.ok(initial.html.bytes>0&&initial.scripts.count>0);
   // Existing Today completion button, not a synthetic call to the metrics API.
   await page.locator('#today-list .today-card').filter({hasText:'SYNTHETIC_TODAY_TASK'}).locator('button[title="Сделано"]').click();
   await page.waitForFunction(()=>NPMiniappPerformance.snapshot().actions.confirmed.count===1);
   assert.equal(done,true);
   const menu=async tab=>{
    const button=page.locator('#np-next-menu-button');
    if(await button.getAttribute('aria-expanded')!=='true')await button.click();
    await page.locator('.tab[data-tab="'+tab+'"]').click();
    await page.waitForFunction(t=>document.body.dataset.npView===t,tab);
   };
   await menu('watch');await page.locator('#wt-url').waitFor();
   await page.waitForFunction(()=>NPMiniappPerformance.snapshot().lazy['Слежение']>=0);
   await menu('notes');
   // The actual note editor submits through the durable offline queue.
   const save=async text=>{
    await page.evaluate(()=>qcOpen('note'));
    await page.locator('#qc-text').fill(text);
    await page.locator('#qc-save').click();
    await page.locator('#qc-overlay').waitFor({state:'hidden'});
   };
   await save('SYNTHETIC_PRIVATE_NOTE');
   await page.waitForFunction(()=>NPMiniappPerformance.snapshot().saves.confirmed.count===1);
   assert.equal(posts,1);assert.equal(notes[0].text,'SYNTHETIC_PRIVATE_NOTE');
   await page.evaluate(()=>NPWorkspace.readJson('/api/notes',{cache:'no-store'}));
   failNotes=true;
   // Query markers must never show up in the local performance report.
   const cached=await page.evaluate(()=>NPWorkspace.readJson('/api/notes',{cache:'no-store'}));
   assert.ok(cached.some(n=>n.text==='SYNTHETIC_PRIVATE_NOTE'));failNotes=false;
   // An actual HTTP stream that stalls after its headers must fall back,
   // free the coalesced read and allow a fresh request. Shorten only the
   // production 12-second deadline for this isolated browser regression.
   stallNotes=true;
   const stalled=await page.evaluate(async()=>{
    const orig=window.setTimeout;
    window.setTimeout=(fn,ms,...rest)=>orig(fn,ms===12000?180:ms,...rest);
    try{return await NPWorkspace.readJson('/api/notes',{cache:'no-store'});}
    finally{window.setTimeout=orig;}
   });
   assert.ok(stalled.some(n=>n.text==='SYNTHETIC_PRIVATE_NOTE'));
   stallNotes=false;
   const recovered=await page.evaluate(()=>NPWorkspace.readJson('/api/notes',{cache:'no-store'}));
   assert.ok(recovered.some(n=>n.text==='SYNTHETIC_PRIVATE_NOTE'));

   // Disable actual browser transport, not just navigator.onLine: foreground sync may retry an offline queue.
   await context.setOffline(true);
   assert.equal(await page.evaluate(()=>navigator.onLine),false);
   await save('SYNTHETIC_QUEUED_NOTE');
   const after=await snapshot();
   assert.equal(after.saves.confirmed.count,1);assert.equal(after.saves.queued.count,1);assert.equal(posts,1);
   assert.ok(after.localReads.count>=1&&after.switches.count>=2&&after.loaders.count>=1);
   assert.ok((after.saves.confirmed.last||0)>=80&&(after.actions.confirmed.last||0)>=60);
   // Panel refresh/read must not call any telemetry endpoint, perform any
   // write, or produce a request to an external site.
   await menu('system');const panel=page.locator('#np-startup-performance');
   await panel.waitFor();await page.waitForTimeout(300);
   const before=await page.evaluate(()=>JSON.stringify(Object.entries(localStorage)));
   const n=requests.length, ext=outside;
   await page.evaluate(()=>{for(let i=0;i<5;i++){NPMiniappPerformance.snapshot();NPMiniappPerformance.onTab('system');}});
   await page.waitForTimeout(150);
   assert.equal(requests.length,n);assert.equal(outside,ext);
   assert.equal(await page.evaluate(()=>JSON.stringify(Object.entries(localStorage))),before);
   const output=(await panel.textContent())+JSON.stringify(await snapshot());
   assert.match(output,/Записи в локальной очереди, ещё не подтверждены/);
   assert.match(output,/HTTP API/);assert.match(output,/Локальная копия после ошибки чтения/);
   assert.doesNotMatch(output,/SYNTHETIC_AUTH_MARKER|SYNTHETIC_PRIVATE_NOTE|SYNTHETIC_QUEUED_NOTE|SYNTHETIC_TODAY_TASK|987654321|\/api\//);
   for(const width of [320,360]){
     await page.setViewportSize({width,height:800});
     assert.ok(await panel.evaluate(n=>{const r=n.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&n.scrollWidth<=n.clientWidth+1;}),'panel clips at '+width);
   }
   assert.deepEqual(errors,[]);
   console.log('PERFORMANCE_BROWSER_OK',JSON.stringify({api:after.api.count,network:after.api.traffic.network,local:after.localReads.count,confirmed:after.saves.confirmed.count,queued:after.saves.queued.count,action:after.actions.confirmed.count,switches:after.switches.count}));
  }finally{await context.close();}
  // Navigation becomes usable on a genuinely slow initial Today request,
  // rather than keeping the entire WebView invisible until it finishes.
  stallToday=true;done=false;
  const slow=await browser.newContext({viewport:{width:360,height:800},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  try{
   await slow.addInitScript({content:'(()=>{'+prelude+mock+suffix+'})();'});
   await slow.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
   const page=await slow.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto(origin+'/miniapp',{waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>!document.documentElement.classList.contains('np-first-frame-pending'),{},{timeout:2000});
   assert.equal(await page.evaluate(()=>!!window._npcoreTodaySettled),false);
   assert.ok(await page.locator('#np-next-menu-button').isVisible());
   await page.locator('#today-list').getByText('SYNTHETIC_TODAY_TASK',{exact:true}).waitFor();
   assert.deepEqual(errors,[]);
   console.log('SLOW_FIRST_FRAME_OK');
  }finally{await slow.close();}
 }finally{await browser.close();await new Promise(r=>server.close(r));}
})().catch(err=>{console.error(err);server.close();process.exitCode=1;});

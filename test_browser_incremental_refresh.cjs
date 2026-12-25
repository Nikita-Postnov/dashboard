const {chromium,devices}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const html=fs.readFileSync('miniapp.html','utf8');
const fixture=fs.readFileSync('test_workspace.cjs','utf8');
const start=fixture.indexOf('const fetchMock=async');
const end=fixture.indexOf('// НП: Тестовый XMLHttpRequest',start);
assert.ok(start>=0&&end>start,'Workspace mock source');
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
window.Telegram={WebApp:{initData:'fixture-only',initDataUnsafe:{user:{id:uid}},
 platform:'android',themeParams:{},colorScheme:'dark',ready(){},expand(){},onEvent(){},offEvent(){},
 isVersionAtLeast:()=>false,HapticFeedback:{impactOccurred(){},notificationOccurred(){}},
 BackButton:{show(){},hide(){},onClick(){},offClick(){}}}};
`;
const suffix=String.raw`
window.fetch=async (input,opt={})=>{
 const u=new URL(typeof input==='string'?input:input.url,location.href);
 const p=u.pathname;
 const json=d=>new Response(JSON.stringify(d),{headers:{'Content-Type':'application/json'}});
 if(u.origin!==location.origin)return new Response('',{status:404});
 if(p==='/api/checks/toggle'){
  server.requests.push([p,opt.method,opt.body]);
  const b=JSON.parse(opt.body), cl=server.checks.find(c=>c.name===b.name);
  cl.items[b.idx].d=!cl.items[b.idx].d;cl.done=cl.items.filter(x=>x.d).length;
  return json({ok:true});
 }
 if(p==='/api/checks'&&server.delayChecks)await new Promise(r=>setTimeout(r,server.delayChecks));
 if(/^\/api\/todo_done\/\d+$/.test(p)){
  const item=server.todos.find(t=>t.id===Number(p.split('/').pop()));item.done=!item.done;
  return json({ok:true});
 }
 if(p==='/api/shared/1'&&server.sharedDetail)return json(server.sharedDetail);
 if(p==='/api/reminders')return json({ok:true,items:server.reminders||[]});
 if(p==='/api/shared')return json({ok:true,lists:server.sharedLists||[],invites:[]});
 if(p.startsWith('/api/')||p==='/miniapp/version')return fetchMock(input,opt);
 return nativeFetch(input,opt);
};
`;
async function observe(page,root,selectors) {
 await page.evaluate(({root,selectors})=>{
  const host=document.querySelector(root), nodes=selectors.map(s=>host.querySelector(s));
  if(nodes.some(n=>!n))throw Error('Missing observed nodes: '+selectors);
  const old=nodes.map(n=>n.getBoundingClientRect());
  const observation=window.__observation={host,nodes,old,detached:0,blankFrames:0,frames:0,active:true,scroll:window.scrollY,maxAnchorShift:0};
  const inspect=()=>{if(!observation.active)return;observation.frames++;
   if(!host.children.length||host.querySelector(':scope > .loading'))observation.blankFrames++;
   nodes.forEach((n,i)=>{if(n.isConnected)observation.maxAnchorShift=Math.max(observation.maxAnchorShift,Math.abs(n.getBoundingClientRect().top-old[i].top));});
   requestAnimationFrame(inspect);
  };
  observation.observer=new MutationObserver(records=>{
   for(const record of records)for(const removed of record.removedNodes)
    if(nodes.some(n=>removed===n||(removed.nodeType===1&&removed.contains(n))))observation.detached++;
  });
  observation.observer.observe(host,{childList:true,subtree:true});requestAnimationFrame(inspect);
 },{root,selectors});
}
async function verify(page,selectors,{geometry=false,scroll=false}={}){
 await page.waitForTimeout(120);
 const data=await page.evaluate(({selectors,geometry,scroll})=>{
  const o=window.__observation;o.active=false;o.observer.disconnect();
  return {detached:o.detached,blank:o.blankFrames,frames:o.frames,
   same:selectors.every((s,i)=>o.host.querySelector(s)===o.nodes[i]&&o.nodes[i].isConnected),
   geometry:!geometry||o.nodes.every((n,i)=>Math.abs(n.getBoundingClientRect().top-o.old[i].top)<1),
   // A browser may compensate for layout above the viewport via scroll anchoring.
   // The user-visible position, including intermediate frames, is the invariant.
   scroll:!scroll||o.maxAnchorShift<=1,
   maxAnchorShift:o.maxAnchorShift,
   beforeScroll:o.scroll,afterScroll:window.scrollY,positions:o.nodes.map((n,i)=>[o.old[i].top,n.getBoundingClientRect().top])};
 },{selectors,geometry,scroll});
 assert.equal(data.detached,0,JSON.stringify(data));assert.equal(data.blank,0,JSON.stringify(data));
 assert.ok(data.same&&data.geometry&&data.scroll,JSON.stringify(data));assert.ok(data.frames>0);
 return data;
}
async function main(){
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH ? {executablePath:process.env.NPCORE_CHROMIUM_PATH} : {channel:'chrome'})});
 try {
 for(const [name,opts] of [['mobile',{...devices['Pixel 7']}],['desktop',{viewport:{width:1280,height:800}}]]){
  const context=await browser.newContext(opts);
  try{
   await context.addInitScript({content:'(()=>{'+prelude+mock+suffix+'})();'});
   await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!=='https://miniapp.test')return route.abort();
    if(url.pathname==='/miniapp')return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
    if(url.pathname==='/telegram-web-app.js')return route.fulfill({contentType:'application/javascript',body:''});
    const m=/^\/miniapp\/([a-z0-9-]+)\.js$/.exec(url.pathname);
    if(m){
     const file='miniapp_'+m[1].replace(/-/g,'_')+'.js';
     if(fs.existsSync(file))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:fs.readFileSync(file)});
    }
    return route.fulfill({status:404,body:''});
   });
   const page=await context.newPage();
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   try {
   await page.goto('https://miniapp.test/miniapp',{waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>window.NPWorkspace?.ready&&typeof loadChecks==='function');
   await page.evaluate(async()=>{await NPWorkspace.ready;await NPWorkspace.sync();});
   // The app intentionally opens unified search at startup. Dismiss it as a user would.
   const searchClose=page.getByRole('button',{name:'Закрыть поиск',exact:true});
   if(await searchClose.isVisible())await searchClose.click();
   await page.evaluate(async()=>{
    const s=window.__browserServer;
    s.checks=Array.from({length:18},(_,i)=>({name:'Test training '+i,kind:'sport',done:0,total:1,items:[{t:'Exercise '+i,d:false}]}));
    showTab('checks');await loadChecks('sport','checks-list');
   });
   await page.locator('#check-card-17').waitFor();
   await page.waitForFunction(()=>!NPWorkspace.isRefreshing()&&!NPWorkspace.isWriting());
   const checkbox=page.locator('#itm-7-0 .check');
   // Center the item once; later tap at its coordinates without Playwright
   // auto-scrolling after the baseline has been captured.
   await checkbox.evaluate(n=>n.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}));
   await page.waitForTimeout(300);
   const target=await checkbox.boundingBox();
   assert.ok(target,'checkbox coordinates');
   const point={x:target.x+target.width/2,y:target.y+target.height/2};
   assert.equal(await page.evaluate(({x,y})=>document.elementFromPoint(x,y)===document.querySelector('#itm-7-0 .check'),point),true,'checkbox must be hittable');
   const trainingSelectors=['#check-card-7','#check-card-8'];
   await observe(page,'#checks-list',trainingSelectors);
   await page.evaluate(()=>{
    window.__clickTrace=[];
    document.addEventListener('click',e=>__clickTrace.push({target:e.target.id,markup:e.target.outerHTML.slice(0,200),phase:e.eventPhase}),true);
   });
   if(opts.hasTouch)await page.touchscreen.tap(point.x,point.y);else await page.mouse.click(point.x,point.y);
   console.log(name,'checkbox trace',await page.evaluate(()=>({clicks:__clickTrace,markup:document.querySelector('#itm-7-0')?.outerHTML.slice(0,600),cache:window._checksCache?.[7],server:__browserServer.checks[7],requests:__browserServer.requests.slice(-20)})));
   await page.waitForFunction(()=>document.querySelector('#itm-7-0').classList.contains('done'),null,{timeout:5000});
   await page.evaluate(async()=>{__browserServer.delayChecks=250;await loadChecks('sport','checks-list');__browserServer.delayChecks=0;});
   console.log(name,'training checkbox + refresh',await verify(page,trainingSelectors,{geometry:true,scroll:true}));
   await page.locator('#new-check-name').scrollIntoViewIfNeeded();
   await page.locator('#new-check-name').fill('Browser draft');
   await page.locator('#new-check-name').focus();
   await page.evaluate(()=>document.querySelector('#new-check-name').setSelectionRange(2,5));
   await observe(page,'#checks-list',['#new-check-name','#check-card-8']);
   await page.evaluate(async()=>{__browserServer.checks[0].done=1;__browserServer.checks[0].items[0].d=true;await loadChecks('sport','checks-list');});
   await verify(page,['#new-check-name','#check-card-8']);
   assert.deepEqual(await page.locator('#new-check-name').evaluate(n=>[n.value,n.selectionStart,n.selectionEnd,document.activeElement===n]),['Browser draft',2,5,true]);
   console.log(name,'training draft and caret PASS');
   await page.evaluate(async()=>{
    document.activeElement?.blur();__browserServer.todos=Array.from({length:14},(_,i)=>({id:i+1,text:'Task '+i,done:false,list:'default',priority:'normal',tags:[],created_at:'2026-10-01 09:00'}));
    showTab('todos');await loadTodos();
   });
   await page.locator('#todo-2').waitFor();
   await observe(page,'#todos-list',['#todo-2','#todo-3']);
   await page.evaluate(async()=>{await doneTodo(1);await loadTodos();});
   await page.waitForFunction(()=>window._todosCache?.find(x=>x.id===1)?.done);
   console.log(name,'tasks update',await verify(page,['#todo-2','#todo-3']));
   await page.evaluate(async()=>{
    __browserServer.notes=Array.from({length:10},(_,i)=>({id:i+1,text:'Note '+i,tags:[],created_at:'2026-10-01 09:00'}));
    showTab('notes');await loadNotes();
   });
   await page.locator('#note-2').waitFor();
   await observe(page,'#notes-list',['#note-2','#note-3']);
   await page.evaluate(async()=>{__browserServer.notes[0].text='Updated note';await loadNotes();});
   await page.waitForFunction(()=>document.querySelector('#note-1')?.textContent.includes('Updated note'));
   console.log(name,'notes update',await verify(page,['#note-2','#note-3']));
   await page.evaluate(async()=>{
    const s=__browserServer;
    s.reminders=Array.from({length:6},(_,i)=>({id:i+1,text:'Reminder '+i,kind:'once',status:'active',next_run_utc_ts:Math.floor(Date.now()/1000)+3600*(i+1),attachments:[]}));
    showTab('reminders');await loadReminders();
   });
   await page.locator('#rem-3').waitFor();
   await observe(page,'#reminders-list',['#rem-2','#rem-3']);
   await page.evaluate(async()=>{__browserServer.reminders[0].status='paused';await loadReminders();});
   await page.waitForFunction(()=>document.querySelector('#rem-1')?.classList.contains('paused'));
   console.log(name,'reminders refresh',await verify(page,['#rem-2','#rem-3'],{geometry:false}));
   await page.evaluate(async()=>{
    const s=__browserServer;
    s.sharedDetail={ok:true,id:1,title:'Browser shared list',kind:'shop',role:'owner',rev:1,groups:[{id:1,title:'Test group'}],members:[],
     items:Array.from({length:4},(_,i)=>({id:i+1,text:'Item '+i,group_id:1,version:1,quantity:1,unit:'шт',done:false,added_by:'Test'}))};
    s.sharedLists=[{id:1,title:'Browser shared list',kind:'shop',role:'owner',open:4,total:4}];
    showTab('shared');await shOpen(1);
   });
   await page.locator('#sh-item-4').waitFor();
   await page.locator('#sh-add-in').fill('Shared draft');
   await page.locator('#sh-add-in').focus();
   await page.evaluate(()=>document.querySelector('#sh-add-in').setSelectionRange(2,5));
   const sharedSelectors=['#sh-add-in','[data-np-key="group-open:1"]','#sh-item-2','#sh-item-3'];
   await observe(page,'#shared-list',sharedSelectors);
   await page.evaluate(async()=>{const d=__browserServer.sharedDetail;d.items[0].text='Updated item';d.items[0].version++;d.rev++;await _shLoadList(true);});
   await page.waitForFunction(()=>document.querySelector('#sh-item-1')?.textContent.includes('Updated item'));
   console.log(name,'shared background refresh',await verify(page,sharedSelectors));
   assert.deepEqual(await page.locator('#sh-add-in').evaluate(n=>[n.value,n.selectionStart,n.selectionEnd,document.activeElement===n]),['Shared draft',2,5,true]);
   await page.evaluate(async()=>{document.activeElement?.blur();showTab('today');await loadToday();});
   const todaySelectors=['[data-workspace-block="todos"]','[onclick="showTab(\'todos\',2)"]','[onclick="showTab(\'todos\',3)"]'];
   await page.locator(todaySelectors[1]).waitFor();
   await observe(page,'#today-list',todaySelectors);
   await page.evaluate(async()=>{__browserServer.todos.find(t=>t.id===1).text='Updated Today task';await loadToday();});
   await page.waitForFunction(()=>document.querySelector('#today-list')?.textContent.includes('Updated Today task'));
   console.log(name,'Today refresh',await verify(page,todaySelectors));
   await page.evaluate(()=>{NPWorkspace.showToday();qcOpen('note');_focusField('qc-text');});
   assert.equal(await page.locator('#qc-text').evaluate(n=>document.activeElement===n),true,'editor focus above workspace');
   await page.locator('#qc-text').press('Shift+Tab');
   assert.equal(await page.locator('#workspace-sheet').count(),1);
   console.log(name,'editor stacking PASS');
   if(errors.length)console.log(name,'PAGE_ERRORS',JSON.stringify(errors));
   await page.screenshot({path:'browser-'+name+'.png'});
   }catch(error){
    await page.screenshot({path:'browser-'+name+'-failure.png'}).catch(()=>{});
    console.log(name,'PAGE_ERRORS',JSON.stringify(errors));throw error;
   }
  }finally{await context.close();}
 }
 }finally{await browser.close();}
 console.log('REAL_BROWSER_REFRESH_OK');
}
main().catch(e=>{console.error(e);process.exitCode=1;});

const {chromium}=require('playwright');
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
 const match=/^\/api\/calendar\/(\d{4})\/(\d{1,2})$/.exec(p);
 if(match){
  server.requests.push([p,opt.method||'GET']);
  if(server.calendarOffline)throw Error('offline synthetic');
  const year=Number(match[1]), month=Number(match[2]), day=match[1]+'-'+match[2].padStart(2,'0')+'-02';
  server.planDate=day;
  server.todos=[{id:21,text:'Длинное синтетическое название плана для проверки мобильной строки',list:'Планы на день',plan_day:day,plan_time:'09:30',done:false},
    {id:22,text:'Завершённый план без времени',list:'Планы на день',plan_day:day,done:true}];
  const rows=[
   {type:'plan',id:21,text:server.todos[0].text,plan_day:day,time:'09:30',deadline_time:'18:00',done:false},
   {type:'plan',id:22,text:server.todos[1].text,plan_day:day,time:null,done:true},
   {type:'todo',id:23,text:'Срок обычной задачи',time:'13:00'},
   {type:'reminder',id:24,text:'Независимое напоминание',time:'14:00'},
   {type:'event',id:25,text:'Личное событие',time:'15:00'},
   {type:'birthday',text:'День рождения'}];
  return json({year,month,days:{'2':server.calendarLegacy?rows.slice(2):rows},...(!server.calendarLegacy?{plans_included:true}:{})});
 }
 if(p.startsWith('/api/')||p==='/miniapp/version')return fetchMock(input,opt);
 return nativeFetch(input,opt);
};
`;

async function main(){
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
  for(const width of [320,360,400,768]){
   const context=await browser.newContext({viewport:{width,height:900},isMobile:width<600,hasTouch:width<600});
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
    const page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto('https://miniapp.test/miniapp',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.NPWorkspace?.ready&&window.NPDayPlans&&window.NPMiniappNext);
    await page.evaluate(async()=>{await NPWorkspace.ready;await NPWorkspace.sync();});
    // Enter through the real collapsed Sections menu, just as on the phone.
    const sections=page.locator('#np-next-toolbar button').first();
    await sections.click();
    await page.locator('.tab[data-tab="calendar"]').click();
    await page.locator('#cal-grid [data-cal-day="2"]').waitFor();
    // The following month must navigate to its own exact date, not today's.
    const before=await page.evaluate(()=>__browserServer.planDate);
    await page.locator('.cal-header button').last().click();
    await page.waitForFunction(previous=>__browserServer.planDate&&__browserServer.planDate!==previous&&document.querySelector('#cal-grid [data-cal-day="2"]'),before);
    await page.locator('#cal-grid [data-cal-day="2"]').click();
    await page.locator('#cal-events [data-cal-kind="plan"]').first().waitFor();
    const date=await page.evaluate(()=>__browserServer.planDate);
    assert.equal(await page.locator('#cal-events [data-cal-kind="plan"]').count(),2);
    assert.equal(await page.locator('#cal-events [data-cal-kind="todo"]').count(),1);
    assert.match(await page.locator('#cal-events [data-cal-kind="plan"]').first().textContent(),/План: 09:30 МСК.*Срок: 18:00 МСК/s);
    assert.match(await page.locator('.cal-plan-done').textContent(),/без времени.*Выполнен/s);
    assert.equal(await page.locator('#cal-grid [data-cal-day="2"] .cal-dot-plan-with-deadline').count(),1);
    const cells=await page.evaluate(()=>{
     const chosen=document.querySelector('[data-cal-day="2"]'),next=document.querySelector('[data-cal-day="3"]');
     return {chosen:chosen.getBoundingClientRect().height,neighbor:next.getBoundingClientRect().height,
      chosenPadding:getComputedStyle(chosen).paddingLeft,dotsLeft:chosen.querySelector('.cal-dots').getBoundingClientRect().width};
    });
    assert.ok(cells.chosen<=cells.neighbor+12&&cells.chosenPadding==='3px'&&cells.dotsLeft>=20,JSON.stringify({width,cells}));
    const geometry=await page.evaluate(()=>{
     const section=document.getElementById('calendar-list'),grid=document.getElementById('cal-grid');
     const over=[section,grid,...document.querySelectorAll('#cal-events .cal-record')].map(e=>({width:e.clientWidth,scroll:e.scrollWidth,left:e.getBoundingClientRect().left,right:e.getBoundingClientRect().right}));
     return {viewport:innerWidth,over};
    });
    assert.ok(geometry.over.every(e=>e.scroll<=e.width+2&&e.left>=-1&&e.right<=geometry.viewport+1),JSON.stringify({width,geometry}));
    const target=page.locator('#cal-events [data-cal-plan-date]').first();
    assert.equal(await target.getAttribute('data-cal-plan-date'),date);
    if(width===360&&process.env.NPCORE_CALENDAR_SCREENSHOT)await page.locator('#calendar-list').screenshot({path:process.env.NPCORE_CALENDAR_SCREENSHOT,animations:'disabled'});
    await target.click();
    await page.waitForFunction(expected=>document.body.dataset.npView==='dayplans'&&document.querySelector('#dayplans-list input[aria-label="Дата просмотра"]')?.value===expected,date);
    await page.locator('#dayplans-list .np-dayplans-card').first().waitFor();
    assert.match(await page.locator('#dayplans-list').textContent(),/Длинное синтетическое название плана/);
    // Opening the calendar and its plan never writes a record.
    const writes=await page.evaluate(()=>__browserServer.requests.filter(([url,method])=>(url.startsWith('/api/calendar/')||url.startsWith('/api/todos')||url.startsWith('/api/reminders'))&&method!=='GET'));
    assert.equal(writes.length,0);
    // Cached old format retains deadlines, but does not assert no plans.
    await page.evaluate(async()=>{__browserServer.calendarLegacy=true;await showTab('calendar');await loadCalendar();});
    assert.match(await page.locator('#cal-unified-status').textContent(),/данные о планах|Данные о планах/);
    await page.evaluate(async()=>{__browserServer.calendarOffline=true;await loadCalendar();});
    assert.equal(await page.locator('#cal-unified-status').isVisible(),true);
    assert.deepEqual(errors,[]);
    console.log('CALENDAR_BROWSER_PASS',width,date);
   }finally{await context.close();}
  }
 }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});

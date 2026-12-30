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
server.event={id:25,text:'Концерт',datetime:'2030-01-13T19:00',location:'',route_url:'',version:'a'.repeat(64)};
server.eventItems=[];
server.eventTransport=(path,opt,json)=>{
 if(path.endsWith('/preparation')){
  if(opt.method==='PATCH'){const b=JSON.parse(opt.body);server.event={...server.event,location:b.location,route_url:b.route_url,version:'b'.repeat(64)};return json({ok:true,event:server.event});}
  return json({ok:true,event:server.event,items:server.eventItems});
 }
 if(path.endsWith('/prepare-link'))return json({ok:true,key:'calendar_event:25:stable'});
 if(path.includes('/todo_done/')){server.eventItems.find(x=>x.type==='todo').done=JSON.parse(opt.body).done;return json({ok:true});}
 return json({ok:true,items:server.eventItems});
};
server.workspaceTransport=async(opt)=>{
 const attachment=opt.body instanceof FormData;
 const envelope=attachment?{path:'/api/notes',body:JSON.parse(opt.body.get('record'))}:JSON.parse(opt.body);
 const record=envelope.body,kind=record.type||envelope.path.split('/').pop().replace(/s$/,''),id=100+server.eventItems.length;
 server.eventItems.push({type:kind,id,text:record.text,done:false,status:'active',datetime_local:record.datetime||null,
 attachments:attachment?[{id:'a1',name:opt.body.getAll('files')[0].name,mime:'application/pdf'}]:[]});
 return new Response(JSON.stringify({ok:true,id}),{headers:{'Content-Type':'application/json'}});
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
 if(/^\/api\/todo_done\/\d+$/.test(p)&&server.eventItems.some(x=>x.id===Number(p.split('/').pop())))return server.eventTransport(p,opt,json);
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
    await page.locator('#cal-grid [data-cal-day="2"]').click();
    await page.getByRole('button',{name:'Подготовка к событию',exact:true}).click();
    const sheet=page.locator('.event-preparation-sheet');
    await sheet.getByText('Концерт',{exact:true}).waitFor();
    await sheet.getByLabel('Адрес события').fill('Концертный зал');
    await sheet.getByLabel('Ссылка на маршрут').fill('https://example.test/route');
    await sheet.getByRole('button',{name:'Сохранить маршрут'}).click();
    await sheet.getByText('Маршрут сохранён',{exact:true}).waitFor();
    await sheet.getByLabel('Новая задача к событию').fill('Распечатать билеты');
    await sheet.getByRole('button',{name:'Добавить задачу'}).click();
    await sheet.getByText('Распечатать билеты',{exact:true}).waitFor();
    await sheet.getByRole('button',{name:'✓ Выполнить',exact:true}).click();
    await sheet.getByText('Готово: 1 из 1',{exact:true}).waitFor();
    await sheet.locator('input[type=file]').setInputFiles({name:'ticket.pdf',mimeType:'application/pdf',buffer:Buffer.from('synthetic')});
    await sheet.getByRole('button',{name:'Прикрепить файлы'}).click();
    await sheet.getByText('ticket.pdf',{exact:false}).waitFor();
    await sheet.getByLabel('За сколько минут выйти').fill('45');
    await sheet.getByRole('button',{name:'Создать напоминание о выходе'}).click();
    await sheet.getByText('Выходить: Концерт',{exact:false}).waitFor();
    await sheet.getByRole('button',{name:'Создать напоминание о выходе'}).click();
    await sheet.getByText('Такое напоминание уже связано с событием',{exact:true}).waitFor();
    const geometry=await sheet.evaluate(e=>[e,...e.querySelectorAll('section,input,button')].map(n=>({width:n.clientWidth,scroll:n.scrollWidth,left:n.getBoundingClientRect().left,right:n.getBoundingClientRect().right,viewport:innerWidth,label:n.textContent.slice(0,20)})));
    assert.ok(geometry.every(e=>e.left>=-1&&e.right<=e.viewport+1&&e.scroll<=e.width+3),JSON.stringify({width,geometry:geometry.filter(e=>e.left< -1||e.right>e.viewport+1||e.scroll>e.width+3)}));
    assert.deepEqual(errors,[]);
    assert.equal(await page.evaluate(()=>__browserServer.eventItems.length),3);
    console.log('EVENT_PREPARATION_BROWSER_PASS',width);
   }finally{await context.close();}
  }
 }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});

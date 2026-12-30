const {chromium,devices}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const html=fs.readFileSync(process.env.NPCORE_AUDIT_SOURCE||'miniapp.html','utf8');
const fixture=fs.readFileSync('test_workspace.cjs','utf8');
const mock=fixture.slice(fixture.indexOf('const fetchMock=async'),fixture.indexOf('// НП: Тестовый XMLHttpRequest'));
const prelude=String.raw`
const w=window,uid=507121583;
// Entirely synthetic fixture. No production host, account or data is accessed.
const long='Покупки домой';
const unbroken='Полезная запись';
const server=window.__browserServer={
  notes:[{id:1,text:'Идеи для отпуска: забронировать отель, выбрать маршрут',user_id:uid,tags:['путешествия'],source:'tg',created_at:'2026-01-01T10:00:00'},{id:2,text:'Посмотреть выставку в субботу',user_id:uid,tags:['входящие'],source:'tg',created_at:'2026-01-01T10:00:00'}],
  todos:[{id:1,text:'Купить билеты на поезд',done:false,list:'default',priority:'high',tags:[],created_at:'2026-12-29 09:00'},{id:2,text:'Посетить выставку',done:false,list:'Планы на день',plan_day:'2027-01-02',plan_time:'14:00',created_at:'2026-12-29 10:00'}],
  shop:[{id:1,text:'Молоко 1 л',done:false},{id:2,text:'Хлеб',done:true}],checks:[{name:'Тренировка дома',kind:'sport',total:2,done:0,items:[{t:'Отжимания',d:false,s:[{t:'15',d:false},{t:'15',d:false}]},{t:'Пресс',d:false,s:[{t:'20',d:false}]}]},{name:'Подготовка к поездке',kind:'general',total:2,done:1,items:[{t:'Собрать документы',d:true,s:[]},{t:'Собрать рюкзак',d:false,s:[{t:'Зарядка',d:false},{t:'Наушники',d:false}]}]}],
  revision:'one',prefs:{today:{order:[],hidden:[],compact:false},version:'one',ok:true},uiPrefs:{personal:{hidden_tabs:[],rest_seconds:90},details:{}},
  receipts:new Map(),id:0,requests:[],loseReply:false,status:0,waitShop:null
};
const nativeFetch=window.fetch.bind(window);
window.Telegram={WebApp:{initData:'fixture-only',initDataUnsafe:{user:{id:uid}},
 platform:'android',themeParams:{},colorScheme:'dark',safeAreaInset:{top:0,bottom:24},contentSafeAreaInset:{top:0,bottom:0},ready(){},expand(){},onEvent(){},offEvent(){},
 isVersionAtLeast:()=>false,HapticFeedback:{impactOccurred(){},notificationOccurred(){}},BackButton:{show(){},hide(){},onClick(){},offClick(){}}}};
`;
const suffix=String.raw`
window.fetch=async (input,opt={})=>{
 const u=new URL(typeof input==='string'?input:input.url,location.href),p=u.pathname;
 const json=d=>new Response(JSON.stringify(d),{headers:{'Content-Type':'application/json'}});
 if(u.origin!==location.origin)return new Response('',{status:404});
 if(/^\/api\/calendar\/\d+\/\d+$/.test(p)){const [year,month]=p.split('/').slice(-2).map(Number);return json({year,month,days:{2:[{type:'event',id:1,text:long,time:'12:00'}]},plans_included:true});}
 if(p==='/api/dev/status')return json({ok:true,now:1700000000,deploys:[],tests:[],repos:[]});
 if(p==='/api/gift-ideas')return json({ok:true,items:[{id:1,title:'Книга о путешествиях',recipient:'Анна (пример)',occasion:'День рождения',status:'idea',priority:'normal',budget:150000,notes:'Проверить наличие'}]});
 if(p==='/api/storage/list'||p==='/api/storage/yandex/list')return json({ok:true,dirs:[{rel:unbroken,name:unbroken}],files:[{rel:unbroken+'.pdf',name:unbroken+'.pdf',preview:'pdf',size:12345678,mtime:1700000000}],next_offset:null});
 if(p==='/api/system')return json({ok:true,services:[{name:long,active:true}],system:{},healthchecks:{},errors:[],ts:'2026-01-01 10:00',center:{backup:{message:long}}});
 if(p==='/api/birthdays')return json([{idx:0,name:'Анна Примерова',day:2,month:1,birth_year:1984,gifts:['Тест']},{idx:1,name:'Алексей Примеров',day:3,month:1}]);
 if(p==='/api/watch')return json({ok:true,items:[{id:1,mode:'price',title:'Чайник',host:'example.test',currency:'RUB',last_value:'2 490,00',interval_min:60,interval_label:'каждый час',checked:'сегодня',status:'active',threshold_label:'2 000 ₽',op:'<',history:[100,200]}],intervals:[{value:60,label:'Каждый час'}],default_interval:60});
 if(p==='/api/words')return json({ok:true,items:[{word:'Лаконичный',definition:'Краткий и ясный, без лишних слов',added:'2026-01-01',own:true,example:'Лаконичный ответ.'}]});
 if(p==='/api/colleagues')return json({ok:true,items:[{id:1,name:'Анна Примерова',position:'Инженер',department:'Проектная группа',phone:'+0 000 000 0000',note:'Учебный пример',version:1}]});
 if(p==='/api/subs')return json({ok:true,items:[{id:1,name:'Музыкальная подписка',amount_label:'299 ₽',status:'active',next_label:'15 января',next_charge:'2027-01-15',period:'month',period_label:'Каждый месяц',days_left:17,remind_before:2}],active:1,next:{name:'Музыкальная подписка',amount_label:'299 ₽',next_label:'15 января'},upcoming_label:'299 ₽'});
 if(p==='/api/expenses')return json({ok:true,days:[{label:'02 января, суббота',total_label:'220 ₽',items:[{id:1,emoji:'📦',note:'Кофе',amount:220,amount_label:'220 ₽',day:'2027-01-02',category:'other'}]}],categories:[{category:'other',emoji:'📦',title:'Другое',label:'220 ₽',pct:100}],month_label:'Январь 2027',prev_month:'2026-12',next_month:'2027-02',total_label:'220 ₽',count:1,today:'2027-01-02',is_current:true});
 if(p==='/api/meters')return json({ok:true,today:'2027-01-02',prefs:{day:15,hhmm:'10:00'},copy_text:'synthetic',meters:[{id:1,kind:'cold',name:'Холодная вода',emoji:'💧',unit:'м³',last:{day:'2027-01-02',value_label:'123,4'},history:[{id:1,day:'2027-01-02',value_label:'123,4',usage_label:'5,2'}]}]});
 if(p==='/api/reminders')return json({ok:true,items:[{id:1,text:'Записаться к стоматологу',next_run_utc_ts:1798880400,kind:'once',active:true,status:'active',source:'tg'}]});
 if(p==='/api/shared')return json({ok:true,lists:[{id:1,title:long,kind:'shop',role:'owner',rev:1,items:[],members:[]}],invites:[]});
 if(p==='/api/shared/1')return json({ok:true,id:1,title:long,kind:'shop',role:'owner',rev:1,items:[{id:1,text:'Молоко',done:false,quantity:'2',unit:'л',version:1,added_by:'Участник 1'},{id:2,text:'Хлеб',done:true,quantity:'1',unit:'шт',version:2,done_by:'Участник 2'}],groups:[],store_visits:window.__guideStoreVisit?[{uid:1,name:'Участник 1',me:true,start_item_id:0,session_id:'a'.repeat(32),expires_at:Date.now()/1000+3600}]:[],members:[{uid:1,name:'Участник 1',status:'active',role:'owner',me:true},{uid:2,name:'Участник 2',status:'active',role:'editor'}]});
 if(p==='/api/help')return json({pages:['━━━━ Общее ━━━━','/help — Помощь','/lists — Общие списки','/sadd — Добавить покупку']});
 if(p==='/api/shared/1/changes'){await new Promise(r=>setTimeout(r,20000));return json({ok:true,rev:1});}
 if(p==='/api/today')return json({ok:true,reminders:[],todos:server.todos,birthdays:[],date:'2026-12-29',plans:server.todos.filter(t=>t.plan_day)});
 if(p==='/api/workspace/week')return json({ok:true,start:'2026-12-28',end:'2027-01-03',current_start:'2026-12-28',start_ms:Date.parse('2026-12-28T00:00:00+03:00'),end_ms:Date.parse('2027-01-04T00:00:00+03:00'),tasks:{done:2,total:5},plans:{done:1,total:3},expenses:220});
 if(p==='/api/vault/meta')return json({ok:true,configured:false,exists:false});
 if(p.startsWith('/api/')||p==='/miniapp/version')return fetchMock(input,opt);
 return nativeFetch(input,opt);
};
`;
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 const context=await browser.newContext({...devices['Pixel 7'],viewport:{width:390,height:780},deviceScaleFactor:1,locale:'ru-RU',timezoneId:'Europe/Moscow',serviceWorkers:'block'});
 await context.addInitScript({content:'(()=>{'+prelude+mock+suffix+'})();'});
 await context.route('**/*',async r=>{
  const u=new URL(r.request().url());if(u.origin!=='https://miniapp.test')return r.abort();
  if(u.pathname==='/miniapp')return r.fulfill({contentType:'text/html; charset=utf-8',body:html});
  if(/^\/miniapp\/help-shot\/[a-z0-9-]+\.jpg$/.test(u.pathname)){const file='miniapp_help_screens/'+u.pathname.split('/').pop();if(fs.existsSync(file))return r.fulfill({contentType:'image/jpeg',body:fs.readFileSync(file)});}
  if(u.pathname==='/telegram-web-app.js')return r.fulfill({contentType:'application/javascript',body:''});
  const m=/^\/miniapp\/([a-z0-9-]+)\.js$/.exec(u.pathname);
  if(m){let file='miniapp_'+m[1].replace(/-/g,'_')+'.js';if(m[1]==='workout')file='miniapp_modules/workout.js';if(fs.existsSync(file))return r.fulfill({contentType:'application/javascript; charset=utf-8',body:fs.readFileSync(file)});}
  return r.fulfill({status:404,body:''});
 });
 const page=await context.newPage();let errors=[];page.on('pageerror',e=>errors.push(e.message));
 page.setDefaultTimeout(5000);
 try {
 await page.goto('https://miniapp.test/miniapp',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.NPWorkspace?.ready&&document.getElementById('np-next-menu-button'),{},{timeout:20000});
 await page.evaluate(async()=>{await NPWorkspace.ready;});
 await page.waitForFunction(()=>!document.documentElement.classList.contains('np-first-frame-pending'),{},{timeout:20000});
 if(await page.getByRole('button',{name:'Закрыть поиск',exact:true}).isVisible())await page.getByRole('button',{name:'Закрыть поиск',exact:true}).click();
 const tabs=await page.locator('.tab[data-tab]').evaluateAll(nodes=>nodes.map(e=>e.dataset.tab));
 const desired=process.env.NPCORE_GUIDE_TABS?.split(',')||tabs.concat(['week','shared-store','superset','navigation','quickadd','assistant','planner','drafts','links','attachments','trash','settings','notifications']);
 const shot=async(name)=>{await page.waitForTimeout(300);await page.screenshot({path:'miniapp_help_screens/'+name+'.jpg',type:'jpeg',quality:82,animations:'disabled'}); console.log('SHOT',name,fs.statSync('miniapp_help_screens/'+name+'.jpg').size)};
 for(const tab of desired){
  try{
   if(tab==='game'||tab==='navigation'){
     await page.evaluate(()=>showTab('today'));
     if(await page.locator('#np-next-menu-button').getAttribute('aria-expanded')!=='true')await page.locator('#np-next-menu-button').click();if(tab==='game')await page.locator('.tab[data-tab="game"]').scrollIntoViewIfNeeded();
     await shot(tab);if(await page.locator('#np-next-menu-button').getAttribute('aria-expanded')==='true')await page.locator('#np-next-menu-button').click();continue;
   }
   if(tab==='quickadd'||tab==='assistant'){await page.evaluate(tab=>{showTab('today');qaddOpen({autoVoice:false,assistant:tab==='assistant'});},tab);await page.locator('#qadd-in').fill(tab==='assistant'?'Создай задачу купить билет; затем перенеси просроченные задачи на завтра':'Напомни каждый месяц 15-го в 9 утра оплатить интернет');await shot(tab);await page.evaluate(()=>qaddClose(false));continue;}
   if(tab==='planner'){await page.evaluate(()=>{showTab('today');NPProductivity.open();});await page.locator('#np-productivity').scrollIntoViewIfNeeded();await shot(tab);await page.evaluate(()=>document.getElementById('np-productivity').open=false);continue;}
   if(tab==='drafts'){await page.evaluate(async()=>{showTab('today');await NPWorkspace.showDrafts();});await page.locator('#workspace-sheet').waitFor();await shot(tab);await page.evaluate(()=>document.getElementById('workspace-sheet')?.remove());continue;}
   if(tab==='links'){await page.evaluate(async()=>{showTab('notes');await NPRecords.open('note',1);});await page.locator('#records-sheet').waitFor();await shot(tab);await page.evaluate(()=>document.getElementById('records-sheet')?.remove());continue;}
   if(tab==='attachments'){await page.evaluate(()=>{showTab('notes');qcOpen('note');});await page.locator('#qc-text').fill('Учебная заметка с вложением');await shot(tab);await page.evaluate(()=>qcClose(false));continue;}
   if(tab==='notifications'){await page.evaluate(()=>{showTab('reminders');document.getElementById('notify-time-box').open=true;});await page.locator('#notify-time-box').scrollIntoViewIfNeeded();await shot(tab);await page.evaluate(()=>document.getElementById('notify-time-box').open=false);continue;}
   if(tab==='week'){await page.evaluate(()=>showTab('today'));await page.locator('.np-week-grid').waitFor();await page.waitForTimeout(1000);await page.locator('.np-week').scrollIntoViewIfNeeded();await shot(tab);continue;}
   if(tab==='shared-store'){await page.evaluate(()=>{window.__guideStoreVisit=true;showTab('shared');shOpen(1);});await page.locator('.np-store-panel').waitFor();await page.locator('.np-store-panel').evaluate(el=>{el.scrollIntoView({block:'start'});window.scrollBy(0,-100);});await shot(tab);await page.evaluate(()=>{window.__guideStoreVisit=false;shBack();});continue;}
   if(tab==='superset'){await page.evaluate(()=>showTab('checks'));await page.locator('.npw-groups summary').first().click();await page.getByRole('button',{name:'Новый суперсет'}).first().click();await page.locator('dialog.npw-group-dialog').waitFor();await shot(tab);await page.getByRole('button',{name:'Отмена',exact:true}).last().click();continue;}
   if(tab==='trash'){await page.evaluate(()=>{showTab('today');NPMiniappNext.openTrash();});await page.locator('#np-trash-sheet').waitFor();await shot(tab);await page.evaluate(()=>document.getElementById('np-trash-sheet')?.close());continue;}
   if(tab==='settings'){await page.evaluate(()=>{showTab('today');NPMiniappNext.configurePins();});await page.locator('#np-ux-sheet').waitFor();await shot(tab);await page.evaluate(()=>document.getElementById('np-ux-sheet')?.close());continue;}
   await page.evaluate(tab=>{showTab(tab);window.scrollTo(0,0);},tab);
   await page.waitForFunction(tab=>{const el=document.getElementById(tab+'-list');return document.body.dataset.npView===tab&&el&&getComputedStyle(el).display!=='none'&&!el.querySelector(':scope > .loading')},tab,{timeout:10000});
   if(tab==='shared'){await page.locator('#shared-list .sh-card').first().click();await page.locator('#shared-list .sh-item-name').first().waitFor();}
   if(tab==='dayplans'){await page.evaluate(()=>NPDayPlans.openDate('2027-01-02'));await page.waitForTimeout(200);}
   await page.evaluate(()=>window.scrollTo(0,0));
   if(tab==='shared')await page.locator('.sh-filter').evaluate(el=>el.scrollIntoView({block:'center'}));
   await shot(tab);
   console.log('CONTENT',tab,(await page.locator('#'+tab+'-list').innerText()).slice(0,140).replace(/\n/g,' | '));
  }catch(error){console.log('FAILED',tab,error.message);}
 }
 console.log('PAGE_ERRORS',JSON.stringify(errors.slice(0,20)));
 }finally{await context.close();await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});

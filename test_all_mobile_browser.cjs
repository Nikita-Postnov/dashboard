const {chromium,devices}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const html=fs.readFileSync(process.env.NPCORE_AUDIT_SOURCE||'miniapp.html','utf8');
const fixture=fs.readFileSync('test_workspace.cjs','utf8');
const mock=fixture.slice(fixture.indexOf('const fetchMock=async'),fixture.indexOf('// НП: Тестовый XMLHttpRequest'));
const prelude=String.raw`
const w=window,uid=507121583;
const long='Огнетушитель Синтетическое длинное название для проверки мобильного интерфейса';
const unbroken='Сверхдлинноетестовоеназваниедляпроверкипереносовбезпробелов';
const server=window.__browserServer={
  notes:[{id:1,text:long+' '+unbroken,user_id:uid,tags:['длиннаяметка'],source:'tg',created_at:'2026-01-01T10:00:00'},{id:2,text:long,user_id:uid,tags:['входящие'],source:'tg',created_at:'2026-01-01T10:00:00'}],
  todos:[{id:1,text:long+' '+unbroken,done:false,list:'default',priority:'high',tags:[],created_at:'2026-01-01 09:00'}],
  shop:[{id:1,text:long+' '+unbroken,done:false}],checks:[{name:long,kind:'sport',total:1,done:0,items:[{t:long+' '+unbroken,d:false,s:[{t:long+' 2 '+unbroken,d:false}]}]},{name:long,kind:'general',total:1,done:0,items:[{t:long,d:false,s:[{t:long+' 2 '+unbroken,d:false}]}]}],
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
 if(p==='/api/gift-ideas')return json({ok:true,items:[{id:1,title:long,recipient:'Синтетический Получатель',occasion:long,status:'idea',priority:'normal',budget:123456,notes:long}]});
 if(p==='/api/storage/list'||p==='/api/storage/yandex/list')return json({ok:true,dirs:[{rel:unbroken,name:unbroken}],files:[{rel:unbroken+'.pdf',name:unbroken+'.pdf',preview:'pdf',size:12345678,mtime:1700000000}],next_offset:null});
 if(p==='/api/system')return json({ok:true,services:[{name:long,active:true}],system:{},healthchecks:{},errors:[],ts:'2026-01-01 10:00',center:{backup:{message:long}}});
 if(p==='/api/birthdays')return json([{idx:0,name:'Синтетическая Длинная-Фамилия Имя Отчество',day:2,month:1,birth_year:1984,gifts:['Тест']},{idx:1,name:'Тест',day:3,month:1}]);
 if(p==='/api/watch')return json({ok:true,items:[{id:1,mode:'price',title:long,host:'example.test',currency:'RUB',last_value:'123 456 789,00',interval_min:60,interval_label:'каждый час',checked:'сегодня',status:'active',threshold_label:'123 456 ₽',op:'<',history:[100,200]}],intervals:[{value:60,label:'Каждый час'}],default_interval:60});
 if(p==='/api/words')return json({ok:true,items:[{word:unbroken,definition:long+' '+unbroken,added:'2026-01-01',own:true,example:long}]});
 if(p==='/api/colleagues')return json({ok:true,items:[{id:1,name:'Синтетическая Длинная-Фамилия Имя Отчество',position:long,department:long,phone:'+0 000 000 0000',note:long,version:1}]});
 if(p==='/api/subs')return json({ok:true,items:[{id:1,name:long,amount_label:'123 456,78 ₽',status:'active',next_label:'15 января',next_charge:'2027-01-15',period:'month',period_label:'Каждый месяц',days_left:4,remind_before:2}],active:1});
 if(p==='/api/expenses')return json({ok:true,days:[{label:'02 января, суббота',total_label:'123 456,78 ₽',items:[{id:1,emoji:'📦',note:long,amount:123456.78,amount_label:'123 456,78 ₽',day:'2027-01-02',category:'other'}]}],categories:[{category:'other',emoji:'📦',title:'Другое',label:'123 456,78 ₽',pct:100}],month_label:'Январь 2027',prev_month:'2026-12',next_month:'2027-02',total_label:'123 456,78 ₽',count:1,today:'2027-01-02',is_current:true});
 if(p==='/api/meters')return json({ok:true,today:'2027-01-02',prefs:{day:15,hhmm:'10:00'},copy_text:'synthetic',meters:[{id:1,kind:'cold',name:long,emoji:'💧',unit:'киловатт-час',last:{day:'2027-01-02',value_label:'123 456 789,123'},history:[{id:1,day:'2027-01-02',value_label:'123 456 789,123',usage_label:'12 345 678,123'}]}]});
 if(p==='/api/reminders')return json({ok:true,items:[{id:1,text:long,when:'2027-01-02 12:00',active:true,status:'active',source:'tg'}]});
 if(p==='/api/shared')return json({ok:true,lists:[{id:1,title:long,kind:'shop',role:'owner',rev:1,items:[],members:[]}],invites:[]});
 if(p==='/api/shared/1')return json({ok:true,id:1,title:long,kind:'shop',role:'owner',rev:1,items:[{id:1,text:long,done:false,quantity:'1',unit:'шт',version:1}],groups:[],members:[]});
 if(p.startsWith('/api/')||p==='/miniapp/version')return fetchMock(input,opt);
 return nativeFetch(input,opt);
};
`;
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
 const context=await browser.newContext({...devices['Pixel 7'],viewport:{width:320,height:800}});
 await context.addInitScript({content:'(()=>{'+prelude+mock+suffix+'})();'});
 await context.route('**/*',async r=>{
  const u=new URL(r.request().url());if(u.origin!=='https://miniapp.test')return r.abort();
  if(u.pathname==='/miniapp')return r.fulfill({contentType:'text/html; charset=utf-8',body:html});
  if(u.pathname==='/telegram-web-app.js')return r.fulfill({contentType:'application/javascript',body:''});
  const m=/^\/miniapp\/([a-z0-9-]+)\.js$/.exec(u.pathname);
  if(m){const file='miniapp_'+m[1].replace(/-/g,'_')+'.js';if(fs.existsSync(file))return r.fulfill({contentType:'application/javascript; charset=utf-8',body:fs.readFileSync(file)});}
  return r.fulfill({status:404,body:''});
 });
 const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.stack||e.message));
 page.setDefaultTimeout(5000);
 await page.goto('https://miniapp.test/miniapp',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.NPWorkspace?.ready&&typeof loadChecks==='function');
 await page.evaluate(async()=>{await NPWorkspace.ready;await NPWorkspace.sync();});
 const searchClose=page.getByRole('button',{name:'Закрыть поиск',exact:true});if(await searchClose.isVisible())await searchClose.click();
 await page.addStyleTag({content:'html#npcore-miniapp, html#npcore-miniapp body { -webkit-text-size-adjust:150% !important;text-size-adjust:150% !important; font-family:Georgia,serif!important; }'});
 const tabs=await page.locator('.tab[data-tab]').evaluateAll(nodes=>nodes.map(e=>e.dataset.tab));
 const chosen=process.env.NPCORE_AUDIT_TABS?process.env.NPCORE_AUDIT_TABS.split(','):tabs;
 const found=[];const focused=[];const keyboard=[];const skipped=[];const wordChecks=[];
 for(const tab of chosen){
  if(tab==='game'){console.log('SKIP game (external)');continue;}
  try{
   if(await page.getByRole('button',{name:'Разделы',exact:false}).first().isVisible())await page.getByRole('button',{name:'Разделы',exact:false}).first().click();else await page.locator('#np-next-menu-button').click();
   await page.locator('.tab[data-tab="'+tab+'"]').click({timeout:3000});
   await page.waitForFunction(tab=>document.body.dataset.npView===tab,tab,{timeout:3000});
   await page.waitForTimeout(125);
   if(tab==='shared'){await page.locator('#shared-list .sh-card').first().click();await page.locator('#shared-list .sh-item-name').first().waitFor();}
   if(tab==='system'){const summary=page.locator('#system-backups > summary');if(await summary.isVisible())await summary.click();}
   const one=await page.evaluate(tab=>{
    const host=document.getElementById(tab+'-list');
    return {text:host?.innerText.slice(0,120),visible:!!host&&getComputedStyle(host).display!=='none'};
   },tab);
   console.log('TAB',tab,JSON.stringify(one));
   for(const width of [320,360,400]){
    await page.setViewportSize({width,height:800});
    await page.evaluate(()=>window.scrollTo(0,0));await page.waitForTimeout(50);
    const selectors={today:'#today-list .today-card .text',notes:'#notes-list .card .text',todos:'#todos-list .card .text',reminders:'#reminders-list .card .text',
     shop:'#shop-list .shop-text',shared:'#shared-list .sh-item-name',checks:'#checks-list .todo-item > .text',checks2:'#checks2-list .todo-item > .text'};
    if(selectors[tab]){
     const words=await page.locator(selectors[tab]).evaluateAll(nodes=>nodes.flatMap(el=>{
       const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let node;
       while((node=walker.nextNode())){
        const start=node.textContent.indexOf('Огнетушитель');if(start<0)continue;
        const old=el.style.fontSize;el.style.fontSize='20px';
        const range=document.createRange();range.setStart(node,start);range.setEnd(node,start+'Огнетушитель'.length);
        const boxes=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0);
        const lines=new Set(boxes.map(r=>Math.round(r.top))).size;
        const result={lines,width:Math.round(el.getBoundingClientRect().width),scroll:el.scrollWidth,client:el.clientWidth};
        el.style.fontSize=old;return [result];
       }
       return [];
      }));
     console.log('WORD_WRAP',width,tab,JSON.stringify(words));
     wordChecks.push({tab,width,words});
    }
    const out=await page.evaluate(tab=>{
      const host=document.getElementById(tab+'-list');if(!host)return [];
      const results=[];
      const name=e=>e.id?'#'+e.id:(e.className&&typeof e.className==='string'?'.'+e.className.trim().split(/\s+/).join('.') : e.tagName);
      const ancestors=e=>{let p=e.parentElement;while(p&&p!==host){const s=getComputedStyle(p);if(['auto','scroll'].includes(s.overflowX)&&p.scrollWidth>p.clientWidth+1)return true;p=p.parentElement;}return false;};
      for(const e of host.querySelectorAll('*')){
       if(e.closest('details:not([open])')&&!e.closest('summary'))continue;
       if(e.tagName==='SCRIPT'||e.tagName==='STYLE'||e.tagName==='OPTION'||e.tagName==='SVG'||e.namespaceURI.includes('svg'))continue;
       const r=e.getBoundingClientRect();const s=getComputedStyle(e);
       if(r.width<1||r.height<1||s.visibility==='hidden'||s.display==='none')continue;
       if(!ancestors(e)&&(r.right>innerWidth+1||r.left< -1))results.push({kind:'offscreen',sel:name(e),w:Math.round(r.width),h:Math.round(r.height),right:Math.round(r.right),txt:e.innerText?.trim().slice(0,40)});
       const text=e.textContent.trim();
       if(e.childElementCount===0&&text.length>30&&r.width<80&&r.height>100&&s.display!=='inline')results.push({kind:'squeezed',sel:name(e),w:Math.round(r.width),h:Math.round(r.height),txt:text.slice(0,45)});
       if(e.childElementCount===0&&text.length>2&&e.scrollWidth>e.clientWidth+2&&['hidden','clip'].includes(s.overflowX)&&!['INPUT','TEXTAREA'].includes(e.tagName)&&!s.webkitLineClamp.match(/^[1-9]/))results.push({kind:'clipped',sel:name(e),w:Math.round(r.width),scroll:e.scrollWidth,txt:text.slice(0,45)});
       if((e.tagName==='BUTTON'||e.getAttribute('role')==='button')&&!e.disabled&&(r.width<32||r.height<32))results.push({kind:'small',sel:name(e),w:Math.round(r.width),h:Math.round(r.height),txt:text.slice(0,32)});
      }
      return results.slice(0,25);
    },tab);
    if(out.length){console.log(width,tab,JSON.stringify(out));found.push(...out.map(x=>({...x,tab,width})));}
    const detail=await page.evaluate(tab=>{
      const dim=sel=>{const e=document.querySelector(sel);if(!e)return null;const r=e.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height),right:Math.round(r.right),left:Math.round(r.left),top:Math.round(r.top),bottom:Math.round(r.bottom),scroll:e.scrollWidth};};
      const nav=[...document.querySelectorAll('#np-next-toolbar > button:not(#np-next-settings-button)')].map(e=>{
        const node=[...e.childNodes].find(x=>x.nodeType===3&&x.textContent.trim());
        if(!node)return {parts:0};
        const word=node.textContent.match(/[А-Яа-яЁё]+$/)?.[0];if(!word)return {parts:0};
        const range=document.createRange();range.setStart(node,node.textContent.length-word.length);range.setEnd(node,node.textContent.length);
        return {word,parts:range.getClientRects().length};
      });
      return {nav,gear:dim('#np-next-toolbar>#np-next-settings-button'),menu:dim('#np-next-menu-button'),birthday:tab==='birthdays'?dim('.bday-row .bday-name'):null,todo:tab==='todos'?dim('#todos-autoclean-days+span'):null,
        system:tab==='system'?dim('#system-backups .sys-val'):null,storage:tab==='storage'?dim('#storage-drop .sys-row a'):null,
        birthdaySearch:tab==='birthdays'?dim('#bday-search'):null,word:tab==='words'?dim('.wd-card .w'):null,watch:tab==='watch'?dim('.wt-title'):null,interval:tab==='watch'?dim('#wt-int'):null};
    },tab);
    if(['birthdays','todos','system','storage','words','watch'].includes(tab)){focused.push({tab,width,...detail});console.log('FOCUS',width,tab,JSON.stringify(detail));}

   }
   if(process.env.NPCORE_SCREENSHOT_DIR&&['birthdays','watch','words','todos','system','storage'].includes(tab)){
    await page.setViewportSize({width:320,height:800});
    const card=page.locator({birthdays:'.bday-row',watch:'.wt-card',words:'.wd-card',todos:'#todos-autoclean-days',system:'#system-backups',storage:'#storage-drop'}[tab]).first();
    if(await card.isVisible())await card.evaluate(e=>e.scrollIntoView({block:'start',inline:'nearest'}));await page.waitForTimeout(80);
    await page.screenshot({path:process.env.NPCORE_SCREENSHOT_DIR+'/'+tab+'.png'});
   }
   const field=page.locator('#'+tab+'-list input:not([type=hidden]):not([type=checkbox]):not([type=radio]),#'+tab+'-list textarea').first();
   if(await field.isVisible()){
    await page.setViewportSize({width:360,height:430});await field.focus();await page.waitForTimeout(60);
    const key=await field.evaluate(e=>{e.scrollIntoView({block:'center',inline:'nearest'});const r=e.getBoundingClientRect();return {id:e.id,top:Math.round(r.top),bottom:Math.round(r.bottom),height:innerHeight,hit:document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===e};});
    console.log('KEYBOARD',tab,JSON.stringify(key));keyboard.push({tab,...key});await field.blur();
   }
   if(await searchClose.isVisible())await searchClose.click();
   await page.setViewportSize({width:320,height:800});
  }catch(e){console.log('SKIP',tab,String(e.message).split('\n')[0]);skipped.push({tab,error:String(e.message).split('\n')[0]});await page.evaluate(()=>document.querySelectorAll('.modal-overlay.show').forEach(x=>x.classList.remove('show')));if(await searchClose.isVisible())await searchClose.click();}
 }
 console.log('ERRORS',JSON.stringify(errors.slice(0,15)));console.log('AUDIT_END',found.length);
 if(!process.env.NPCORE_AUDIT_MEASURE_ONLY){
   assert.deepEqual(skipped,[],'unexpected skipped sections');
   assert.deepEqual(errors,[],'unexpected browser errors');
   for(const check of wordChecks){
    assert.ok(check.words.length>0,'Missing record fixture '+check.tab);
    assert.ok(check.words.every(x=>x.lines===1&&(!x.client||x.scroll<=x.client+1)),JSON.stringify(check));
   }
   assert.equal(wordChecks.length,chosen.filter(t=>['today','notes','todos','reminders','shop','shared','checks','checks2'].includes(t)).length*3);

   assert.equal(focused.length,chosen.filter(t=>['birthdays','todos','system','storage','words','watch'].includes(t)).length*3,'all affected widths must be measured');
   for(const k of keyboard)assert.ok(k.hit&&k.top>=0&&k.bottom<=k.height+1,'field obscured when keyboard is open: '+k.tab+' '+k.id);
   assert.equal(found.filter(f=>['birthdays','todos','system','storage','words','watch'].includes(f.tab)&&['offscreen','squeezed','clipped'].includes(f.kind)).length,0,'repaired sections contain a horizontal or squeezed-label regression');
   for(const d of focused){
    if(d.birthdaySearch)assert.ok(d.birthdaySearch.h>=44,'birthday search is too small');
    if(d.interval)assert.ok(d.interval.w>=d.width-60,'watch interval label is squeezed');
    assert.ok(d.nav.length===3&&d.nav.every(n=>n.parts===1),'toolbar breaks a word at '+d.width+' '+d.tab);
    assert.ok(d.gear&&d.gear.w===44&&d.gear.h===44&&d.gear.right<=d.width+1&&d.gear.left>=0&&d.gear.top>=d.menu.top-1&&d.gear.bottom<=d.menu.bottom+1,'settings control is missing, clipped or outside the menu row');
    for(const key of ['birthday','todo','system','storage','word','watch'])if(d[key]){
      assert.ok(d[key].right<=d.width+1&&d[key].left>=-1,key+' extends beyond the viewport at '+d.width);
      if(['birthday','storage','word','watch'].includes(key))assert.ok(d[key].w>=Math.min(140,d.width/2-12),key+' is squeezed at '+d.width);
    }
   }
 }
 await context.close();
 }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exit(1)});

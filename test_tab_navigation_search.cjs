'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const source=fs.readFileSync(__dirname+'/miniapp_next.js','utf8');
function setup(){
  const dom=new JSDOM('<!doctype html><body><div class="tabs">'+
    '<button class="tab" data-tab="today"><span class="tab-label">Сегодня</span></button>'+
    '<button class="tab" data-tab="map"><span class="tab-label">Карта</span></button>'+
    '<button class="tab np-tab-hidden" data-tab="vault"><span class="tab-label">Пароли</span></button>'+
    '<button class="tab" data-tab="memes"><span class="tab-label">Мемы</span></button>'+
    '</div></body>',{url:'https://npcore.test',runScripts:'outside-only'});
  const w=dom.window,doc=w.document,opened=[];
  w.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
  Object.defineProperty(w.navigator,'onLine',{value:false});
  for(const tab of doc.querySelectorAll('.tab'))tab.addEventListener('click',()=>opened.push(tab.dataset.tab));
  w.eval(source);
  const api=w.NPMiniappNext;
  const open=()=>api.openSearch();
  open();
  const input=doc.getElementById('np-next-query');
  const panel=doc.getElementById('np-next-panel');
  const result=doc.getElementById('np-next-tabs');
  const visible=()=>[...doc.querySelectorAll('.tabs > .tab')].filter(t=>!t.hidden&&!t.classList.contains('np-tab-hidden')).map(t=>t.dataset.tab);
  const matches=()=>[...result.querySelectorAll('[data-np-nav-tab]')].map(t=>t.dataset.npNavTab);
  const query=value=>{input.value=value;input.dispatchEvent(new w.Event('input',{bubbles:true}));};
  return {w,doc,api,input,panel,result,visible,matches,query,open,opened,close:()=>{api.closeSearch();w.close();}};
}
test('search matches tab labels without filtering or reordering real navigation',()=>{
  const f=setup();try{
    assert.match(html,/src="\/miniapp\/next\.js\?/);
    assert.doesNotMatch(html,/npcore-tab-search-script|id="np-tab-search-input"/);
    assert.deepEqual(f.visible(),['today','map','memes']);
    f.query('кАрт');assert.deepEqual(f.matches(),['map']);
    assert.deepEqual(f.visible(),['today','map','memes']);
    f.query('');assert.deepEqual(f.matches(),[]);
  }finally{f.close();}
});
test('hidden tabs are never suggested',()=>{
  const f=setup();try{
    f.query('пароли');assert.deepEqual(f.matches(),[]);assert.equal(f.result.hidden,true);
    assert.equal(f.doc.querySelector('[data-tab="vault"]').classList.contains('np-tab-hidden'),true);
  }finally{f.close();}
});
test('clearing search and choosing a result preserve navigation',()=>{
  const f=setup();try{
    f.query('мем');assert.deepEqual(f.matches(),['memes']);
    f.result.querySelector('[data-np-nav-tab="memes"]').click();
    assert.deepEqual(f.opened,['memes']);assert.equal(f.panel.hidden,true);
    f.open();assert.equal(f.input.value,'');
    assert.deepEqual(f.visible(),['today','map','memes']);
    f.query('кар');f.query('');assert.deepEqual(f.matches(),[]);
  }finally{f.close();}
});
test('Enter selects first match and Escape closes search',()=>{
  const f=setup();try{
    f.query('кар');f.input.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    assert.deepEqual(f.opened,['map']);assert.equal(f.panel.hidden,true);
    f.open();f.query('мем');f.input.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    assert.equal(f.panel.hidden,true);assert.deepEqual(f.visible(),['today','map','memes']);
  }finally{f.close();}
});
test('tab order and visibility preferences are honored at query time',()=>{
  const f=setup();try{
    const bar=f.doc.querySelector('.tabs'),map=bar.querySelector('[data-tab="map"]');
    bar.prepend(map);
    assert.deepEqual(f.visible(),['map','today','memes']);
    f.query('карта');assert.deepEqual(f.matches(),['map']);
    map.classList.add('np-tab-hidden');f.query('карта');assert.deepEqual(f.matches(),[]);
    assert.deepEqual(f.visible(),['today','memes']);
  }finally{f.close();}
});

test('Android Telegram section is discoverable via aliases and opens real entry',()=>{
  const f=setup();try{
    f.w.NPCoreAndroidUid=111;
    const entry=f.doc.createElement('button');entry.id='np-android-telegram-entry';
    entry.dataset.tab='android-telegram';entry.dataset.searchAliases='Telegram Телеграм чаты чат переписка сообщения мессенджер telegram chats';
    entry.innerHTML='<span class="tab-icon">💬</span><span class="tab-label">Чаты</span>';
    f.doc.querySelector('.tabs').after(entry);
    let opens=0;entry.onclick=()=>opens++;
    for(const q of ['чаты','телеграм','Telegram','переписка','сообщения','xfn','telegram chats']){
      f.query(q);assert.ok(f.matches().includes('android-telegram'),q);
    }
    f.query('телеграм');f.result.querySelector('[data-np-nav-tab="android-telegram"]').click();
    assert.equal(opens,1);assert.equal(f.panel.hidden,true);
    assert.deepEqual(f.visible(),['today','map','memes']);
    f.open();f.query('телеграм');entry.hidden=true;
    f.result.querySelector('[data-np-nav-tab="android-telegram"]').click();
    assert.equal(opens,1);assert.ok(!f.matches().includes('android-telegram'));
    entry.hidden=false;delete f.w.NPCoreAndroidUid;f.query('телеграм');
    assert.ok(!f.matches().includes('android-telegram'));
  }finally{f.close();}
});
test('Telegram UI itself registers the exact search entry only for Android',()=>{
  const f=setup();try{
    const chat=fs.readFileSync(__dirname+'/android_telegram_ui.js','utf8');
    f.w.eval(chat);
    assert.equal(f.doc.getElementById('np-android-telegram-entry'),null);
    f.w.NPCoreAndroidUid=111;
    f.w.eval(chat);
    const entry=f.doc.getElementById('np-android-telegram-entry');
    assert.ok(entry);assert.equal(entry.dataset.tab,'android-telegram');
    assert.equal(entry.querySelector('.tab-label').textContent.trim(),'Чаты');
    f.query('чаты');assert.ok(f.matches().includes('android-telegram'));
  }finally{f.close();}
});

test('real Telegram opens enter recent sections and persist across fresh search instances',()=>{
  const storage=new Map();
  const chat=fs.readFileSync(__dirname+'/android_telegram_ui.js','utf8');
  function prepare(){
    const f=setup();
    f.w.NPCoreAndroidUid=111;
    f.w.NPNextPersonalStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)};
    f.w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    f.w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new f.w.Event('close'));};
    f.w.fetch=async()=>({ok:true,json:async()=>({selected:[],dialogs:[]})});
    f.w.eval(chat);
    return f;
  }
  let f=prepare();
  try{
    const entry=f.doc.getElementById('np-android-telegram-entry');
    f.query('');assert.ok(!f.matches().includes('android-telegram'));
    f.query('телеграм');f.result.querySelector('[data-np-nav-tab="android-telegram"]').click();
    assert.equal(f.panel.hidden,true);
    const dialog=f.doc.querySelector('.nt-dialog');assert.ok(dialog.open);
    const recorded=storage.get('recent_tab_v1:android-telegram');assert.ok(Number(recorded)>0);
    entry.click();assert.equal(storage.get('recent_tab_v1:android-telegram'),recorded);
    dialog.close();
    f.open();assert.equal(f.matches()[0],'android-telegram');
    f.api.recordTabVisit('map');f.query('');assert.equal(f.matches()[0],'map');
    f.result.querySelector('[data-np-nav-tab="android-telegram"]').click();
    dialog.close();f.open();assert.equal(f.matches()[0],'android-telegram');
  }finally{f.close();}
  f=prepare();
  try{
    f.query('');assert.equal(f.matches()[0],'android-telegram');
    delete f.w.NPCoreAndroidUid;f.query('');assert.ok(!f.matches().includes('android-telegram'));
  }finally{f.close();}
});

test('late Android entry refreshes an already open recent-section search after restart',()=>{
  const f=setup();try{
    f.w.NPCoreAndroidUid=111;
    f.w.localStorage.setItem('personal_v2:111:recent_tab_v1:android-telegram',String(Date.now()));
    assert.deepEqual(f.matches(),[]);
    f.w.eval(fs.readFileSync(__dirname+'/android_telegram_ui.js','utf8'));
    assert.equal(f.matches()[0],'android-telegram');
    assert.ok(f.doc.querySelector('.nt-dialog').classList.contains('nt-dark'));
    f.w.NPCoreAndroidUid=222;f.query('');
    assert.ok(!f.matches().includes('android-telegram'));
  }finally{f.close();}
});
test('Android direct visit survives a missing or throwing general storage adapter',()=>{
  const f=setup();try{
    f.w.NPCoreAndroidUid=111;
    f.w.NPNextPersonalStorage={getItem(){throw Error('unavailable');},setItem(){throw Error('unavailable');}};
    f.w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    f.w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new f.w.Event('close'));};
    f.w.fetch=async()=>({ok:true,json:async()=>({selected:[],dialogs:[]})});
    f.w.eval(fs.readFileSync(__dirname+'/android_telegram_ui.js','utf8'));
    const entry=f.doc.getElementById('np-android-telegram-entry');
    f.api.closeSearch();entry.click();
    assert.ok(Number(f.w.localStorage.getItem('personal_v2:111:recent_tab_v1:android-telegram'))>0);
    f.doc.querySelector('.nt-dialog').close();
    f.open();assert.equal(f.matches()[0],'android-telegram');
    delete f.w.Telegram;
    f.query('');assert.equal(f.matches()[0],'android-telegram');
    entry.hidden=true;f.query('');assert.ok(!f.matches().includes('android-telegram'));
    entry.hidden=false;f.query('');assert.equal(f.matches()[0],'android-telegram');
  }finally{f.close();}
});
test('Android visit is recorded even if navigation script is not ready',()=>{
  const f=setup();try{
    f.w.NPCoreAndroidUid=111;
    f.w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    f.w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new f.w.Event('close'));};
    f.w.fetch=async()=>({ok:true,json:async()=>({selected:[],dialogs:[]})});
    f.w.eval(fs.readFileSync(__dirname+'/android_telegram_ui.js','utf8'));
    delete f.w.NPMiniappNext;
    f.doc.getElementById('np-android-telegram-entry').click();
    f.doc.querySelector('.nt-dialog').close();
    f.w.NPMiniappNext=f.api;
    assert.ok(Number(f.w.localStorage.getItem('personal_v2:111:recent_tab_v1:android-telegram'))>0);
    f.open();assert.equal(f.matches()[0],'android-telegram');
  }finally{f.close();}
});


function pinsFixture(saved,options={}){
  const ids=['today','notes','vault','reminders','shared','todos','calendar','checks','expenses','colleagues','gifts','birthdays','map'];
  const dom=new JSDOM('<!doctype html><html id="npcore-miniapp"><body><div class="tabs">'+ids.map(id=>'<button class="tab" data-tab="'+id+'"><span class="tab-label">'+id+'</span></button>').join('')+'</div><div id="today-quick-entry"></div></body></html>',{url:'https://npcore.test',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,doc=w.document,opened=[],messages=[],storage=options.storage||new Map();
  const key='ux_pinned_tabs_v1';
  if(saved!==undefined)storage.set('111:'+key,JSON.stringify(saved));
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
  w.NPNextPersonalStorage={getItem:k=>storage.get(w.Telegram.WebApp.initDataUnsafe.user.id+':'+k)??null,setItem:(k,v)=>storage.set(w.Telegram.WebApp.initDataUnsafe.user.id+':'+k,v)};
  w.toast=message=>messages.push(message);
  if(options.fetch)w.fetch=options.fetch;
  if(options.android)w.NPCoreAndroidUid=111;
  w.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
  for(const tab of doc.querySelectorAll('.tab'))tab.addEventListener('click',()=>opened.push(tab.dataset.tab));
  w.eval(source);
  if(!doc.getElementById('np-next-pins'))doc.dispatchEvent(new w.Event('DOMContentLoaded'));
  const api=w.NPMiniappNext;
  const host=()=>doc.getElementById('np-next-pins');
  const pinNames=()=>[...host().querySelectorAll('[data-pin-id]')].map(b=>b.dataset.pinId);
  const sheet=()=>doc.getElementById('np-ux-sheet');
  const row=id=>[...sheet().querySelectorAll('.np-ux-row')].find(r=>r.querySelector('label').textContent.trim()===id);
  const check=id=>row(id).querySelector('input');
  const save=()=>[...sheet().querySelectorAll('button')].find(b=>b.textContent==='Сохранить').click();
  return {ids,w,doc,api,opened,messages,storage,key,host,pinNames,sheet,row,check,save,close:()=>w.close()};
}
test('twelve pinned sections preserve previous five, order, and separate settings and trash controls',()=>{
  const existing=['today','notes','vault','reminders','shared'];
  const f=pinsFixture(existing);
  try{
    assert.deepEqual(f.pinNames(),existing);
    f.api.configurePins();
    assert.equal(f.sheet().querySelector('[role="status"]').textContent,'Закреплено: 5 из 12');
    for(const id of ['todos','calendar','checks','colleagues','gifts','birthdays','map'])f.check(id).click();
    assert.equal(f.sheet().querySelector('[role="status"]').textContent,'Закреплено: 12 из 12');
    f.check('expenses').click();
    assert.equal(f.check('expenses').checked,false);
    assert.ok(f.messages.includes('Не больше 12 вкладок'));
    f.row('checks').querySelectorAll('button')[0].click();
    f.save();
    const expected=[...existing,'todos','checks','calendar','colleagues','gifts','birthdays','map'];
    assert.deepEqual(f.pinNames(),expected);
    assert.deepEqual(JSON.parse(f.storage.get('111:'+f.key)),expected);
    assert.equal(f.host().querySelectorAll('button').length,13);
    assert.ok(f.doc.querySelector('#np-next-toolbar>#np-next-settings-button'));
    assert.equal(f.host().querySelector('#np-next-settings-button'),null);
    assert.equal(f.host().querySelector('#np-next-trash-button').textContent,'🗑 Корзина');
    f.host().querySelectorAll('button')[7].click();
    assert.deepEqual(f.opened,['calendar']);
    f.api.configurePins();f.check('calendar').click();f.check('expenses').click();f.save();
    assert.deepEqual(f.pinNames(),[...existing,'todos','checks','colleagues','gifts','birthdays','map','expenses']);
  }finally{f.close();}
});
test('twelve pins reload, exclude unavailable sections and reject stale account settings',()=>{
  const expected=['today','notes','vault','reminders','shared','todos','calendar','checks','colleagues','gifts','birthdays','map'];
  const f=pinsFixture([...expected.slice(0,2),'notes',...expected.slice(2),'expenses',false]);
  try{
    assert.deepEqual(f.pinNames(),expected);
    f.doc.querySelector('[data-tab="vault"]').classList.add('np-tab-hidden');
    f.api.refreshPins();
    assert.deepEqual(f.pinNames(),expected.filter(id=>id!=='vault'));
    f.api.configurePins();
    assert.equal(f.row('vault'),undefined);
    f.w.Telegram.WebApp.initDataUnsafe.user.id=222;
    f.save();
    assert.equal(f.storage.has('222:'+f.key),false);
    assert.ok(f.messages.includes('Аккаунт изменился'));
    f.api.refreshPins();
    assert.deepEqual(f.pinNames(),['today','reminders','todos','calendar']);
  }finally{f.close();}
});

const flushNav=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setTimeout(r,0));};
const jsonResponse=(data,status=200)=>({ok:status>=200&&status<300,status,json:async()=>data});
function syncToggle(f){return f.sheet().querySelector('[aria-label="Общий набор на всех устройствах"]');}
function dialogButton(f,name){return [...f.sheet().querySelectorAll('button')].find(b=>b.textContent===name);}
test('UX2 compact and large controls, text and accent survive reopen; counters can be disabled',async()=>{
  const f=pinsFixture(['today','todos','reminders','shared'],{fetch:async()=>jsonResponse({ok:true,counts:{todos:4,reminders:2,shared:7}})});
  try{
    await flushNav();assert.equal(f.doc.body.dataset.npUx,'compact');
    assert.equal(f.doc.body.style.getPropertyValue('--np-nav-height'),'44px');
    assert.equal(f.host().querySelector('[data-pin-id="todos"] .np-nav-count').textContent,'4');
    const before=f.host().querySelector('[data-pin-id="todos"]');
    f.api.refreshPins();assert.equal(f.host().querySelector('[data-pin-id="todos"]'),before);
    f.api.configureAppearance();
    function set(label,value){const e=f.sheet().querySelector('[aria-label="'+label+'"]');e.value=value;e.dispatchEvent(new f.w.Event('change'));}
    set('Плотность','normal');set('Размер кнопок','large');set('Размер текста','xlarge');set('Акцент навигации','green');
    const checks=f.sheet().querySelectorAll('input[type=checkbox]');checks[0].click();checks[1].click();
    dialogButton(f,'Сохранить оформление').click();
    assert.equal(f.doc.body.dataset.npUx,'normal');
    assert.equal(f.doc.body.style.getPropertyValue('--np-nav-height'),'54px');
    assert.equal(f.doc.body.style.getPropertyValue('--np-nav-font'),'18px');
    assert.equal(f.doc.body.style.getPropertyValue('--np-nav-accent'),'#246e58');
    assert.equal(before.querySelector('.np-nav-count').hidden,true);
    assert.equal(before.querySelector('.np-nav-count').textContent,'');
    assert.equal(f.doc.getElementById('np-next-continue').hidden,true);
    const saved=JSON.parse(f.storage.get('111:ux_navigation_appearance_v1'));
    assert.equal(saved.counts,false);assert.equal(saved.continue,false);
    const second=pinsFixture(undefined,{storage:f.storage});try{
      assert.equal(second.doc.body.dataset.npUx,'normal');
      assert.equal(second.doc.body.style.getPropertyValue('--np-nav-font'),'18px');
    }finally{second.close();}
    f.api.configureAppearance();dialogButton(f,'По умолчанию').click();assert.equal(f.doc.body.dataset.npUx,'compact');
  }finally{f.close();}
});
test('UX2 publishes an explicit shared pin set without overwriting independent device pins',async()=>{
  let server={ok:true,pins:['calendar'],revision:1};const writes=[];
  const fetch=async(url,opt)=>{
    if(url.endsWith('navigation-counts'))return jsonResponse({ok:true,counts:{}});
    if(opt.method==='PUT'){const body=JSON.parse(opt.body);writes.push(body);assert.equal(body.revision,server.revision);server={ok:true,pins:body.pins,revision:server.revision+1};}
    return jsonResponse(server);
  };
  const f=pinsFixture(['today','notes','shared'],{fetch});
  try{
    f.api.configurePins();syncToggle(f).click();await flushNav();
    assert.equal(dialogButton(f,'Сохранить').disabled,false);
    f.check('todos').click();f.save();await flushNav();
    assert.equal(writes.length,1);assert.deepEqual(writes[0],{pins:['today','notes','shared','todos'],revision:1});
    assert.deepEqual(f.pinNames(),server.pins);
    assert.deepEqual(JSON.parse(f.storage.get('111:'+f.key)),['today','notes','shared']);
    f.api.configurePins();await flushNav();syncToggle(f).click();f.save();
    assert.deepEqual(f.pinNames(),['today','notes','shared']);
    assert.equal(JSON.parse(f.storage.get('111:ux_pin_sync_v1')),false);
    assert.equal(writes.length,1);
    const other=pinsFixture(['reminders'],{fetch});
    try{
      other.api.configurePins();syncToggle(other).click();await flushNav();
      dialogButton(other,'Загрузить общий набор').click();other.save();await flushNav();
      assert.deepEqual(other.pinNames(),server.pins);assert.deepEqual(JSON.parse(other.storage.get('111:'+other.key)),['reminders']);
    }finally{other.close();}
  }finally{f.close();}
});
test('UX2 concurrent shared-pin edit must load server revision before any second write',async()=>{
  let server={ok:true,pins:['notes'],revision:1},writes=0;
  const f=pinsFixture(['today'],{fetch:async(url,opt)=>{
    if(url.endsWith('navigation-counts'))return jsonResponse({ok:true,counts:{}});
    if(opt.method==='PUT'){writes++;server={ok:true,pins:['calendar'],revision:2};return jsonResponse({ok:false,current:server},409);}
    return jsonResponse(server);
  }});
  try{
    f.api.configurePins();syncToggle(f).click();await flushNav();
    f.save();await flushNav();assert.equal(writes,1);
    assert.equal(dialogButton(f,'Сохранить').disabled,true);
    f.save();assert.equal(writes,1);
    dialogButton(f,'Загрузить общий набор').click();
    assert.equal(f.check('calendar').checked,true);
    assert.equal(dialogButton(f,'Сохранить').disabled,false);
    assert.deepEqual(JSON.parse(f.storage.get('111:'+f.key)),['today']);
  }finally{f.close();}
});
test('UX2 aggregates use own account and stale in-flight counts cannot surface after identity change',async()=>{
  let resolve;
  const f=pinsFixture(['todos','reminders','shared'],{android:true,fetch:()=>new Promise(r=>{resolve=r;})});
  try{
    await flushNav();assert.ok(resolve);
    const chat=f.doc.createElement('button');chat.id='np-android-telegram-entry';chat.textContent='Чаты';f.doc.body.append(chat);
    f.api.updateChatUnread(111,8);assert.equal(chat.querySelector('.np-nav-count').textContent,'8');
    f.w.NPCoreAndroidUid=222;f.w.Telegram.WebApp.initDataUnsafe.user.id=222;
    f.api.refreshPins();assert.equal(chat.querySelector('.np-nav-count').textContent,'');
    resolve(jsonResponse({ok:true,counts:{todos:99,reminders:12,shared:3}}));await flushNav();
    f.api.updateChatUnread(111,99);
    assert.equal(chat.querySelector('.np-nav-count').hidden,true);
    assert.equal(chat.querySelector('.np-nav-count').textContent,'');
    assert.ok([...f.host().querySelectorAll('.np-nav-count')].every(b=>b.hidden&&!b.textContent));
  }finally{f.close();}
});

test('quick pins include live account-owned Android chats, prioritize colleagues and filter by name',()=>{
  const f=pinsFixture(['today'],{android:true});
  try{
    const chat=f.doc.createElement('button');chat.id='np-android-telegram-entry';
    chat.dataset.tab='android-telegram';chat.dataset.npAndroidOwner='111';
    chat.dataset.searchAliases='Telegram чаты';chat.innerHTML='<span class="tab-label">Чаты</span>';
    chat.onclick=()=>f.opened.push('android-telegram');f.doc.querySelector('.tabs').after(chat);
    f.api.configurePins();
    const names=[...f.sheet().querySelectorAll('.np-ux-row label')].map(e=>e.textContent.trim());
    assert.deepEqual(names.slice(0,3),['today','Чаты','colleagues']);
    const filter=f.sheet().querySelector('[aria-label="Найти вкладку"]');
    filter.value='Telegram';filter.dispatchEvent(new f.w.Event('input'));
    assert.equal(f.sheet().querySelectorAll('.np-ux-row').length,1);
    f.check('Чаты').click();filter.value='';filter.dispatchEvent(new f.w.Event('input'));
    f.check('colleagues').click();f.save();
    assert.deepEqual(f.pinNames(),['today','android-telegram','colleagues']);
    f.host().querySelector('[data-pin-id="android-telegram"]').click();
    assert.deepEqual(f.opened,['android-telegram']);
    f.w.NPCoreAndroidUid=222;f.w.Telegram.WebApp.initDataUnsafe.user.id=222;
    f.api.refreshExternalTabs();
    assert.ok(!f.pinNames().includes('android-telegram'));
  }finally{f.close();}
});
test('web quick pins explain Android-only chats and do not expose hidden colleagues',()=>{
  const f=pinsFixture(['today']);
  try{
    f.doc.querySelector('[data-tab="colleagues"]').classList.add('np-tab-hidden');
    f.api.configurePins();
    assert.match(f.sheet().textContent,/Чаты Telegram доступны в NPCore APK/);
    assert.match(f.sheet().textContent,/Система → Мои вкладки/);
    assert.equal(f.row('colleagues'),undefined);
    assert.equal(f.row('Чаты'),undefined);
  }finally{f.close();}
});

test('twelve synchronized quick pins are accepted and retained after reload',async()=>{
  const pins=['today','notes','vault','reminders','shared','todos','calendar','checks','colleagues','gifts','birthdays','map'];
  let server={ok:true,pins:[],revision:0};const fetch=async(url,opt)=>{
    if(url.endsWith('navigation-counts'))return jsonResponse({ok:true,counts:{}});
    if(opt.method==='PUT'){const body=JSON.parse(opt.body);assert.deepEqual(body.pins,pins);server={ok:true,pins:body.pins,revision:1};}
    return jsonResponse(server);
  };
  const f=pinsFixture(pins.slice(0,9),{fetch});try{
    f.api.configurePins();for(const id of pins.slice(9))f.check(id).click();syncToggle(f).click();await flushNav();f.save();await flushNav();
    assert.deepEqual(f.pinNames(),pins);
    const other=pinsFixture(undefined,{storage:f.storage,fetch});try{await flushNav();assert.deepEqual(other.pinNames(),pins);}finally{other.close();}
  }finally{f.close();}
});

test('recent sections keep the latest eight visible visits and compact only the empty query',()=>{
  const f=pinsFixture([]);
  try{
    const ids=['today','notes','vault','reminders','shared','todos','calendar','checks','expenses','colleagues'];
    ids.forEach((id,i)=>f.storage.set('111:recent_tab_v1:'+id,String(i+1)));
    f.doc.querySelector('[data-tab="expenses"]').classList.add('np-tab-hidden');
    f.api.openSearch();
    const host=f.doc.getElementById('np-next-tabs');
    assert.ok(host.classList.contains('np-recent'));
    const style=f.w.getComputedStyle(host);
    assert.equal(style.maxHeight,'none');
    assert.equal(style.overflow,'visible');
    assert.ok(host.parentElement.classList.contains('np-show-recent'));
    assert.deepEqual([...host.querySelectorAll('[data-np-nav-tab]')].map(b=>b.dataset.npNavTab),
      ['colleagues','checks','calendar','todos','shared','reminders','vault','notes']);
    const input=f.doc.getElementById('np-next-query');
    input.value='today';
    input.dispatchEvent(new f.w.Event('input',{bubbles:true}));
    assert.equal(host.classList.contains('np-recent'),false);
    assert.equal(host.parentElement.classList.contains('np-show-recent'),false);
  }finally{f.close();}
});

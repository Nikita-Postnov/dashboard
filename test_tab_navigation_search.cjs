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
    entry.innerHTML='<span class="tab-icon">💬</span><span class="tab-label">Telegram — выбранные чаты</span>';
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
    assert.match(entry.querySelector('.tab-label').textContent,/Telegram/);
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

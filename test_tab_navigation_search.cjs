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

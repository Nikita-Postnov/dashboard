'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const next=fs.readFileSync(__dirname+'/miniapp_next.js','utf8');
const contacts=html.slice(html.indexOf('// Manually maintained, private colleague contacts.'),html.indexOf('// ─────── SHARED v1:'));
const flush=async()=>{for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));};

test('pinned colleague moves persist via versioned server order; search disables moving',async()=>{
  const dom=new JSDOM('<div id="colleagues-list"></div>',{url:'https://example.test',runScripts:'outside-only'});
  const w=dom.window,requests=[];
  let rows=[
    {id:1,name:'Анна',version:1,pinned:true},
    {id:2,name:'Борис',version:2,pinned:true},
    {id:3,name:'Вера',version:1,pinned:false}
  ];
  try{
    w.toast=()=>{};
    w.fetch=async(url,opt={})=>{
      if(opt.method==='PUT'){
        const body=JSON.parse(opt.body);
        requests.push({url,body});
        const map=new Map(rows.map(r=>[r.id,r]));
        rows=[...body.items.map(x=>({...map.get(x.id),version:x.version+1})),...rows.filter(x=>!x.pinned)];
      }
      return {ok:true,status:200,json:async()=>({ok:true,items:rows.map(x=>({...x}))})};
    };
    w.eval(contacts);
    await w.loadColleagues();
    const card=id=>w.document.getElementById('colleague-'+id);
    const order=()=>Array.from(w.document.querySelectorAll('#colleagues-list .workspace-card'),x=>x.id);
    assert.deepEqual(order(),['colleague-1','colleague-2','colleague-3']);
    assert.equal(card(1).querySelector('.colleague-move').disabled,true);
    assert.equal(card(3).querySelector('.colleague-move'),null);
    card(2).querySelector('.colleague-move').click();
    await flush();
    assert.deepEqual(requests,[{url:'/api/colleagues/pinned/order',body:{items:[{id:2,version:2},{id:1,version:1}]}}]);
    assert.deepEqual(order(),['colleague-2','colleague-1','colleague-3']);
    const field=w.document.getElementById('colleagues-search');
    field.value='Анна';field.dispatchEvent(new w.Event('input'));
    assert.ok([...card(1).querySelectorAll('.colleague-move')].every(b=>b.disabled));
    field.value='';field.dispatchEvent(new w.Event('input'));
    assert.equal(card(1).querySelector('.colleague-move').disabled,false);
  }finally{w.close();}
});

function startup(flag,tab='today'){
  const dom=new JSDOM('<!doctype html><html class="np-first-frame-pending"><body><nav class="tabs"></nav><div id="today-list"></div></body></html>',{url:'https://example.test',runScripts:'outside-only'});
  const w=dom.window;
  w.document.body.dataset.npView=tab;
  w._npStartSearch=flag;
  w.eval(next);
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  return w;
}

test('fresh Today opens existing unified search and focuses it',()=>{
  const w=startup(true);
  try{
    const panel=w.document.getElementById('np-next-panel');
    assert.ok(panel&&!panel.hidden);
    w.document.documentElement.classList.remove('np-first-frame-pending');
    w.NPMiniappNext.focusStartupSearch();
    assert.equal(w.document.activeElement.id,'np-next-query');
    w.NPMiniappNext.closeSearch();
    w.NPMiniappNext.onTab('today');
    assert.equal(panel.hidden,true);
    assert.equal(w._npStartSearch,false);
  }finally{w.close();}
});

test('restored context and non-Today screens do not auto-open search',()=>{
  for(const [flag,tab] of [[false,'today'],[true,'notes']]){
    const w=startup(flag,tab);
    try{assert.equal(w.document.getElementById('np-next-panel'),null);}
    finally{w.close();}
  }
});

test('startup focus retries after a WebView rejects the first focus and stops when search closes',async()=>{
  const w=startup(true);
  try{
    const field=w.document.getElementById('np-next-query');
    const original=field.focus.bind(field);
    let attempts=0;
    field.focus=(...args)=>{if(++attempts>1)original(...args);};
    w.NPMiniappNext.focusStartupSearch();
    assert.equal(attempts,0,'must not focus while the initial screen is hidden');
    w.document.documentElement.classList.remove('np-first-frame-pending');
    w.NPMiniappNext.focusStartupSearch();
    assert.equal(attempts,1);
    await new Promise(resolve=>w.setTimeout(resolve,130));
    assert.equal(w.document.activeElement,field);
    w.NPMiniappNext.closeSearch();
    const count=attempts;
    await new Promise(resolve=>w.setTimeout(resolve,250));
    assert.equal(attempts,count);
    assert.equal(field.hasAttribute('autofocus'),false);
  }finally{w.close();}
});
test('startup retries never steal focus from a user interacting with another control',async()=>{
  const w=startup(true);
  try{
    const field=w.document.getElementById('np-next-query');
    w.document.documentElement.classList.remove('np-first-frame-pending');
    w.NPMiniappNext.focusStartupSearch();
    const control=w.document.querySelector('#np-next-head button');
    control.dispatchEvent(new w.Event('pointerdown',{bubbles:true}));
    control.focus();
    await new Promise(resolve=>w.setTimeout(resolve,250));
    assert.equal(w.document.activeElement,control);
    assert.equal(field.hasAttribute('autofocus'),false);
  }finally{w.close();}
});

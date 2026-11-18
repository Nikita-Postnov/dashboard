'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');

const source=fs.readFileSync(path.join(__dirname,'miniapp_productivity.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'miniapp.html'),'utf8');
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));

function fixture(changes={}) {
  const dom=new JSDOM('<!doctype html><html><head></head><body data-np-view="today">'+
    '<main id="workspace-today"><div id="today-quick-entry">'+
    '<button id="today-quick-voice">Голос</button>'+
    '<button id="today-quick-text">Текст</button></div></main></body></html>',{
      url:'https://npcore.test/miniapp',runScripts:'outside-only'
    });
  const w=dom.window, sent=[];
  const values={
    plan:{ok:true,items:[{todo_id:4,text:'Задача <script>unsafe</script>',
      time:'10:30',duration:30,reason:'Высокая важность'}]},
    projects:{ok:true,items:[]},
    budgets:{ok:true,items:[],categories:['all','food']},
    goals:{ok:true,items:[]},
    rules:{ok:true,rules:[],events:[]},
    shared:{ok:true,lists:[{id:99,title:'Общий список'}]},
    assignments:{ok:true,id:99,title:'Общий список',
      members:[{uid:10,name:'Я',me:true,status:'active'},
        {uid:20,name:'Друг',me:false,status:'active'}],
      items:[{id:301,text:'<img src=x onerror=alert(1)>',done:false,
        assigned_uid:null,due_on:null}]},
    ...changes
  };
  w.fetch=async (url,opts={})=>{
    const entry={url,method:opts.method||'GET',body:opts.body?JSON.parse(opts.body):null};
    sent.push(entry);
    const api=url.startsWith('/api/productivity/plan?')?'plan':
      url==='/api/productivity/projects'?'projects':
      url.startsWith('/api/productivity/budgets?')?'budgets':
      url==='/api/productivity/goals'?'goals':
      url==='/api/productivity/rules'?'rules':
      url==='/api/shared'?'shared':
      url.startsWith('/api/productivity/assignments?')?'assignments':null;
    if (api) return {ok:true,json:async()=>values[api]};
    return {ok:true,json:async()=>({ok:true,new_events:0})};
  };
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:10}}}};
  w.eval(source);
  if(w.document.readyState==='loading')w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  const root=w.document.getElementById('np-productivity');
  assert.ok(root);
  const open=async (tab)=>{
    root.open=true;
    root.dispatchEvent(new w.Event('toggle'));
    if(tab){
      const btn=[...root.querySelectorAll('[data-productivity-page]')]
        .find(e=>e.dataset.productivityPage===tab);
      assert.ok(btn,'missing tab '+tab);
      btn.click();
    }
    await tick();await tick();
  };
  return {w,dom,root,sent,open};
}

test('single compact panel, unchanged quick buttons, all five categories',async()=>{
  const f=fixture();
  try {
    assert.ok(html.includes('/miniapp/productivity.js'));
    assert.equal(f.w.document.querySelectorAll('#np-productivity').length,1);
    assert.equal(f.w.document.getElementById('today-quick-voice').textContent,'Голос');
    assert.equal(f.root.querySelectorAll('[data-productivity-page]').length,5);
    assert.doesNotMatch(f.root.textContent,/без новых вкладок/i);
    f.w.NPProductivity.onTab('notes');
    assert.equal(f.root.style.display,'none');
    f.w.NPProductivity.onTab('today');
    assert.notEqual(f.root.style.display,'none');
  }finally{f.dom.window.close();}
});

test('plan GET is read-only; booking uses explicit POST and literal text',async()=>{
  const f=fixture();
  try {
    await f.open('plan');
    assert.equal(f.sent.filter(x=>x.method!=='GET').length,0);
    assert.equal(f.root.querySelectorAll('script').length,0);
    assert.match(f.root.textContent,/Задача <script>unsafe/);
    const add=[...f.root.querySelectorAll('button')].find(e=>
      e.textContent==='Добавить в календарь');
    add.click();await tick();await tick();
    assert.ok(f.sent.some(x=>x.method==='POST' &&
      x.url==='/api/productivity/plan/book' &&
      x.body.todo_id===4 && x.body.time==='10:30'));
  }finally{f.dom.window.close();}
});

test('financial goals display even with zero budget limits, with stable request key',async()=>{
  const f=fixture({goals:{ok:true,items:[{id:5,title:'Цель <b>безопасно</b>',
    target:1000,saved:100,percent:10}]}});
  try {
    await f.open('budgets');
    assert.match(f.root.textContent,/Финансовые цели/);
    assert.match(f.root.textContent,/Цель <b>безопасно/);
    assert.equal(f.root.querySelectorAll('.np-productivity-card b').length,0);
    const add=[...f.root.querySelectorAll('button')]
      .find(e=>e.textContent==='Учесть пополнение');
    const card=add.closest('.np-productivity-card');
    card.querySelector('input[type=number]').value='120.50';
    add.click();await tick();await tick();
    const action=f.sent.find(x=>x.method==='POST' &&
      x.url==='/api/productivity/goals/5/contributions');
    assert.ok(action);
    assert.equal(action.body.amount,'120.50');
    assert.match(action.body.request_id,/^[a-f0-9]{32}$/);
  }finally{f.dom.window.close();}
});

test('rule execution occurs on explicit check, never on a read',async()=>{
  const f=fixture();
  try {
    await f.open('rules');
    assert.equal(f.sent.filter(x=>x.method==='POST').length,0);
    const check=[...f.root.querySelectorAll('button')].find(
      e=>e.textContent==='Проверить условия');
    check.click();await tick();await tick();
    assert.deepEqual(f.sent.filter(x=>x.method==='POST').map(x=>x.url),
      ['/api/productivity/rules/check']);
  }finally{f.dom.window.close();}
});

test('assignment panel escapes shared-item text, filters mine using authoritative membership',async()=>{
  const f=fixture();
  try {
    await f.open('assignments');
    assert.ok(f.root.textContent.includes('<img src=x onerror=alert(1)>'));
    assert.equal(f.root.querySelectorAll('img').length,0);
    const assignee=f.root.querySelector('.np-productivity-card select');
    assignee.value='20';
    const save=[...f.root.querySelectorAll('button')]
      .find(x=>x.textContent==='Сохранить назначение');
    save.click();await tick();await tick();
    const action=f.sent.find(x=>x.method==='PUT' &&
      x.url==='/api/productivity/assignments');
    assert.deepEqual([action.body.list_id,action.body.item_id,action.body.assigned_uid],
      [99,301,20]);
  }finally{f.dom.window.close();}
});

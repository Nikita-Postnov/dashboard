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
    candidates:{ok:true,items:[
      {id:4,type:'todo',text:'Подготовить отчет <script>не код</script>',done:false},
      {id:8,type:'note',text:'Заметка про отпуск',done:false},
      {id:9,type:'reminder',text:'Напоминание о встрече',done:false}
    ]},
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
      url==='/api/records/candidates'?'candidates':
      url.startsWith('/api/productivity/budgets?')?'budgets':
      url==='/api/productivity/goals'?'goals':
      url==='/api/productivity/rules'?'rules':
      url==='/api/shared'?'shared':
      url.startsWith('/api/productivity/assignments?')?'assignments':null;
    if (url==='/api/productivity/rules/preview') return {ok:true,json:async()=>({ok:true,matched:1,examples:['Пример события']})};
    if (api) return {ok:true,json:async()=>values[api]};
    return {ok:true,json:async()=>({ok:true,new_events:0})};
  };
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:10}}}};
  w.eval(source);
  if(w.document.readyState==='loading')w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  const root=w.document.getElementById('np-productivity');
  assert.ok(root);
  assert.equal(root.open,false,'planning workspace stays closed on Today');
  assert.equal(w.document.getElementById('np-productivity-launch'),null);
  assert.equal(w.document.getElementById('today-quick-entry').children.length,2);
  assert.equal(typeof w.NPProductivity.open,'function');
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

test('six clearly named tools, descriptions, unchanged quick buttons',async()=>{
  const f=fixture();
  try {
    assert.ok(html.includes('/miniapp/productivity.js'));
    assert.equal(f.w.document.querySelectorAll('#np-productivity').length,1);
    assert.equal(f.w.document.getElementById('today-quick-voice').textContent,'Голос');
    assert.equal(f.root.querySelectorAll('[data-productivity-page]').length,6);
    const categories=[...f.root.querySelectorAll('[data-productivity-page]')];
    assert.deepEqual(categories.map(btn=>btn.querySelector('strong').textContent),[
      'План дня','Проекты','Бюджеты','Финансовые цели',
      'Контроль и уведомления','Ответственные'
    ]);
    assert.ok(categories.every(btn=>btn.querySelector('small')?.textContent));
    for(const page of ['plan','projects','budgets','goals','rules','assignments']){
      await f.open(page);
      assert.ok(f.root.querySelector('.np-productivity-guide'));
      assert.equal(f.root.querySelectorAll('.np-productivity-steps span').length,3);
      assert.equal(f.root.querySelector('.np-productivity-pages').hidden,true);
      assert.equal(f.root.querySelector('#np-productivity-content').hidden,false);
      assert.equal(f.root.querySelector('.np-productivity-back').hidden,false);
    }
    assert.doesNotMatch(f.root.textContent,/без новых вкладок/i);
    f.w.NPProductivity.onTab('notes');
    assert.equal(f.root.style.display,'none');
    f.w.NPProductivity.onTab('today');
    assert.notEqual(f.root.style.display,'none');
  }finally{f.dom.window.close();}
});

test('home displays six compact action cards and avoids loading APIs until selection',async()=>{
  const f=fixture();
  try{
    f.root.open=true;
    f.root.dispatchEvent(new f.w.Event('toggle'));
    await tick();await tick();
    const nav=f.root.querySelector('.np-productivity-pages');
    assert.equal(nav.hidden,false);
    assert.equal(f.root.querySelector('#np-productivity-content').hidden,true);
    assert.equal(f.root.querySelector('.np-productivity-back').hidden,true);
    assert.equal(nav.querySelectorAll('.np-productivity-page').length,6);
    assert.equal(f.sent.length,0,'home should not load unrelated planning APIs');
    nav.querySelector('[data-productivity-page="projects"]').click();
    await tick();await tick();
    assert.equal(nav.hidden,true);
    assert.match(f.root.querySelector('#np-productivity-content').textContent,/Мои проекты/);
    // A queued native open-toggle must not switch back to the card home.
    f.root.dispatchEvent(new f.w.Event('toggle'));
    await tick();
    assert.equal(nav.hidden,true);
    assert.match(f.root.querySelector('#np-productivity-content').textContent,/Мои проекты/);
    f.root.querySelector('.np-productivity-back').click();
    assert.equal(nav.hidden,false);
    assert.equal(f.root.querySelector('#np-productivity-content').hidden,true);
    assert.equal(f.root.querySelector('.np-productivity-back').hidden,true);
    f.root.open=false;
    f.root.dispatchEvent(new f.w.Event('toggle'));
    assert.equal(f.w.NPProductivity.open(),true);
    await tick();await tick();
    assert.equal(nav.hidden,false,'reopening should always show the card home');
  }finally{f.dom.window.close();}
});

test('already scheduled reminders are visible even without new task suggestions',async()=>{
  const f=fixture({plan:{ok:true,items:[],scheduled:[
    {kind:'reminder',time:'10:00',text:'Позвонить врачу'},
    {kind:'reminder',time:'14:30',text:'<script>не исполнять</script>'},
    {kind:'calendar',time:'16:00',text:'Встреча по проекту'}
  ],reminder_count:2,calendar_count:1}});
  try{
    await f.open('plan');
    assert.match(f.root.textContent,/2 напоминания/);
    assert.match(f.root.textContent,/1 событие календаря/);
    const scheduled=f.root.querySelectorAll('.np-productivity-scheduled');
    assert.equal(scheduled.length,3);
    assert.match(scheduled[0].textContent,/10:00 · Напоминание/);
    assert.match(scheduled[1].textContent,/14:30 · Напоминание/);
    assert.match(scheduled[1].textContent,/<script>не исполнять<\/script>/);
    assert.equal(f.root.querySelectorAll('script').length,0);
    assert.match(f.root.textContent,/Новых задач для расписания нет/);
    assert.equal(f.sent.filter(req=>req.method!=='GET').length,0,
      'viewing reminders must not create duplicate calendar entries');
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

test('financial goals are separate from budgets and keep stable request keys',async()=>{
  const f=fixture({goals:{ok:true,items:[{id:5,title:'Цель <b>безопасно</b>',
    target:1000,saved:100,percent:10}]}});
  try {
    await f.open('budgets');
    assert.doesNotMatch(f.root.textContent,/Цель <b>безопасно/);
    assert.equal(f.sent.some(x=>x.url==='/api/productivity/goals'),false);
    await f.open('goals');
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


test('projects offer owner-scoped existing task, note and reminder names instead of numeric entry',async()=>{
  const f=fixture({
    projects:{ok:true,items:[{id:7,title:'NPCore',records:[],completed:0,total:0}]}
  });
  try{
    await f.open('projects');
    assert.ok(f.sent.some(x=>x.url==='/api/records/candidates'&&x.method==='GET'));
    const fields=[...f.root.querySelectorAll('.np-productivity-field')];
    assert.equal(fields.some(x=>x.textContent.includes('Номер записи')),false);
    assert.equal(f.root.querySelectorAll('input[type=number]').length,0);
    const type=fields.find(x=>x.textContent.includes('Тип записи')).querySelector('select');
    const query=fields.find(x=>x.textContent.includes('Найти по названию')).querySelector('input');
    const record=fields.find(x=>x.textContent.includes('Выбери запись')).querySelector('select');
    assert.ok([...record.options].some(x=>x.textContent.includes('Подготовить отчет')));
    assert.equal(f.root.querySelectorAll('script').length,0);
    const add=[...f.root.querySelectorAll('button')].find(x=>x.textContent==='Добавить выбранную запись');
    add.click();await tick();
    assert.equal(f.sent.some(x=>x.method==='POST'&&x.url.endsWith('/links')),false);
    record.value='4';add.click();await tick();await tick();
    let actions=f.sent.filter(x=>x.url==='/api/productivity/projects/7/links'&&x.method==='POST');
    assert.equal(actions.length,1);
    assert.deepEqual(actions[0].body,{type:'todo',id:4});

    await f.open('projects');
    const fields2=[...f.root.querySelectorAll('.np-productivity-field')];
    const type2=fields2.find(x=>x.textContent.includes('Тип записи')).querySelector('select');
    const query2=fields2.find(x=>x.textContent.includes('Найти по названию')).querySelector('input');
    const record2=fields2.find(x=>x.textContent.includes('Выбери запись')).querySelector('select');
    type2.value='note';type2.dispatchEvent(new f.w.Event('change'));
    assert.ok([...record2.options].some(x=>x.textContent.includes('Заметка про отпуск')));
    assert.equal([...record2.options].some(x=>x.textContent.includes('Подготовить отчет')),false);
    query2.value='отпуск';query2.dispatchEvent(new f.w.Event('input'));
    record2.value='8';
    const add2=[...f.root.querySelectorAll('button')].find(x=>x.textContent==='Добавить выбранную запись');
    add2.click();await tick();await tick();
    actions=f.sent.filter(x=>x.url==='/api/productivity/projects/7/links'&&x.method==='POST');
    assert.equal(actions.length,2);
    assert.deepEqual(actions[1].body,{type:'note',id:8});
  }finally{f.dom.window.close();}
});

test('candidate selector protects against stale selection and escaped text',async()=>{
  const f=fixture({
    projects:{ok:true,items:[{id:7,title:'Личный проект',records:[],completed:0,total:0}]}
  });
  try{
    await f.open('projects');
    assert.equal(f.root.querySelectorAll('script').length,0);
    const fields=[...f.root.querySelectorAll('.np-productivity-field')];
    const kind=fields.find(x=>x.textContent.includes('Тип записи')).querySelector('select');
    const record=fields.find(x=>x.textContent.includes('Выбери запись')).querySelector('select');
    const search=fields.find(x=>x.textContent.includes('Найти по названию')).querySelector('input');
    record.value='4';
    kind.value='note';kind.dispatchEvent(new f.w.Event('change'));
    assert.equal(record.value,'');
    search.value='не существует';search.dispatchEvent(new f.w.Event('input'));
    assert.equal(record.disabled,true);
    assert.equal(record.value,'');
    const button=[...f.root.querySelectorAll('button')].find(x=>x.textContent==='Добавить выбранную запись');
    button.click();await tick();
    assert.equal(f.sent.some(x=>x.method==='POST'&&x.url.endsWith('/links')),false);
  }finally{f.dom.window.close();}
});

test('budget has examples and never loads goals until its own tab is opened',async()=>{
  const f=fixture();
  try{
    await f.open('budgets');
    assert.match(f.root.textContent,/Например/);
    assert.match(f.root.textContent,/Категория расходов/);
    assert.equal(f.sent.some(x=>x.url==='/api/productivity/goals'),false);
    await f.open('goals');
    assert.ok(f.sent.some(x=>x.url==='/api/productivity/goals'));
    assert.match(f.root.textContent,/не переводит деньги/);
  }finally{f.dom.window.close();}
});

test('planning date can change when there are no qualifying tasks',async()=>{
  const f=fixture({plan:{ok:true,items:[]}});
  try{
    await f.open('plan');
    const date=f.root.querySelector('.np-productivity-field input[type=date]');
    assert.ok(date);
    date.value='2026-12-02';date.dispatchEvent(new f.w.Event('change'));
    await tick();await tick();
    assert.ok(f.sent.some(x=>x.url==='/api/productivity/plan?day=2026-12-02'));
  }finally{f.dom.window.close();}
});

test('rules explain background checks without promising external notifications',async()=>{
  const f=fixture();
  try{
    await f.open('rules');
    assert.match(f.root.textContent,/Контроль и уведомления/);
    assert.match(f.root.textContent,/автоматически каждую минуту/);
    assert.match(f.root.textContent,/push-уведомления не отправляются/);
    assert.equal(f.sent.filter(x=>x.method!=='GET').length,0);
  }finally{f.dom.window.close();}
});

test('plan action confirms a completed empty selection instead of silently refreshing',async()=>{
  const f=fixture({plan:{ok:true,items:[]}});
  try {
    await f.open('plan');
    assert.match(f.root.textContent,/Новых задач для расписания нет/);
    const pick=[...f.root.querySelectorAll('button')].find(e=>e.textContent==='Предложить расписание');
    assert.ok(pick);
    const n=f.sent.filter(x=>x.url.startsWith('/api/productivity/plan?')).length;
    pick.click();await tick();await tick();
    assert.match(f.root.textContent,/Подбор выполнен: новых задач нет/);
    assert.match(f.root.textContent,/свободные интервалы заняты/);
    assert.ok(f.sent.filter(x=>x.url.startsWith('/api/productivity/plan?')).length>n);
  }finally{f.dom.window.close();}
});

 test('rule deletion requires confirmation and uses account scoped endpoint',async()=>{
 const f=fixture({rules:{ok:true,rules:[{id:7,kind:'high_overdue',threshold:1,enabled:1}],events:[]}});
 try{
 await f.open('rules');
 const remove=[...f.root.querySelectorAll('button')].find(e=>e.textContent==='Удалить правило');
 assert.ok(remove);
 f.w.confirm=()=>false;remove.click();await tick();
 assert.equal(f.sent.filter(x=>x.method==='DELETE').length,0);
 f.w.confirm=()=>true;remove.click();await tick();await tick();
 assert.ok(f.sent.some(x=>x.method==='DELETE'&&x.url==='/api/productivity/rules/7'));
 }finally{f.dom.window.close();}
 });

test('daily summary uses selected time and explicit activation without resetting form',async()=>{
  const f=fixture();
  try{
    await f.open('rules');
    const select=f.root.querySelector('select');
    select.value='daily_summary:480';
    select.dispatchEvent(new f.w.Event('change'));
    const time=f.root.querySelector('input[type=time]');
    time.value='09:15';
    time.dispatchEvent(new f.w.Event('input'));
    const add=[...f.root.querySelectorAll('button')].find(e=>e.textContent==='Добавить правило');
    add.click();await tick();await tick();
    const post=f.sent.find(x=>x.method==='POST'&&x.url==='/api/productivity/rules');
    assert.deepEqual(post.body,{kind:'daily_summary',threshold:555,action:'journal',enabled:false});
    assert.equal(f.root.querySelector('input[type=time]'),time);
    assert.equal(time.value,'09:15');
  }finally{f.dom.window.close();}
});

test('direct automation entry opens rules without creating an extra Today button',async()=>{
  const f=fixture();
  try{
    assert.equal(f.w.NPProductivity.openAutomations(),true);
    await tick();await tick();
    assert.ok(f.root.open);
    assert.match(f.root.textContent,/Готовый сценарий/);
    assert.equal(f.sent.filter(x=>x.method==='POST').length,0);
    assert.equal(f.w.document.getElementById('today-quick-entry').children.length,2);
    f.w.document.body.dataset.npView='notes';
    assert.equal(f.w.NPProductivity.openAutomations(),false);
  }finally{f.dom.window.close();}
});

test('rule edit and preview retain form and only save through explicit PUT',async()=>{
  const f=fixture({rules:{ok:true,rules:[{id:7,kind:'budget_percent',threshold:95,enabled:1}],events:[]}});
  try{
    await f.open('rules');
    const btn=name=>[...f.root.querySelectorAll('button')].find(e=>e.textContent===name);
    btn('Изменить').click();
    const threshold=f.root.querySelector('input[type=number]');
    assert.equal(threshold.value,'95');
    threshold.value='110';
    btn('Тест без запуска').click();await tick();await tick();
    assert.match(f.root.textContent,/События не записаны/);
    assert.deepEqual(f.sent.filter(x=>x.method==='POST').map(x=>x.url),['/api/productivity/rules/preview']);
    assert.equal(f.root.querySelector('input[type=number]'),threshold);
    btn('Сохранить правило').click();await tick();await tick();
    assert.deepEqual(f.sent.find(x=>x.method==='PUT').body,{kind:'budget_percent',threshold:110,action:'journal'});
    assert.equal(f.root.querySelector('input[type=number]'),threshold);
  }finally{f.dom.window.close();}
});

test('private reminder action requires explicit selection and never triggers on preview',async()=>{
  const f=fixture();
  try{
    await f.open('rules');
    const a=f.root.querySelector('[aria-label="Действие автоматизации"]');
    assert.equal(a.value,'journal');
    a.value='private_reminder';a.dispatchEvent(new f.w.Event('change'));
    const btn=name=>[...f.root.querySelectorAll('button')].find(e=>e.textContent===name);
    btn('Тест без запуска').click();await tick();await tick();
    assert.equal(f.sent.filter(x=>x.method==='POST'&&x.url==='/api/productivity/rules').length,0);
    btn('Добавить правило').click();await tick();await tick();
    assert.equal(f.sent.find(x=>x.method==='POST'&&x.url==='/api/productivity/rules').body.action,'private_reminder');
  }finally{f.dom.window.close();}
});


test('day plans: separate tab, optional reminders, edits and explicit completion',async()=>{
  const dom=new JSDOM('<!doctype html><html><head></head><body data-np-view="dayplans"><div id="dayplans-list"></div></body></html>',{
    url:'https://npcore.test/miniapp',runScripts:'outside-only'
  });
  const w=dom.window,d=w.document,requests=[],items=[];
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:10}}}};
  w.confirm=()=>true;
  w.fetch=async (url,options={})=>{
    const method=options.method||'GET',body=options.body?JSON.parse(options.body):null;
    requests.push({url,method,body});
    let data={ok:true};
    if(method==='GET')data=items.map(x=>({...x}));
    else if(url==='/api/todos'){
      const id=items.length+1;items.push({...body,id,done:false});data.id=id;
    }else if(url.startsWith('/api/todos/'))Object.assign(items.find(x=>x.id===Number(url.split('/').pop())),body);
    else if(url.startsWith('/api/todo_done/'))items.find(x=>x.id===Number(url.split('/').pop())).done=body.done;
    else if(url.startsWith('/api/todo/'))items.splice(items.findIndex(x=>x.id===Number(url.split('/').pop())),1);
    return {ok:true,json:async()=>data};
  };
  const settle=async()=>{await tick();await tick();await tick();};
  const get=id=>d.getElementById('np-dayplans-'+id);
  const submit=()=>d.querySelector('#dayplans-list form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  const click=label=>[...d.querySelectorAll('#dayplans-list button')].find(x=>x.textContent===label).click();
  try{
    // Only the standalone day plans module: the older planning dialog is not a prerequisite.
    const marker="  const zone = 'Europe/Moscow';";
    const index=source.lastIndexOf(marker);
    assert.ok(index>0);
    w.eval(source.slice(source.lastIndexOf('(function () {',index)));
    await settle();
    assert.equal(d.querySelector('#np-productivity'),null);
    const future=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
    get('title').value='План <img src=x>';
    get('date').value=future;
    get('time').value='10:00';
    submit();await settle();
    assert.equal(items.length,1);
    assert.equal(items[0].deadline_at,null);
    assert.equal(items[0].plan_time,'10:00');
    assert.equal(d.querySelector('#dayplans-list img'),null);
    click('Изменить');
    get('notify').checked=true;get('notify').dispatchEvent(new w.Event('change'));
    get('reminder-date').value=future;get('reminder-time').value='09:15';
    submit();await settle();
    assert.equal(items[0].deadline_at,Date.parse(future+'T09:15+03:00')/1000);
    click('Выполнено');await settle();
    assert.equal(items[0].done,true);
    click('Вернуть');await settle();
    assert.equal(items[0].done,false);
    assert.deepEqual(requests.filter(x=>x.url==='/api/todo_done/1').map(x=>x.body),[{done:true},{done:false}]);
    d.querySelector('.np-dayplans-card button[aria-label="Удалить план"]').click();await settle();
    assert.equal(items.length,0);
    assert.match(d.getElementById('dayplans-list').textContent,/планов пока нет/);
    w.Telegram.WebApp.initDataUnsafe.user.id=20;
    await w.loadDayPlans();
    assert.equal(get('title').value,'');
  }finally{dom.window.close();}
});

test('day plans: weekly overview uses Moscow dates, live counts, no writes and preserves draft',async()=>{
  const dom=new JSDOM('<!doctype html><html><head></head><body data-np-view="dayplans"><div id="dayplans-list"></div></body></html>',{
    url:'https://npcore.test/miniapp',runScripts:'outside-only'
  });
  const w=dom.window,d=w.document,requests=[];
  const data=[
    {id:1,plan_day:'2026-12-28',text:'Monday',done:true},
    {id:2,plan_day:'2026-12-30',text:'Wednesday',done:false},
    {id:3,plan_day:'2027-01-03',text:'Sunday',done:false},
    {id:4,plan_day:'2027-01-03',text:'Done Sunday',done:true},
    {id:5,plan_day:'2027-01-04',text:'Next week',done:false},
    {id:6,plan_day:null,text:'Unscheduled',done:false}
  ];
  let fail=false,held=null;
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:10}}}};
  w.fetch=async (url,opts)=>{
    requests.push({url,method:opts.method});
    if(fail)throw Error('offline');
    const snapshot=w.Telegram.WebApp.initDataUnsafe.user.id===10?data.map(x=>({...x})): [];
    if(held){const hold=held;held=null;await hold;}
    return {ok:true,json:async()=>snapshot};
  };
  const settle=async()=>{await tick();await tick();await tick();};
  const get=id=>d.getElementById('np-dayplans-'+id);
  const view=()=>d.querySelector('[aria-label="Дата просмотра"]');
  const select=day=>{view().value=day;view().dispatchEvent(new w.Event('change'));};
  const cell=day=>d.querySelector('[data-plan-week-day="'+day+'"]');
  const stats=()=>d.querySelector('.np-dayplans-week-summary').textContent;
  const click=name=>d.querySelector('[aria-label="'+name+'"]').click();
  try{
    const index=source.lastIndexOf("  const zone = 'Europe/Moscow';");
    w.eval(source.slice(source.lastIndexOf('(function () {',index)));
    await settle();select('2026-12-30');await settle();
    assert.equal(d.querySelectorAll('[data-plan-week-day]').length,7);
    assert.ok(cell('2026-12-28'));assert.ok(cell('2027-01-03'));assert.equal(cell('2027-01-04'),null);
    assert.match(d.querySelector('.np-dayplans-week-range').textContent,/28\.12\.2026 – 03\.01\.2027/);
    assert.equal(stats(),'За неделю: выполнено 2 из 4 · осталось 2');
    assert.equal(cell('2026-12-28').querySelector('.np-dayplans-week-count').textContent,'✓');
    assert.equal(cell('2026-12-29').querySelector('.np-dayplans-week-count').textContent,'—');
    assert.equal(cell('2027-01-03').querySelector('.np-dayplans-week-count').textContent,'1');
    assert.equal(cell('2026-12-28').dataset.planStatus,'done');
    assert.equal(cell('2026-12-29').dataset.planStatus,'empty');
    assert.equal(cell('2027-01-03').dataset.planStatus,'open');
    assert.equal(cell('2027-01-03').getAttribute('aria-pressed'),'false');
    assert.equal(cell('2026-12-30').dataset.planStatus,'open');
    assert.match(cell('2027-01-03').getAttribute('aria-label'),/осталось 1/);
    assert.equal(cell('2026-12-30').getAttribute('aria-pressed'),'true');
    assert.equal(get('date').value,'2026-12-30');
    cell('2027-01-03').focus();cell('2027-01-03').click();await settle();
    assert.equal(view().value,'2027-01-03');assert.equal(get('date').value,'2027-01-03');
    assert.equal(d.activeElement.dataset.planWeekDay,'2027-01-03');
    assert.match(d.getElementById('dayplans-list').textContent,/Sunday/);
    assert.doesNotMatch(d.getElementById('dayplans-list').textContent,/Next week/);
    // Date-only and time-only drafts also survive navigation.
    get('time').value='14:20';
    assert.equal(w.NPDayPlans.hasDraft(),true);
    click('Следующая неделя');await settle();
    assert.equal(view().value,'2027-01-10');assert.equal(get('date').value,'2027-01-03');
    assert.equal(get('time').value,'14:20');assert.equal(stats(),'За неделю: выполнено 0 из 1 · осталось 1');
    get('title').value='Черновик';
    assert.equal(w.NPDayPlans.openDate('2026-12-32'),false);
    assert.equal(w.NPDayPlans.openDate('2026-12-30'),true);await settle();
    assert.equal(view().value,'2026-12-30');
    assert.equal(get('title').value,'Черновик');assert.equal(get('date').value,'2027-01-03');
    // Failed read must not claim there are no plans, nor show a previous snapshot as current.
    fail=true;await w.loadDayPlans();
    assert.match(stats(),/Не удалось/);assert.equal(cell('2026-12-30').querySelector('.np-dayplans-week-count').textContent,'…');
    assert.ok([...d.querySelectorAll('[data-plan-week-day]')].every(b=>b.dataset.planStatus==='unavailable'));
    fail=false;await w.loadDayPlans();assert.match(stats(),/2 из 4/);
    // Delayed old owner response cannot fill a newly mounted view.
    let release;held=new Promise(resolve=>{release=resolve;});
    const old=w.loadDayPlans();
    w.Telegram.WebApp.initDataUnsafe.user.id=20;await w.loadDayPlans();release();await old;
    assert.equal(get('title').value,'');assert.equal(stats(),'За неделю: выполнено 0 из 0 · осталось 0');
    assert.ok([...d.querySelectorAll('[data-plan-week-day]')].every(b=>b.dataset.planStatus==='empty'));
    // Mismatched Android identity clears the view without fetching.
    const n=requests.length;w.NPCoreAndroidUid=10;await w.loadDayPlans();
    assert.equal(requests.length,n);assert.equal(d.querySelector('.np-dayplans-week'),null);
    assert.ok(requests.every(x=>x.method==='GET'&&x.url==='/api/todos'));
  }finally{dom.window.close();}
});

test('day plans: compact editor and carryover preserve draft, reminder and explicit save',async()=>{
  const dom=new JSDOM('<!doctype html><html><head></head><body data-np-view="dayplans"><div id="dayplans-list"></div></body></html>',{
    url:'https://npcore.test/miniapp',runScripts:'outside-only'
  });
  const w=dom.window,d=w.document,requests=[];
  const now=Date.parse('2026-12-25T18:00:00Z'),NativeDate=w.Date;
  w.Date=class extends NativeDate{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}};
  const reminder=Date.parse('2026-12-24T11:15:00+03:00')/1000;
  const items=[
    {id:1,text:'Незавершённый план',list:'Планы на день',plan_day:'2026-12-24',plan_time:'13:00',deadline_at:reminder,priority:'high',done:false},
    {id:2,text:'Готовый план',plan_day:'2026-12-23',done:true},
    {id:3,text:'Ждёт синхронизации',plan_day:'2026-12-23',done:false,pending_sync:true},
    {id:4,text:'Будущий план',plan_day:'2026-12-26',done:false}
  ];
  let conflict=true;
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:10}}}};
  w.fetch=async (url,opt={})=>{
    const method=opt.method||'GET',body=opt.body?JSON.parse(opt.body):null;
    requests.push({url,method,body});
    if(method==='GET')return {ok:true,json:async()=>items.map(x=>({...x}))};
    if(conflict)return {ok:false,json:async()=>({ok:false,error:'План изменён на другом устройстве'})};
    if(method==='PUT')Object.assign(items.find(x=>x.id===Number(url.split('/').pop())),body);
    return {ok:true,json:async()=>({ok:true})};
  };
  const settle=async()=>{await tick();await tick();await tick();};
  const get=id=>d.getElementById('np-dayplans-'+id),open=()=>get('open').click();
  const form=()=>get('form'),submit=()=>form().dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  const move=()=>d.querySelector('[aria-label="Перенести на сегодня: Незавершённый план"]');
  const controls=name=>[...form().querySelectorAll('button')].find(x=>x.textContent===name);
  try{
    const index=source.lastIndexOf("  const zone = 'Europe/Moscow';");
    w.eval(source.slice(source.lastIndexOf('(function () {',index)));await settle();
    assert.equal(form().hidden,true);assert.equal(get('open').hidden,false);
    const previous=d.querySelector('.np-dayplans-carryover:not(.np-dayplans-undated)');
    assert.equal(previous.hidden,false);assert.equal(previous.open,false);
    assert.match(previous.querySelector('summary').textContent,/\(2\)/);
    assert.equal(d.querySelector('[aria-label="Перенести на сегодня: Ждёт синхронизации"]').disabled,true);
    assert.doesNotMatch(previous.textContent,/Готовый план|Будущий план/);
    previous.open=true;
    open();get('title').value='Мой новый черновик';
    move().click();assert.equal(get('title').value,'Мой новый черновик');
    assert.match(d.querySelector('.np-dayplans-status').textContent,/Сначала сохрани/);
    controls('Отмена').click();assert.equal(form().hidden,true);
    move().click();assert.equal(form().hidden,false);
    assert.equal(get('title').value,'Незавершённый план');
    assert.equal(get('date').value,'2026-12-25');assert.equal(get('time').value,'13:00');
    assert.equal(get('reminder-date').value,'2026-12-24');assert.equal(get('reminder-time').value,'11:15');
    assert.equal(d.querySelector('.np-dayplans-reminder-hint').hidden,false);
    controls('Завтра').click();assert.equal(get('date').value,'2026-12-26');assert.equal(get('reminder-date').value,'2026-12-24');
    controls('Сегодня').click();assert.equal(get('date').value,'2026-12-25');
    // Change the viewed day while editing, then try the existing card actions.
    // These must not silently remove the unfinished draft.
    w.NPDayPlans.openDate('2026-12-24');await settle();
    const card=[...d.querySelectorAll('.np-dayplans-card')].find(x=>x.textContent.includes('Незавершённый план'));
    assert.ok(card);
    for(const action of ['Выполнено','Удалить план']){
      [...card.querySelectorAll('button')].find(x=>(x.getAttribute('aria-label')||x.textContent)===action).click();
      assert.equal(form().hidden,false);
      assert.equal(get('title').value,'Незавершённый план');
      assert.match(d.querySelector('.np-dayplans-status').textContent,/Сначала сохрани/);
    }
    w.NPDayPlans.openDate('2026-12-25');await settle();
    assert.equal(requests.filter(x=>x.method!=='GET').length,0);
    submit();await settle();
    assert.match(d.querySelector('.np-dayplans-status').textContent,/изменён на другом устройстве/);
    assert.equal(form().hidden,false);assert.equal(get('title').value,'Незавершённый план');
    assert.equal(items[0].plan_day,'2026-12-24');
    const sent=requests.filter(x=>x.method==='PUT');
    conflict=false;submit();await settle();
    assert.equal(items[0].plan_day,'2026-12-25');assert.equal(items[0].deadline_at,reminder);
    assert.equal(sent[0].body.expected_plan.plan_day,'2026-12-24');
    assert.equal(sent[0].body.expected_planning.deadline_at,reminder);
    assert.equal(form().hidden,true);assert.equal(w.NPDayPlans.hasDraft(),false);
    assert.equal(move(),null);
    assert.match(previous.querySelector('summary').textContent,/\(1\)/);
    assert.equal(requests.filter(x=>x.method==='POST').length,0);
    w.Telegram.WebApp.initDataUnsafe.user.id=20;await w.loadDayPlans();
    assert.equal(form().hidden,true);assert.equal(get('title').value,'');
  }finally{dom.window.close();}
});

test('day plans: repair legacy list task with an explicit date and preserve original until save',async()=>{
  const dom=new JSDOM('<!doctype html><html><head></head><body data-np-view="dayplans"><div id="dayplans-list"></div></body></html>',{url:'https://npcore.test/miniapp',runScripts:'outside-only'});
  const w=dom.window,d=w.document,requests=[];
  const oldText='02. 01.2027 - Мероприятие';
  const items=[
    {id:1,text:oldText,list:'Планы на день',done:false,priority:'normal'},
    {id:2,text:'Без даты',list:'Планы на день',done:false},
    {id:3,text:'Чужой список',list:'default',done:false}
  ];
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:10}}}};
  w.fetch=async (url,opt={})=>{
    const method=opt.method||'GET',body=opt.body?JSON.parse(opt.body):null;requests.push({url,method,body});
    if(method==='GET')return {ok:true,json:async()=>items.map(x=>({...x}))};
    if(method==='PUT')Object.assign(items.find(x=>x.id===Number(url.split('/').pop())),body);
    return {ok:true,json:async()=>({ok:true})};
  };
  const settle=async()=>{await tick();await tick();await tick();};
  const get=id=>d.getElementById('np-dayplans-'+id);
  try{
    const index=source.lastIndexOf("  const zone = 'Europe/Moscow';");
    w.eval(source.slice(source.lastIndexOf('(function () {',index)));await settle();
    const suggestions=w.NPDayPlans.suggestDate;
    assert.equal(suggestions(oldText).day,'2027-01-02');
    assert.equal(suggestions(oldText).text,'Мероприятие');
    assert.equal(suggestions('05.01.2027 19:30 — Встреча').time,'19:30');
    assert.equal(suggestions('30.02.2027 - Ошибка'),null);
    assert.equal(suggestions('План на 02.01.2027'),null);
    const undated=d.querySelector('.np-dayplans-undated');
    assert.match(undated.querySelector('summary').textContent,/\(2\)/);
    assert.doesNotMatch(undated.textContent,/Чужой список/);
    const button=undated.querySelector('[aria-label="Указать дату плана: '+oldText+'"]');
    button.click();
    assert.equal(get('date').value,'2027-01-02');assert.equal(get('title').value,'Мероприятие');
    assert.equal(items[0].text,oldText);assert.ok(requests.every(x=>x.method==='GET'));
    get('form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await settle();
    const write=requests.find(x=>x.method==='PUT');
    assert.deepEqual(write.body.expected_plan,{plan_day:null,plan_time:null});
    assert.equal(write.body.expected_text,oldText);assert.equal(write.body.expected_list,'Планы на день');
    assert.equal(write.body.plan_day,'2027-01-02');assert.equal(write.body.text,'Мероприятие');
    assert.equal(items[0].deadline_at,null);
    assert.match(undated.querySelector('summary').textContent,/\(1\)/);
    assert.equal(await w.NPDayPlans.openEditor(3,true),true);
    assert.equal(get('title').value,'Чужой список');
    get('date').value='2027-01-03';
    get('form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await settle();
    assert.equal(items[2].list,'Планы на день');
    assert.equal(items[2].plan_day,'2027-01-03');
  }finally{dom.window.close();}
});

test('Inbox capture, cached guard, stale transfer and keep-as-note', async()=>{
  const dom=new JSDOM('<body data-np-view="inbox"><div id="inbox-count"></div><div id="inbox-list"></div></body>',{url:'https://npcore.test',runScripts:'outside-only'});
  const w=dom.window, d=w.document, writes=[], transfers=[];
  const old={id:9,text:'<img onerror=alert(1)>',inbox_tags:['#Входящие'],_revision:'a'.repeat(64),attachment_count:1};
  let items=[old],offline=false,ops=[],release;
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:10}}}};
  w.NPWorkspace={canQueue:()=>true,operations:async()=>ops,clearContext:()=>{},readJson:async(url,opt,cache)=>{if(offline)cache();return {ok:true,items};}};
  w.fetch=async(url,opt={})=>{
    if(url==='/api/inbox')return {ok:true,json:async()=>({ok:true,items})};
    writes.push({url,body:JSON.parse(opt.body)});
    if(url==='/api/notes'){
      await new Promise(r=>release=r);
      items=[{id:10,text:writes.at(-1).body.text,inbox_tags:['входящие'],_revision:'b'.repeat(64)},...items];
    }else if(url==='/api/records/bulk')items=items.filter(x=>x.id!==writes.at(-1).body.ids[0]);
    return {ok:true,json:async()=>({ok:true,id:10})};
  };
  w.convertRecord=(...args)=>transfers.push(args);
  const buttons=()=>Array.from(d.querySelectorAll('.np-inbox-card button'));
  const flush=async()=>{await tick();await tick();};
  try{
    w.eval(source.slice(source.lastIndexOf('/* NPCore Inbox:')));
    await flush();
    assert.equal(d.querySelector('.np-inbox-text').textContent,old.text);
    assert.equal(d.querySelector('.np-inbox-text img'),null);
    assert.equal(d.getElementById('inbox-count').textContent,'1');
    const input=d.getElementById('inbox-text'),form=input.form;
    input.value='Новая мысль';assert.equal(writes.length,0);
    form.dispatchEvent(new w.Event('submit',{cancelable:true}));
    form.dispatchEvent(new w.Event('submit',{cancelable:true}));
    assert.equal(writes.length,1);assert.deepEqual(writes[0].body,{text:'Новая мысль',tags:['входящие']});
    release();await flush();assert.equal(input.value,'');assert.equal(d.querySelectorAll('.np-inbox-card').length,2);
    offline=true;ops=[{path:'/api/notes',method:'POST',body:{tags:['входящие']}}];
    await w.loadInbox();assert.ok(buttons().every(b=>b.disabled));assert.match(d.body.textContent,/В очереди отправки: 1/);
    offline=false;ops=[];await w.loadInbox();
    items=[items[0],{...old,_revision:'c'.repeat(64)}];
    buttons()[2].click();await flush();assert.equal(transfers.length,0);assert.match(d.body.textContent,/Запись изменилась/);
    buttons()[2].click();await flush();assert.equal(transfers.length,1);assert.equal(transfers[0][0],'note');assert.equal(transfers[0][1],9);assert.equal(transfers[0][2].expectedRevision,'c'.repeat(64));
    buttons()[3].click();await flush();assert.equal(d.querySelectorAll('.np-inbox-card').length,1);
    assert.deepEqual(writes.at(-1),{url:'/api/records/bulk',body:{type:'note',ids:[9],expected:[{id:9,revision:'c'.repeat(64)}],action:'note_tags_remove',value:'входящие'}});
  }finally{w.close();}
});

test('day plans: batch selects current, overdue and undated records with stable revisions, not pending rows',async()=>{
  const dom=new JSDOM('<!doctype html><body data-np-view="dayplans"><div id="dayplans-list"></div></body>',{url:'https://npcore.test/',runScripts:'outside-only'}),w=dom.window,d=w.document;
  const realDate=w.Date;w.Date=class extends realDate {constructor(...a){super(...(a.length?a:['2026-12-26T10:00:00+03:00']));}static now(){return new realDate('2026-12-26T10:00:00+03:00').getTime();}};
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:123}}}};let snapshots=[],reads=0;
  const items=[{id:1,text:'Current',plan_day:'2026-12-26',plan_time:'18:00',_revision:'r1',done:false},
    {id:2,text:'Past',plan_day:'2026-12-25',_revision:'r2',done:false},{id:3,text:'Undated',list:'Планы на день',_revision:'r3',done:false},
    {id:4,text:'Pending',plan_day:'2026-12-26',_revision:'r4',pending_sync:true},{id:5,text:'Done',plan_day:'2026-12-26',_revision:'r5',done:true}];
  w.NPRecords={bulkPlanDate:(selection,clear,refresh,active)=>snapshots.push({items:selection,clear,refresh,active})};
  w.fetch=async()=>{reads++;return {ok:true,json:async()=>structuredClone(items)};};
  const click=text=>[...d.querySelectorAll('button')].find(b=>b.textContent===text).click();
  const check=text=>d.querySelector('input[aria-label="Выбрать план: '+text+'"]');
  try{
    w.eval(source);await w.loadDayPlans();
    click('Выбрать планы');assert.ok(check('Current'));assert.equal(check('Pending').disabled,true);assert.equal(check('Done').disabled,true);
    check('Current').click();check('Past').click();check('Undated').click();
    assert.match(d.querySelector('.np-dayplans-batch-tools').textContent,/Выбрано: 3/);
    click('Перенести выбранные');assert.equal(snapshots.length,1);
    assert.deepEqual(Array.from(snapshots[0].items,x=>[x.id,x._revision]),[[1,'r1'],[2,'r2'],[3,'r3']]);assert.equal(snapshots[0].active(),true);
    snapshots[0].clear();assert.equal(snapshots[0].active(),false);
    click('Выбрать планы');check('Current').click();check('Past').click();items[1]._revision='changed';await w.loadDayPlans();
    click('Перенести выбранные');assert.equal(snapshots.length,1);assert.match(d.querySelector('.np-dayplans-status').textContent,/изменился/);
    assert.equal(check('Current'),null);assert.ok(reads>=2);
  }finally{w.close();}
});

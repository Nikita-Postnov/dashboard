const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const records=fs.readFileSync('miniapp_records.js','utf8');
const code=records.slice(records.indexOf('/* NP_RECORD_QUICK_V1'));
const html=fs.readFileSync('miniapp.html','utf8');
const flush=()=>new Promise(r=>setTimeout(r,0));
function setup(uid=111,shared=new Map()){
  const dom=new JSDOM('<body data-np-view="todos"><div id="notes-list"><div class="card" id="note-1">Note</div></div><div id="todos-list"><div class="todo-group-hd">Work</div><div class="card" id="todo-1"><button class="todo-move">Move</button>Report</div><div class="card" id="todo-2">Done</div></div><div id="reminders-list"><div class="card" id="rem-1">Rem</div></div><div id="qc-overlay" class="modal-overlay"><textarea id="qc-text"></textarea><textarea id="qc-subtasks"></textarea><input id="qc-deadline" type="datetime-local"><select id="qc-priority"><option value="normal">normal</option><option value="high">high</option></select></div></body>',{url:'https://test.invalid/',runScripts:'outside-only'});
  const w=dom.window,d=w.document;const messages=[],opened=[];
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:uid}}}};
  w.NPNextPersonalStorage={getItem:k=>shared.get(uid+':'+k)||null,setItem:(k,v)=>shared.set(uid+':'+k,v)};
  w._notesCache=[{id:1,text:'Private note',pinned:true,tags:['работа']}];
  w._todosCache=[{id:1,text:'Отчёт',priority:'high',attachments:[{name:'report.pdf'}],subtasks:[{text:'Шаг'}]},{id:2,text:'Готовая',done:true}];
  w._remsCache=[{id:1,text:'Reminder',status:'active'}];
  w.toast=s=>messages.push(s);w.NPRecords={goto:async(k,id)=>opened.push([k,id])};
  w._qcDrafts={todo:{files:[],list:'default'}};
  w.qcOpen=()=>{d.getElementById('qc-overlay').classList.add('show');w._qcMode='todo';};
  w.eval(code);d.dispatchEvent(new w.Event('DOMContentLoaded'));
  const $=id=>d.getElementById(id),field=name=>d.querySelector('[aria-label="'+name+'"]');
  const press=label=>{const b=[...$('np-record-quick').querySelectorAll('button')].find(x=>x.textContent===label);assert.ok(b,label);b.click();};
  const change=(node,value,type='change')=>{node.value=value;node.dispatchEvent(new w.Event(type,{bubbles:true}));};
  return {dom,w,d,$,field,press,change,shared,messages,opened};
}
test('saved filters match own data without replacing cards, keep input and scope by account',async()=>{
  const f=setup();try{
    const {$,field,change,press,w,d}=f;const card=$('todo-1'),original=card.outerHTML,query=field('Фильтр записей');query.focus();
    change(query,'report.pdf','input');assert.match($('np-rq-filter-rules').textContent,/#todo-2/);assert.doesNotMatch($('np-rq-filter-rules').textContent,/#todo-1\b/);
    assert.equal(card.outerHTML,original);assert.equal(d.activeElement,query);
    field('Название фильтра').value='Работа';press('Сохранить фильтр');press('Сбросить');assert.equal($('np-rq-filter-rules').textContent,'');
    change(field('Сохранённые фильтры'),'0');press('Применить');assert.equal(query.value,'report.pdf');
    $('todos-list').insertAdjacentHTML('beforeend','<div class="card" id="todo-3">New</div>');w._todosCache.push({id:3,text:'Other'});
    await flush();assert.match($('np-rq-filter-rules').textContent,/#todo-3/);assert.equal($('todo-1'),card);assert.equal(query.value,'report.pdf');
    w.NPRecordQuick.reveal('todo');assert.equal($('np-rq-filter-rules').textContent,'');assert.equal(query.value,'');
    const guest=setup(333,f.shared);try{assert.equal(guest.field('Сохранённые фильтры').options.length,1);assert.equal(guest.field('Фильтр записей').value,'');}finally{guest.dom.window.close();}
    w.Telegram.WebApp.initDataUnsafe.user.id=333;d.body.dataset.npView='notes';await flush();assert.equal($('np-record-quick').hidden,true);assert.equal($('np-record-quick').textContent,'');assert.equal($('np-rq-filter-rules').textContent,'');
  }finally{f.dom.window.close();}
});
test('recent refs, local task pins and template drafts do not auto-save or overwrite',async()=>{
  const f=setup();try{
    const {$,field,change,press,w}=f;w.NPRecordQuick.remember('todo',1);
    const shelf=$('np-record-quick').querySelector('details');shelf.open=true;await flush();
    assert.match(shelf.textContent,/Отчёт/);press('Закрепить');press('В шаблоны');
    change(field('Быстрый доступ к записям'),'pins');assert.match(shelf.textContent,/Отчёт/);
    press('Создать по шаблону');assert.equal($('qc-text').value,'Отчёт');assert.equal($('qc-priority').value,'high');assert.equal($('qc-subtasks').value,'Шаг');assert.equal($('qc-deadline').value,'');
    $('qc-overlay').classList.remove('show');$('qc-text').value='Мой черновик';press('Создать по шаблону');assert.equal($('qc-text').value,'Мой черновик');
    $('qc-overlay').classList.remove('show');$('qc-text').value='';$('qc-priority').value='normal';$('qc-subtasks').value='';w._qcDrafts.todo.files=[{}];press('Создать по шаблону');assert.equal($('qc-text').value,'');
    assert.match(f.messages.at(-1),/черновик/);
    assert.ok(!f.shared.get('111:record_quick_v1').includes('Отчёт'));
    $('qc-overlay').classList.remove('show');press('Открыть');await flush();assert.deepEqual(f.opened,[['todo',1]]);
  }finally{f.dom.window.close();}
});
test('desktop time picker uses direct entry and step buttons without scroll position dependency',()=>{
  const code=html.match(/<script id="np-task-date-wheel-script">([\s\S]*?)<\/script>/)[1];
  const dom=new JSDOM('<body><input id="time" type="time" value="10:20"></body>',{url:'https://test.invalid/',runScripts:'outside-only'});
  try{const w=dom.window,d=w.document;w.matchMedia=()=>({matches:true});w.eval(code);
    const field=d.getElementById('time');field.click();
    const box=d.getElementById('np-task-wheel');assert.ok(box&&!box.hidden);assert.equal(box.querySelector('.np-wheel-list').style.display,'none');
    const hours=box.querySelector('[aria-label="Ввести часы"]');hours.value='17';hours.dispatchEvent(new w.Event('input'));
    box.querySelector('[aria-label="Увеличить минуты"]').click();
    const hidden=box.querySelectorAll('.np-wheel-list')[1];hidden.scrollTop=0;hidden.dispatchEvent(new w.Event('scroll'));
    [...box.querySelectorAll('button')].find(b=>b.textContent==='Выбрать').click();assert.equal(field.value,'17:21');assert.equal(box.hidden,true);
    field.click();hours.value='24';hours.dispatchEvent(new w.Event('input'));
    [...box.querySelectorAll('button')].find(b=>b.textContent==='Выбрать').click();assert.equal(field.value,'17:21');assert.equal(box.hidden,false);assert.equal(hours.getAttribute('aria-invalid'),'true');
  }finally{dom.window.close();}
});

test('filters are per section and do not change while bulk selection is active',async()=>{
  const f=setup();try{
    const {$,field,change,press,w,d}=f;
    change(field('Состояние записи'),'done');
    assert.match($('np-rq-filter-rules').textContent,/#todo-1\b/);
    w._selMode=true;press('Сбросить');assert.match($('np-rq-filter-rules').textContent,/#todo-1\b/);
    w._selMode=false;d.body.dataset.npView='notes';await flush();
    assert.equal(field('Состояние записи').value,'all');
    change(field('Состояние записи'),'pinned');assert.doesNotMatch($('np-rq-filter-rules').textContent,/#note-1\b/);
    d.body.dataset.npView='todos';await flush();assert.equal(field('Состояние записи').value,'done');
    assert.match($('np-rq-filter-rules').textContent,/#todo-1\b/);
    d.body.dataset.npView='today';await flush();assert.equal($('np-record-quick').hidden,true);assert.equal($('np-rq-filter-rules').textContent,'');
  }finally{f.dom.window.close();}
});

test('date filters use Moscow calendar boundaries and ignore completed tasks',()=>{
  const f=setup();try{
    const {$,field,change,w}=f;
    w.Date.now=()=>Date.parse('2026-12-12T21:15:00Z');
    w._todosCache[0].deadline_at='2026-12-13T23:59:00+03:00';
    w._todosCache[1].deadline_at='2026-12-13T12:00:00+03:00';
    const mode=field('Состояние записи'),rules=$('np-rq-filter-rules');
    change(mode,'today');assert.doesNotMatch(rules.textContent,/#todo-1\b/);assert.match(rules.textContent,/#todo-2\b/);
    change(mode,'tomorrow');assert.match(rules.textContent,/#todo-1\b/);
    w._todosCache[0].deadline_at='2026-12-14T00:00:00+03:00';
    change(mode,'tomorrow');assert.doesNotMatch(rules.textContent,/#todo-1\b/);
    change(mode,'week');assert.doesNotMatch(rules.textContent,/#todo-1\b/);
    w._todosCache[0].deadline_at=null;
    change(mode,'no_deadline');assert.doesNotMatch(rules.textContent,/#todo-1\b/);assert.match(rules.textContent,/#todo-2\b/);
  }finally{f.dom.window.close();}
});
test('non-template task duplication only prepares a draft and preserves source',async()=>{
  const f=setup();try{
    const {$,w,press}=f;
    const source=JSON.stringify(w._todosCache[0]);
    w.NPRecordQuick.remember('todo',1);
    $('np-record-quick').querySelector('details').open=true;await flush();
    press('Копировать в черновик');
    assert.equal($('qc-text').value,'Отчёт');assert.equal($('qc-subtasks').value,'Шаг');
    assert.equal($('qc-deadline').value,'');assert.equal(JSON.stringify(w._todosCache[0]),source);
    assert.match(f.messages.at(-1),/Вложения и срок не скопированы/);
  }finally{f.dom.window.close();}
});
test('shelf can show more than forty records without replacing main list',async()=>{
  const f=setup();try{
    const {$,w,field,change,press}=f;const card=$('todo-1');
    for(let id=3;id<=85;id++)w._todosCache.push({id,text:'Task '+id});
    const shelf=$('np-record-quick').querySelector('details');shelf.open=true;await flush();
    change(field('Быстрый доступ к записям'),'all');
    assert.equal(shelf.querySelectorAll('.np-rq-row').length,40);
    press('Показать ещё');assert.equal(shelf.querySelectorAll('.np-rq-row').length,80);
    press('Показать ещё');assert.equal(shelf.querySelectorAll('.np-rq-row').length,85);
    assert.equal($('todo-1'),card);
  }finally{f.dom.window.close();}
});

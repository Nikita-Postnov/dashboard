const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
function section(a,b){const i=html.indexOf(a),j=html.indexOf(b,i+a.length);assert.ok(i>=0&&j>i);return html.slice(i,j);}
function setup(){
 const dom=new JSDOM('<div id="today-list"></div><div id="qc-overlay"></div>',{runScripts:'outside-only'});
 const w=dom.window;
 w.Telegram={WebApp:{initDataUnsafe:{user:{id:11}}}};
 w.toast=()=>{};w.loadToday=()=>{};w.eval(section('function _todayIdentity()','async function loadToday()')+section('const _todayActionsPending','function _todayCardBody'));
 return {dom,w};
}
test('Today prevents duplicate task mutations and reports server failure',async()=>{
 const {dom,w}=setup();try{
 let calls=0,resolve,alerts=[];w.toast=x=>alerts.push(x);
 w.fetch=()=>{calls++;return new Promise(r=>resolve=r);};
 const a=w.todayDoneTodo(4);await w.todayDoneTodo(4);assert.equal(calls,1);
 resolve({ok:false,json:async()=>({ok:false,error:'conflict'})});await a;
 assert.match(alerts[0],/conflict/);
 }finally{dom.window.close();}
});
test('Today ignores mutation completion after account switch',async()=>{
 const {dom,w}=setup();try{
 let resolve,refresh=0;w.loadToday=()=>refresh++;w.fetch=()=>new Promise(r=>resolve=r);
 const a=w.todayDoneTodo(4);w.Telegram.WebApp.initDataUnsafe.user.id=22;
 resolve({ok:true,json:async()=>({ok:true})});await a;assert.equal(refresh,0);
 }finally{dom.window.close();}
});
test('Today editing never overwrites an open editor and uses existing task form',async()=>{
 const {dom,w}=setup();try{
 let edits=[];w.editTodo=id=>edits.push(id);w.showTab=async()=>{};w._todosCache=[{id:4}];
 const overlay=w.document.getElementById('qc-overlay');overlay.classList.add('show');
 await w.todayEditTodo(4);assert.deepEqual(edits,[]);
 overlay.classList.remove('show');await w.todayEditTodo(4);assert.deepEqual(edits,[4]);
 }finally{dom.window.close();}
});
test('Today discards out of order refreshes and previous account payloads',async()=>{
 const {dom,w}=setup();try{
 let pending=[];w._cachedJson=()=>new Promise(r=>pending.push(r));
 w._todaySharedWidgetBoot=()=>{};w._todayFxSequence=0;w._renderToday=d=>'<div class="today-sec">'+d.text+'</div>';
 w._patchTodayDOM=(box,markup)=>box.innerHTML=markup;w._tmTick=()=>{};w._updateTodayBadge=()=>{};
 w.eval('var _todayLoadSequence=0;'+section('async function loadToday()','function _updateTodayBadge'));
 const a=w.loadToday(),b=w.loadToday();pending[1]({text:'new'});await b;pending[0]({text:'old'});await a;
 assert.equal(w.document.getElementById('today-list').textContent,'new');
 const c=w.loadToday();w.Telegram.WebApp.initDataUnsafe.user.id=22;pending[2]({text:'private'});await c;
 assert.equal(w.document.getElementById('today-list').textContent,'new');
 }finally{dom.window.close();}
});

test('deadline shortcut opens the existing editor directly and rejects stale or obstructed requests',async()=>{
 const {dom,w}=setup();try{
   const calls=[];w.editTodo=(id,opt)=>calls.push([id,opt?.deadline===true]);w._todosCache=[{id:4}];
   w.currentTab='todos';w.showTab=async()=>{calls.push('navigate')};
   await w.todayEditTodo(4,true);assert.deepEqual(calls,[[4,true]]);
   const sheet=w.document.createElement('div');sheet.className='workspace-sheet';w.document.body.append(sheet);
   await w.todayEditTodo(4,true);assert.deepEqual(calls,[[4,true]]);
   sheet.remove();w.currentTab='today';
   let resume;w.showTab=()=>new Promise(r=>resume=r);
   const request=w.todayEditTodo(4,true);w.Telegram.WebApp.initDataUnsafe.user.id=22;resume();await request;
   assert.deepEqual(calls,[[4,true]],'A different profile must not open the editor');
 }finally{dom.window.close();}
});

test('Today filters use Moscow date boundaries, preserve overdue and refresh without writes',()=>{
 const {dom,w}=setup();try{
   w.currentTab='today';
   const now=Date.parse('2026-12-25T18:00:00Z');w.Date.now=()=>now;
   const ts=value=>Date.parse(value)/1000;
   const box=w.document.getElementById('today-list');
   w.escHtml=s=>String(s);w._todayHuman=x=>x;w._todayFxData=null;w._ratesLine=()=>'';w._noteAttachPreview=()=>'';w._todayCardBody=s=>String(s);
   w.fetch=()=>{throw Error('Filter must never make API requests');};
   w.eval(section('function _patchTodayCardChildren(','async function loadToday()')+section('function _renderToday(d)','function _todayHuman('));
   const todos=[
     {id:1,text:'Overdue',deadline_at:ts('2026-12-25T17:59:59Z'),priority:'high'},
     {id:2,text:'Tonight',deadline_at:ts('2026-12-25T20:59:59Z')},
     {id:3,text:'Tomorrow',deadline_at:ts('2026-12-25T21:00:00Z'),priority:'high'},
     {id:4,text:'Without deadline',deadline_at:null},
     {id:5,text:'Important without deadline',priority:'high'},
     {id:6,text:'Exactly now',deadline_at:ts('2026-12-25T18:00:00Z')}
   ];
   const render=(items)=>{w._patchTodayDOM(box,w._renderToday({date:'2026-12-25',todos:items,reminders:[{id:1,text:'Reminder'}]}));w.NPTodayTasks.apply(box,w._todayIdentity());};
   const group=()=>box.querySelector('[data-workspace-block="todos"]');
   const chip=value=>group().querySelector('[data-today-task-filter="'+value+'"]');
   const counts=()=>['all','today','high','none'].map(k=>chip(k).querySelector('span').textContent);
   render(todos);
   assert.deepEqual(counts(),['5','2','2','2']);
   assert.equal(group().dataset.todayTaskMode,'all');
   assert.equal(chip('all').getAttribute('aria-pressed'),'true');
   assert.equal(group().querySelectorAll('[data-today-task-due]').length,2);
   const overdue=box.querySelector('[data-workspace-block="overdue"]');
   assert.match(overdue.textContent,/Overdue/);assert.equal(overdue.querySelector('.today-task-filter'),null);
   const reminder=box.querySelector('[data-workspace-block="reminders"]');
   const toolbar=group().querySelector('.today-task-filter');
   const tonight=group().querySelector('[onclick="showTab(\'todos\',2)"]');
   tonight.dataset.localState='expanded';
   chip('today').focus();w.NPTodayTasks.choose(chip('today'));
   assert.equal(group().dataset.todayTaskMode,'today');
   assert.match(group().querySelector('.today-task-filter-status').textContent,/2 из 5/);
   render(todos.filter(x=>x.id!==4));
   assert.equal(group().querySelector('.today-task-filter'),toolbar);
   assert.equal(w.document.activeElement,chip('today'));
   assert.equal(group().querySelector('[onclick="showTab(\'todos\',2)"]'),tonight);
   assert.equal(tonight.dataset.localState,'expanded');
   assert.equal(box.querySelector('[data-workspace-block="overdue"]'),overdue);
   assert.equal(box.querySelector('[data-workspace-block="reminders"]'),reminder);
   assert.deepEqual(counts(),['4','2','2','1']);
   w.NPTodayTasks.choose(chip('high'));
   assert.equal(group().dataset.todayTaskMode,'high');
   render(todos.filter(x=>x.id===2||x.id===6));
   assert.match(group().querySelector('.today-task-filter-status').textContent,/Нет задач по фильтру/);
   // No action from a stale account, hidden section or modal.
   w.Telegram.WebApp.initDataUnsafe.user.id=22;
   w.NPTodayTasks.choose(chip('none'));assert.equal(group().dataset.todayTaskMode,'high');
   render(todos);assert.equal(group().dataset.todayTaskMode,'all');
   group().hidden=true;w.NPTodayTasks.choose(chip('none'));assert.equal(group().dataset.todayTaskMode,'all');group().hidden=false;
   w.document.getElementById('qc-overlay').classList.add('modal-overlay','show');
   w.NPTodayTasks.choose(chip('none'));assert.equal(group().dataset.todayTaskMode,'all');
   w.document.getElementById('qc-overlay').classList.remove('show');
   w.NPTodayTasks.choose(chip('none'));assert.equal(group().dataset.todayTaskMode,'none');
   w.NPTodayTasks.choose(chip('all'));assert.equal(group().dataset.todayTaskMode,'all');
 }finally{dom.window.close();}
});

test('Today agenda shows plans in date/time order, escapes data and opens the correct date',async()=>{
 const {dom,w}=setup();try{
   w.currentTab='today';w.escHtml=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
   w._todayHuman=x=>x;w._todayFxData=null;w._ratesLine=()=>'';w._noteAttachPreview=()=>'';w._todayCardBody=s=>w.escHtml(s);
   w.eval(section('function _patchTodayCardChildren(','async function loadToday()')+section('function _renderToday(d)','function _todayHuman('));
   const box=w.document.getElementById('today-list');
   const plans=[
     {id:2,text:'Second',plan_day:'2027-01-01',plan_time:'10:00'},
     {id:1,text:'<img src=x>',plan_day:'2026-12-31',plan_time:'08:00'},
     {id:3,text:'First',plan_day:'2027-01-01',plan_time:'09:00'},
     {id:4,text:'Today',plan_day:'2026-12-30'},
     {id:5,text:'Out of range',plan_day:'2027-01-07'},
     {id:6,text:'Bad date',plan_day:'2026-12-32'}
   ];
   const render=items=>w._patchTodayDOM(box,w._renderToday({date:'2026-12-30',upcoming_plans:items}));
   render(plans);
   const group=box.querySelector('[data-workspace-block="upcoming_plans"]');
   assert.ok(group);assert.equal(box.querySelector('.today-empty'),null);
   assert.deepEqual([...group.querySelectorAll('[data-today-plan-id]')].map(n=>Number(n.dataset.todayPlanId)),[4,1,3,2]);
   assert.match(group.textContent,/Сегодня · 30\.12\.2026 · без времени/);
   assert.match(group.textContent,/Завтра · 31\.12\.2026 · 08:00 МСК/);
   assert.equal(group.querySelector('img'),null);assert.match(group.textContent,/<img src=x>/);
   const second=group.querySelector('[data-today-plan-id="2"]');
   render(plans.filter(p=>p.id!==3));
   assert.equal(group.querySelector('[data-today-plan-id="2"]'),second);
   let opened=[];w.showTab=tab=>{w.currentTab=tab;};w.NPDayPlans={openDate:day=>{opened.push(day);return true;}};
   await w.openTodayPlanDay('2027-01-01');assert.deepEqual(opened,['2027-01-01']);
   await w.openTodayPlanDay('2026-12-32');assert.equal(opened.length,1);
   let release;w.showTab=tab=>new Promise(r=>{release=()=>{w.currentTab=tab;r();};});
   const pending=w.openTodayPlanDay('2027-01-01');w.Telegram.WebApp.initDataUnsafe.user.id=99;release();await pending;
   assert.equal(opened.length,1);
   render([]);assert.equal(box.querySelector('[data-workspace-block="upcoming_plans"]'),null);
 }finally{dom.window.close();}
});

test('Today renders each exact plan projection once with actions, keeps independent records and respects hidden blocks',()=>{
 const {dom,w}=setup();try{
   w.currentTab='today';
   const now=Date.parse('2026-12-25T18:00:00Z');w.Date.now=()=>now;
   const box=w.document.getElementById('today-list');
   w.escHtml=s=>String(s);w._todayHuman=x=>x;w._todayFxData=null;w._ratesLine=()=>'';w._noteAttachPreview=r=>r.attachments?.length?'attached':'';
   w._todayText=x=>x;w.NPRecords={sortTasks:x=>x.slice(),taskMeta:x=>'<span>deadline '+x.deadline_at+'</span>'};
   w.eval(section('function _patchTodayCardChildren(','async function loadToday()')+section('function _todayCardBody(','function _todayHuman('));
   const todos=[
     {id:1,text:'Same text',plan_day:'2026-12-26',plan_time:'10:00',attachments:[{id:1}],deadline_at:(now+3600000)/1000},
     {id:2,text:'Same text',priority:'high'},
     {id:3,text:'Late plan',plan_day:'2026-12-25',deadline_at:(now-1000)/1000},
     {id:4,text:'Unknown projection',plan_day:'2026-12-26'}
   ];
   const upcoming_plans=[
     {id:1,text:'Same text',plan_day:'2026-12-26',plan_time:'10:00'},
     {id:3,text:'Late plan',plan_day:'2026-12-25'},
     {id:5,text:'Same text',plan_day:'2026-12-26'},
     {id:4,text:'Different text',plan_day:'2026-12-26'}
   ];
   const reminders=[{id:1,text:'Same text',datetime_local:'2026-12-25 20:30'}];
   const before=JSON.stringify({todos,upcoming_plans,reminders});
   const render=()=>w._patchTodayDOM(box,w._renderToday({date:'2026-12-25',todos,upcoming_plans,reminders}));
   const block=id=>box.querySelector('[data-workspace-block="'+id+'"]');
   const visible=id=>[...block(id).querySelectorAll(':scope > .today-card:not([hidden])')];
   function prefs(hidden=[]){
     box.querySelectorAll('[data-workspace-block]').forEach(x=>x.hidden=hidden.includes(x.dataset.workspaceBlock));
     w.NPTodayTasks.reconcile(box);w.NPTodayTasks.apply(box,w._todayIdentity());
   }
   render();prefs();
   assert.equal(visible('upcoming_plans').length,3);assert.equal(visible('todos').length,2);assert.equal(visible('overdue').length,1);
   const canonical=visible('upcoming_plans').find(c=>c.dataset.todayPlanId==='1');
   assert.ok(canonical);assert.match(canonical.textContent,/attached/);assert.match(canonical.textContent,/Срок сегодня/);
   assert.equal(canonical.getAttribute('role'),null);
   const open=canonical.querySelector('.today-plan-open[role="button"][tabindex="0"]');
   assert.ok(open);assert.equal(open.querySelector('button'),null);
   const key=new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});
   open.addEventListener('keydown',w.Function('event',open.getAttribute('onkeydown')));
   let opens=0;canonical.addEventListener('click',()=>opens++);
   open.dispatchEvent(key);assert.equal(key.defaultPrevented,true);assert.equal(opens,1);
   open.click();assert.equal(opens,2);
   assert.match(canonical.querySelector('[title="Сделано"]').getAttribute('onclick'),/todayDoneTodo\(1\)/);
   assert.match(canonical.querySelector('[title="Изменить план"]').getAttribute('onclick'),/openTodayPlanEditor\(1,false\)/);
   assert.equal(visible('todos').some(c=>c.textContent.includes('Same text')),true);
   assert.equal(visible('reminders').length,1);assert.equal(visible('reminders')[0].dataset.todayUrgent,'late');
   assert.match(box.querySelector('.today-urgent-summary').textContent,/Просрочено: 2.*Срок сегодня: 1/);
   assert.equal(JSON.stringify({todos,upcoming_plans,reminders}),before);
   assert.equal(block('todos').querySelector('[data-today-task-filter="all"] span').textContent,'2');
   prefs(['upcoming_plans']);assert.equal(visible('todos').length,3);
   prefs(['overdue']);assert.ok(visible('upcoming_plans').find(c=>c.dataset.todayPlanId==='3'));
   prefs(['todos']);assert.equal(block('todos').hidden,true);assert.ok(visible('upcoming_plans').find(c=>c.dataset.todayPlanId==='1'));
   prefs();render();prefs();assert.equal(visible('upcoming_plans').find(c=>c.dataset.todayPlanId==='1'),canonical);
   assert.equal(visible('todos').length,2);
 }finally{dom.window.close();}
});

test('Today moves deadlines today first and preserves active reminders whose time passed',()=>{
 const {dom,w}=setup();try{
   const now=Date.parse('2026-12-25T18:00:00Z');w.Date.now=()=>now;
   const box=w.document.getElementById('today-list');
   w.escHtml=s=>String(s);w._todayHuman=x=>x;w._todayFxData=null;w._ratesLine=()=>'';w._noteAttachPreview=()=>'';
   w._todayText=x=>x;w.eval(section('function _todayCardBody(','function _todayHuman('));
   box.innerHTML=w._renderToday({date:'2026-12-25',todos:[
     {id:1,text:'Important',priority:'high'},
     {id:2,text:'Due tonight',deadline_at:Date.parse('2026-12-25T20:59:59Z')/1000},
     {id:3,text:'Due tomorrow',deadline_at:Date.parse('2026-12-25T21:00:00Z')/1000}],reminders:[
     {id:4,text:'Late reminder',datetime_local:'2026-12-25 20:30'},
     {id:5,text:'Active reminder',datetime_local:'2026-12-25 22:30'}]});
   const cards=box.querySelectorAll('[data-workspace-block="todos"]>.today-card');
   assert.match(cards[0].textContent,/Due tonight/);assert.equal(cards[0].dataset.todayUrgent,'today');
   assert.equal(cards[2].dataset.todayUrgent,undefined);
   const rem=box.querySelectorAll('[data-workspace-block="reminders"]>.today-card');
   assert.equal(rem.length,2);assert.equal(rem[0].dataset.todayUrgent,'late');assert.equal(rem[1].dataset.todayUrgent,undefined);
 }finally{dom.window.close();}
});

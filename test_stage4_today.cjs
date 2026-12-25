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

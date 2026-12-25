const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('miniapp.html', 'utf8');
const start = html.indexOf('var _qaItems = [];');
const source = html.slice(start, html.indexOf('</script>', start));
const first = 'Перенеси все просроченные задачи на завтра в 09:00';
const second = 'Напомни проверить задачи завтра в 10:00';
const change = {type:'todo',action:'deadline_at',value:1797141600,ids:[1,2],
  expected:[{id:1,revision:'a'.repeat(64)},{id:2,revision:'b'.repeat(64)}]};
function response(data, status=200) { return {ok:status<400,status,json:async()=>data}; }
function fixture(handler) {
  const elements = new Map(), requests=[], notices=[];
  for(const id of ['qadd-ov','qadd-in','qadd-qr','qadd-go','qadd-items','qadd-mic','qadd-assistant-plan','qadd-route-mode']) {
    const classes = new Set();
    elements.set(id,{id,value:'',innerHTML:'',textContent:'',disabled:false,readOnly:false,hidden:false,
      dataset:{},style:{},focus(){},replaceChildren(){this.innerHTML='';},
      classList:{add(x){classes.add(x);},remove(x){classes.delete(x);},contains(x){return classes.has(x);}}});
  }
  const w={document:{readyState:'loading',getElementById:id=>elements.get(id),addEventListener(){}},
    currentTab:'system',_focusField(){},_qrAny(){return false;},setTimeout(){},
    toast(message){notices.push(message);},confirm(){return true;},
    escHtml(value){return String(value).replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[x]);},
    fetch:async(url,options)=>{
      const body=options?.body?JSON.parse(options.body):null;requests.push({url,body});
      return handler(url,body);
    }};
  w.window=w;vm.createContext(w);vm.runInContext(source,w);
  const input=elements.get('qadd-in'), panel=elements.get('qadd-assistant-plan');
  return {w,requests,notices,input,panel,elements};
}
function preview(c=change){return {ok:true,direct:true,ai:false,items:[],
  answer:{title:'Предпросмотр',lines:['№1 <первая>','№2'],section:'mutation',count:2,bulk:true,change:structuredClone(c)}};}
function route(url,body) {
  if(url==='/api/assistant/plan')return response({ok:true,steps:[first,second]});
  if(url==='/api/quick_parse')return response(body.text===first?preview():
    {ok:true,ai:true,items:[{type:'reminder',text:'Проверить задачи',when:'2026-12-12T10:00',at_ts:1797069600}]});
  if(url==='/api/records/bulk')return response({ok:true,count:2});
  if(url==='/api/reminders')return response({ok:true,id:31});
  throw Error(url);
}
async function openPlan(s) {
  s.w.qaddOpen({autoVoice:false,assistant:true});s.input.value=first+'; '+second;
  await s.w.qaddGo();
}

test('planning is read-only; each bulk and creation step requires an independent confirmation',async()=>{
  const s=fixture(route);await openPlan(s);
  assert.deepEqual(s.requests.map(x=>x.url),['/api/assistant/plan']);
  assert.match(s.panel.innerHTML,/Проверить шаг/);assert.equal(s.input.readOnly,true);
  await s.w.qaddGo();assert.equal(s.requests.length,1);
  await s.w._qaPlanSelect(0);
  assert.equal(s.requests.at(-1).body.assistant_bulk,true);
  assert.equal(s.requests.length,2);
  assert.match(s.elements.get('qadd-items').innerHTML,/&lt;первая&gt;/);
  assert.match(s.elements.get('qadd-items').innerHTML,/Подтвердить изменение/);
  await s.w._qaApplyChange();
  assert.equal(s.requests.at(-1).url,'/api/records/bulk');
  assert.deepEqual(s.requests.at(-1).body,change);
  assert.match(s.panel.innerHTML,/1 из 2 подтверждено/);
  assert.equal(s.input.readOnly,true);
  await s.w._qaPlanSelect(0);assert.equal(s.requests.length,3);
  await s.w._qaPlanSelect(1);assert.equal(s.requests.length,4);
  assert.equal(s.requests.at(-1).url,'/api/quick_parse');
  await s.w.qaddGo();assert.equal(s.requests.at(-1).url,'/api/reminders');
  assert.match(s.panel.innerHTML,/2 из 2 подтверждено/);
  s.w._qaPlanEnd();assert.equal(s.input.readOnly,false);
});
test('editing a preview invalidates confirmation; malformed revisions are not sent',async()=>{
  const s=fixture(route);await openPlan(s);await s.w._qaPlanSelect(0);
  s.input.value='Другая команда';await s.w._qaApplyChange();assert.equal(s.requests.length,2);
  s.input.value=first;s.w._qaAnswer.change.expected=[{id:1,revision:'a'.repeat(64)},{id:1,revision:'a'.repeat(64)}];
  await s.w._qaApplyChange();assert.equal(s.requests.length,2);
});
test('skip, close and cancel do not apply or roll back anything',async()=>{
  const s=fixture(route);await openPlan(s);await s.w._qaPlanSelect(0);
  s.w.qaddClose();s.w.qaddOpen({autoVoice:false,assistant:true});
  await s.w._qaApplyChange();assert.equal(s.requests.length,2);
  s.w._qaPlanSkip();assert.match(s.panel.innerHTML,/Пропущен/);
  s.w._qaPlanEnd();assert.equal(s.requests.length,2);assert.equal(s.input.readOnly,false);
});
test('a conflict does not advance the plan or retry automatically',async()=>{
  const s=fixture((url,body)=>url==='/api/records/bulk'?response({ok:false,error:'Конфликт'},409):route(url,body));
  await openPlan(s);await s.w._qaPlanSelect(0);await s.w._qaApplyChange();
  assert.equal(s.requests.length,3);assert.match(s.panel.innerHTML,/0 из 2 подтверждено/);
  assert.equal(s.w._qaPlan.active,0);
  assert.ok(s.notices.some(x=>x.includes('разбери команду заново')));
});
test('ordinary QuickAdd keeps the old request and never calls the planning endpoint',async()=>{
  const s=fixture(()=>response({ok:true,ai:true,items:[{type:'note',text:'Текст'}]}));
  s.w.qaddOpen({autoVoice:false});s.input.value='Запиши текст';
  await s.w.qaddGo();assert.deepEqual(s.requests,[{url:'/api/quick_parse',
    body:{text:'Запиши текст',source:'text',recurrence_preview:true,assistant_queries:true}}]);
  assert.equal(s.panel.hidden,true);
});
test('provider ambiguity and network failure do not silently create a note in assistant mode',async()=>{
  const s=fixture((url)=>url==='/api/assistant/plan'?response({ok:true,steps:[first]}):
    response({ok:true,ai:false,items:[{type:'note',text:first,needs_review:true}]}));
  s.w.qaddOpen({autoVoice:false,assistant:true});s.input.value=first;
  await s.w.qaddGo();assert.equal(s.w._qaItems.length,0);
  assert.equal(s.input.value,first);
  const t=fixture(()=>{throw Error('offline');});
  t.w.qaddOpen({autoVoice:false,assistant:true});t.input.value=first;
  await t.w.qaddGo();assert.equal(t.w._qaItems.length,0);assert.equal(t.input.value,first);
});
test('read-only step is marked checked without a write',async()=>{
  const s=fixture((url)=>url==='/api/assistant/plan'?response({ok:true,steps:['Покажи задачи',second]}):
    response({ok:true,direct:true,answer:{title:'Задачи',lines:['Текст'],count:1,section:'todos'}}));
  s.w.qaddOpen({autoVoice:false,assistant:true});s.input.value='Покажи задачи; '+second;
  await s.w.qaddGo();await s.w._qaPlanSelect(0);s.w._qaPlanReadDone();
  assert.equal(s.requests.length,2);assert.match(s.panel.innerHTML,/1 из 2 подтверждено/);
});

test('plan from a different account is never executed or displayed',async()=>{
  const s=fixture(route);s.w.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
  await openPlan(s);await s.w._qaPlanSelect(0);
  s.w.Telegram={WebApp:{initDataUnsafe:{user:{id:222}}}};
  await s.w._qaApplyChange();
  assert.equal(s.requests.length,2);
  assert.equal(s.w._qaPlan,null);
  assert.equal(s.input.value,'');
  assert.equal(s.panel.hidden,true);
});
test('offline queued creation is not presented as confirmed by server',async()=>{
  const s=fixture((url,body)=>url==='/api/reminders'?response({ok:true,queued:true,id:null},202):route(url,body));
  await openPlan(s);await s.w._qaPlanSelect(0);await s.w._qaApplyChange();
  await s.w._qaPlanSelect(1);await s.w.qaddGo();
  assert.match(s.panel.innerHTML,/В очереди, сервер ещё не подтвердил/);
  assert.match(s.panel.innerHTML,/1 из 2 подтверждено/);
});

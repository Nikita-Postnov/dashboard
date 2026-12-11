const assert=require('node:assert/strict');
const fs=require('node:fs');
const test=require('node:test');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const start=html.indexOf('window._shAllRequests =');
const source=html.slice(start,html.indexOf('window.shPersonalReminders =',start));
const flush=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
function fixture(){
 const dom=new JSDOM('<!doctype html><body>',{url:'https://miniapp.test',runScripts:'outside-only'});
 const w=dom.window,requests=[],toasts=[];
 let fail=false,hold=null,error=null;
 w.AbortController=AbortController;w.toast=s=>toasts.push(s);
 w.fetch=async(url,opt)=>{
  requests.push({url,method:opt.method,body:JSON.parse(opt.body)});
  if(hold)await hold;
  if(fail)throw new w.TypeError('offline');
  return {ok:true,json:async()=>error?{ok:false,error}:{ok:true,recipients:3,changed:true}};
 };
 w.eval(source);
 const btn=text=>[...w.document.querySelectorAll('button')].find(b=>b.textContent===text);
 return {dom,w,requests,toasts,btn,setFail:v=>fail=v,setHold:v=>hold=v,setError:v=>error=v};
}
test('all reminders have a separate confirmation, no request on opening/cancelling and no backdrop dismissal',async()=>{
 assert.match(html,/button\('Отправить всем сейчас',function\(\)\{if\(!busy&&alive\(\)\)window\.shRemindAll\(listId\);\}\)/);
 assert.match(html,/onclick="shListSchedules\('/);
 const f=fixture();try{
  f.w.shRemindAll(12);assert.equal(f.requests.length,0);
  assert.equal(f.w.document.activeElement,f.btn('Отмена'));
  assert.match(f.w.document.body.textContent,/Мне тоже/);assert.match(f.w.document.body.textContent,/включёнными уведомлениями/);
  const sheet=f.w.document.getElementById('records-sheet');sheet.dispatchEvent(new f.w.MouseEvent('click',{bubbles:true}));
  assert.equal(f.w.document.getElementById('records-sheet'),sheet);
  f.btn('Отмена').click();assert.equal(f.w.document.getElementById('records-sheet'),null);assert.equal(f.requests.length,0);
 }finally{f.dom.window.close();}
});
test('confirmed request has only a nonce and a successful result reports queued recipients',async()=>{
 const f=fixture();try{
  f.w.shRemindAll(12);f.btn('Отправить всем').click();await flush();
  assert.equal(f.requests.length,1);assert.equal(f.requests[0].url,'/api/shared/12/remind-all');
  assert.equal(f.requests[0].method,'POST');assert.deepEqual(Object.keys(f.requests[0].body),['request_id']);
  assert.match(f.requests[0].body.request_id,/^[a-f0-9]{32}$/);
  assert.equal(f.w.document.getElementById('records-sheet'),null);assert.deepEqual(f.toasts,['Напоминание в очереди · получателей: 3']);
 }finally{f.dom.window.close();}
});
test('double click and reopening while sending share the same in-flight request',async()=>{
 const f=fixture();try{
  let release;f.setHold(new Promise(r=>release=r));f.w.shRemindAll(12);
  const send=f.btn('Отправить всем');send.click();send.click();f.btn('Отмена').click();
  assert.ok(f.w.document.getElementById('records-sheet'));
  f.w.shRemindAll(12);f.btn('Отправить всем').click();assert.equal(f.requests.length,1);
  release();await flush();assert.equal(f.requests.length,1);assert.equal(f.toasts.length,1);
 }finally{f.dom.window.close();}
});
test('failed send keeps its nonce when retried or reopened, but another list has another nonce',async()=>{
 const f=fixture();try{
  f.setFail(true);f.w.shRemindAll(12);f.btn('Отправить всем').click();await flush();
  assert.match(f.w.document.querySelector('[role=alert]').textContent,/Нет связи/);assert.deepEqual(f.toasts,[]);
  f.btn('Отмена').click();f.w.shRemindAll(12);f.btn('Отправить всем').click();await flush();
  assert.equal(f.requests[0].body.request_id,f.requests[1].body.request_id);
  f.w.shRemindAll(13);f.btn('Отправить всем').click();await flush();
  assert.notEqual(f.requests[0].body.request_id,f.requests[2].body.request_id);
  f.setFail(false);f.w.shRemindAll(12);f.btn('Отправить всем').click();await flush();
  assert.equal(f.requests[0].body.request_id,f.requests[3].body.request_id);
 }finally{f.dom.window.close();}
});
test('cooldown or access rejection stays readable in the dialog and never claims successful delivery',async()=>{
 const f=fixture();try{
  f.setError('Повторить через минуту');f.w.shRemindAll(12);f.btn('Отправить всем').click();await flush();
  assert.match(f.w.document.querySelector('[role=alert]').textContent,/минуту/);assert.deepEqual(f.toasts,[]);
  assert.equal(f.btn('Отправить всем').disabled,false);assert.equal(f.btn('Отмена').disabled,false);
 }finally{f.dom.window.close();}
});

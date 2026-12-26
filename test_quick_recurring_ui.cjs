const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const html = fs.readFileSync(path.join(__dirname,'miniapp.html'),'utf8');
const workspace = fs.readFileSync(path.join(__dirname,'miniapp_workspace.js'),'utf8');
const source = html.slice(html.indexOf('var _qaItems = [];'),html.indexOf('</script>',html.indexOf('var _qaItems = [];')));
const helper=workspace.slice(workspace.indexOf('window.NPQuickRecurring ='));
function fixture(withHelper=true, preview=null) {
  const elements=new Map();
  for(const id of ['qadd-ov','qadd-in','qadd-qr','qadd-go','qadd-items','qadd-mic']) {
    const classes=new Set();
    elements.set(id,{id,value:'',innerHTML:'',textContent:'',disabled:false,style:{},focus(){},classList:{add(x){classes.add(x)},remove(x){classes.delete(x)},contains(x){return classes.has(x)}}});
  }
  const calls=[];
  const context={document:{readyState:'loading',getElementById:id=>elements.get(id),addEventListener(){}},
    _focusField(){},setTimeout(){},currentTab:'system',_qrAny(){return false},toast(){},escHtml:v=>String(v),
    fetch:async(url,options)=>{const body=JSON.parse(options.body);calls.push({url,body});return {ok:true,json:async()=>url==='/api/quick_parse'?
      (preview || {ok:true,direct:true,ai:false,items:[{type:'reminder',text:'Записаться на обслуживание',when:null,at_ts:null,recurrence:{kind:'monthly',day:null,hhmm:null}}]}):url==='/api/quick_reminder_ts'?{ok:true,at_ts:1800000000}:{ok:true,id:1}}}};
  context.window=context;vm.createContext(context);vm.runInContext(source+(withHelper?'\n'+helper:''),context);
  context.qaddOpen({autoVoice:false});
  return {context,elements,calls};
}
test('exact recurring prompt previews a calendar repeat and cannot save until complete',async()=>{
  const {context:w,elements,calls}=fixture();
  elements.get('qadd-in').value='Напомни каждый месяц записаться на обслуживание';
  await w.qaddGo();
  assert.equal(calls[0].body.recurrence_preview,true);
  const html=elements.get('qadd-items').innerHTML;
  assert.match(html,/Ежемесячно/);assert.match(html,/Число месяца/);assert.match(html,/Время \(МСК\)/);
  assert.doesNotMatch(html,/datetime-local/);
  await w.qaddGo();assert.equal(calls.length,1);assert.equal(w._qaItems.length,1);
  w.NPQuickRecurring.set(0,'day','15');
  w.NPQuickRecurring.set(0,'hhmm','09:30');
  await w.qaddGo();
  assert.deepEqual(calls[1],{url:'/api/reminders/recurring',body:{text:'Записаться на обслуживание',kind:'monthly',hhmm:'09:30',quick_recurrence:true,day:15}});
  assert.equal(w._qaItems.length,0);
});
test('missing helper and attached files never downgrade a recurring reminder',async()=>{
  for(const withHelper of [false,true]) {
    const {context:w,elements,calls}=fixture(withHelper);
    elements.get('qadd-in').value='Напомни каждый месяц записаться';
    await w.qaddGo();
    w._qaItems[0].recurrence.day=15;w._qaItems[0].recurrence.hhmm='09:30';
    if(withHelper)w._qaItems[0].attachment_request_id='synthetic';
    await w.qaddGo();
    assert.equal(calls.length,1);assert.equal(w._qaItems.length,1);
  }
});

test('partial one-off date stays visible and save waits for explicit clock',async()=>{
  const {context:w,elements,calls}=fixture(true,{ok:true,direct:true,ai:false,items:[{type:'reminder',text:'Позвонить',when:null,at_ts:null,known_date:'2027-01-03',needs_review:true,schedule_only:true,review_reason:'Укажи время'}]});
  elements.get('qadd-in').value='Напомни завтра позвонить';
  await w.qaddGo();
  assert.match(elements.get('qadd-items').innerHTML,/type="date".*value="2027-01-03"/);
  assert.match(elements.get('qadd-items').innerHTML,/type="time"[^>]*value=""/);
  await w.qaddGo();
  assert.equal(calls.length,1);
  w._qaSetSchedule(0,'known_time','15:30');
  assert.equal(w._qaItems[0].when,'2027-01-03T15:30');
  await w.qaddGo();
  assert.deepEqual(calls.map(x=>x.url),['/api/quick_parse','/api/quick_reminder_ts','/api/reminders']);
  assert.equal(calls[2].body.datetime,'2027-01-03T15:30');
});
test('ambiguous intent must be checked before saving; edits reset confirmation',async()=>{
  const {context:w,elements,calls}=fixture(true,{ok:true,ai:true,items:[{type:'note',text:'Проверить',needs_review:true,review_reason:'Неясен тип'}]});
  elements.get('qadd-in').value='Проверить';
  await w.qaddGo();
  assert.match(elements.get('qadd-items').innerHTML,/Тип и текст проверены/);
  await w.qaddGo();assert.equal(calls.length,1);
  w._qaSet(0,'review_confirmed',true,1);
  w._qaSet(0,'text','Проверить отчёт',1);
  await w.qaddGo();assert.equal(calls.length,1);
  w._qaSet(0,'review_confirmed',true,1);
  await w.qaddGo();
  assert.equal(calls[1].url,'/api/notes');
});

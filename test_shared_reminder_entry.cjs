const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync('miniapp.html','utf8');
const start=html.indexOf('window._shScheduleRequests = Object.create(null);');
const end=html.indexOf('window.shPersonalReminders = function',start);
assert.ok(start>=0&&end>start);
const script=html.slice(start,end);
function fixture(){
  let current=null,resolve;
  const calls=[];
  function element(tag){
    return {tag,children:[],style:{},dataset:{},disabled:false,checked:false,
      value:'',textContent:'',append(...children){this.children.push(...children);},
      replaceChildren(...children){this.children=children;},
      setAttribute(){},addEventListener(){},focus(){},
      remove(){if(current===this)current=null;}};
  }
  const document={createElement:element,createTextNode:t=>t,
    getElementById:id=>id==='records-sheet'?current:null,
    body:{append(el){current=el;}}};
  const window={shPersonalReminders:id=>calls.push(['personal',id]),
    shRemindAll:id=>calls.push(['now',id])};
  const context={window,document,Option:function(text,value){this.text=text;this.value=value;},
    AbortController,setTimeout,clearTimeout,fetch:(url,options)=>{
      calls.push([options.method,url]);
      return new Promise(r=>{resolve=()=>r({ok:true,json:async()=>({ok:true,members:[],schedules:[]})});});
    }};
  vm.runInNewContext(script,context);
  window.shListSchedules(42);
  function find(text){
    function visit(el){if(!el||typeof el==='string')return null;
      if(el.tag==='button'&&el.textContent===text)return el;
      for(const child of el.children){const got=visit(child);if(got)return got;}
      return null;
    }
    return visit(current);
  }
  return {calls,find,resolve:async()=>{resolve();await new Promise(r=>setImmediate(r));},
    remove:()=>current.remove()};
}
test('shared list has one reminder entry and keeps direct reminder badge',()=>{
  const tools=html.slice(html.indexOf("html += '<div class=\"sh-tools\">'"),html.indexOf("_shPatchList(box, html, sameList);"));
  assert.match(tools,/shListSchedules\(' \+ d\.id \+ '\)">🔔 Напоминания/);
  assert.doesNotMatch(tools,/shPersonalReminders|shRemindAll/);
  assert.match(html,/data-sh-reminder-badge[^>]+shPersonalReminders/);
});
test('loading blocks shortcuts; afterward both open existing flows for same list without writing',async()=>{
  const f=fixture();
  const personal=f.find('Личное напоминание'),now=f.find('Отправить всем сейчас');
  assert.ok(personal&&now);
  assert.equal(personal.disabled,true);assert.equal(now.disabled,true);
  personal.onclick();now.onclick();
  assert.deepEqual(f.calls,[['GET','/api/shared/42/list-schedules']]);
  await f.resolve();
  assert.equal(personal.disabled,false);assert.equal(now.disabled,false);
  personal.onclick();now.onclick();
  assert.deepEqual(f.calls,[['GET','/api/shared/42/list-schedules'],['personal',42],['now',42]]);
});
test('stale schedule shortcuts cannot open another dialog',async()=>{
  const f=fixture();await f.resolve();
  const personal=f.find('Личное напоминание'),now=f.find('Отправить всем сейчас');
  f.remove();personal.onclick();now.onclick();
  assert.deepEqual(f.calls,[['GET','/api/shared/42/list-schedules']]);
});
test('existing schedule confirmation and help remain available',()=>{
  assert.match(script,/Подтвердить отправку по расписанию/);
  assert.match(script,/repeat_kind:repeat\.value,only_open:onlyOpen\.checked/);
  assert.match(script,/await request\('POST','',body\)/);
  assert.match(html,/id="shared-help" type="button"/);
  assert.match(html,/window\._npHelpTarget='shared';showTab\('help'\)/);
  assert.match(html,/button\('Личное напоминание'/);
  const reference=fs.readFileSync(__dirname+'/miniapp_reference.js','utf8');
  const guide=JSON.parse(reference.match(/const GUIDE = (\[[\s\S]*?\n\]);/)[1]);
  const article=guide.find(row=>row.id==='shared');
  const topic=article?.topics.find(topic=>topic.title==='Напоминания и уведомления');
  assert.match(topic?.steps||'',/«Напоминания».*личное.*«Отправить всем сейчас»/);
  assert.match(topic?.example||'',/Напомнить себе/);
});

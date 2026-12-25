const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'miniapp_today_shared_widget.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const response = (data, status = 200) => ({
  ok: status < 400, status, headers: {get() {return null;}}, json: async () => data,
});
const lists = [
  {id:1,title:'<Продукты>',members:[{name:'Я',me:true,status:'active'},{name:'Мама <img>',me:false,status:'active'}]},
  {id:2,title:'Дела',members:[{name:'Я',me:true,status:'active'},{name:'Анна',me:false,status:'active'}]},
  {id:3,title:'Подарки',members:[]},
];
const detail = (id=1,rev=3) => ({
  ok:true,id,rev,title:lists.find(list=>list.id===id)?.title,
  items:[{id:id*10,text:'<молоко> '+id,done:false}],
});
const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(handler, storage=new Map(), uid=111) {
  const elements = new Map(), calls=[], intervals=[], listeners={};
  for (const name of ['primary','title','items','select','open','remove','status','members','extra','add']) {
    elements.set('shared-widget-'+name,{
      innerHTML:'',value:'',disabled:false,textContent:'',hidden:false,_markup:null,
    });
  }
  const runtime = {
    currentTab:'today',_shOpen:null,_shRev:7,_shPicker:false,
    Telegram:{WebApp:{initDataUnsafe:{user:{id:uid}}}},
    document:{
      hidden:false,
      getElementById:id=>elements.get(id),
      addEventListener(name,fn){ (listeners[name] ||= []).push(fn); },
    },
    localStorage:{
      getItem:key=>storage.has(key)?storage.get(key):null,
      setItem:(key,value)=>storage.set(key,value),
    },
    escHtml:text=>String(text).replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c])),
    setInterval(fn,ms){intervals.push({fn,ms});return intervals.length;},
    showTab(tab){runtime.currentTab=tab;},
    fetch:async(url,options={})=>{
      calls.push({url,options});
      if(handler)return handler(url,options);
      return response(url==='/api/shared'?{ok:true,lists}:detail(Number(url.match(/\d+/)[0])));
    },
    _shPost:async(url,method,body)=>{calls.push({url,method,body});return{ok:true};},
  };
  runtime.window=runtime;
  vm.createContext(runtime);vm.runInContext(source,runtime);
  return {runtime,storage,calls,intervals,listeners,
    el:name=>elements.get('shared-widget-'+name),
    advance:async()=>{intervals[0].fn();await flush();},
    visible:async()=>{runtime.document.hidden=false;for(const fn of listeners.visibilitychange||[])fn();await flush();},
  };
}
async function add(f,id) {
  f.runtime.shWidgetSelect(String(id));
  f.runtime.shWidgetAdd();
  await flush();
}
function stored(f,uid=111) {return JSON.parse(f.storage.get('shared_widget_v2:'+uid));}

test('first visit migrates the existing list and displays the original card',async()=>{
  const store=new Map([['shared_widget_v1:111','2']]);
  const f=fixture(null,store);
  await f.runtime.loadSharedWidget(false);
  assert.deepEqual(stored(f),[2]);
  assert.equal(f.el('title').textContent,'Дела');
  assert.match(f.el('items').innerHTML,/&lt;молоко&gt; 2/);
  assert.match(f.el('status').textContent,/Осталось: 1 из 1/);
  assert.equal(f.intervals.length,1);
  assert.equal(f.intervals[0].ms,15000);
  assert.ok(f.calls.every(call=>call.options.cache==='no-store'));
});
test('fresh accounts default to first accessible list; no data stored in preferences',async()=>{
  const f=fixture();
  await f.runtime.loadSharedWidget(false);
  assert.deepEqual(stored(f),[1]);
  assert.ok(f.el('select').innerHTML.includes('Дела'));
  assert.ok(!f.el('select').innerHTML.includes('Выбрать общий список'));
  assert.equal(f.el('select').value,'1');
  assert.ok(!JSON.stringify([...f.storage.values()]).includes('молоко'));
});
test('add two lists, render their independent cards and preserve order',async()=>{
  const f=fixture();await f.runtime.loadSharedWidget(false);
  await add(f,2);await add(f,3);
  assert.deepEqual(stored(f),[1,2,3]);
  assert.equal(f.el('title').textContent,'Подарки');
  assert.match(f.el('extra').innerHTML,/Дела/);
  assert.match(f.el('extra').innerHTML,/Продукты/);
  assert.match(f.el('extra').innerHTML,/&lt;молоко&gt; 1/);
  assert.match(f.el('extra').innerHTML,/&lt;молоко&gt; 2/);
  assert.match(f.el('items').innerHTML,/&lt;молоко&gt; 3/);
  assert.match(f.el('extra').innerHTML,/shWidgetOpen\(2\)/);
  assert.equal(f.el('remove').disabled,false);
  assert.ok(!f.el('extra').innerHTML.includes('Мама <img>'));
  assert.equal(f.el('add').disabled,true);
});
test('removing a card only hides it on Today and never deletes shared lists',async()=>{
  const f=fixture();await f.runtime.loadSharedWidget(false);await add(f,2);
  const before=f.calls.length;
  f.runtime.shWidgetRemove(1);
  assert.deepEqual(stored(f),[2]);
  assert.equal(f.el('title').textContent,'Дела');
  assert.equal(f.calls.length,before);
  assert.equal(f.calls.filter(call=>call.options?.method==='DELETE').length,0);
  f.runtime.shWidgetRemove();
  assert.deepEqual(stored(f),[]);
  assert.equal(f.el('primary').hidden,false);
  assert.equal(f.el('title').textContent,'<Продукты>');
  assert.equal(f.el('remove').disabled,true);
  await f.runtime.loadSharedWidget(true);
  assert.deepEqual(stored(f),[]);
  assert.equal(f.el('add').disabled,false);
  assert.match(f.el('status').textContent,/Предпросмотр/);
});
test('empty manual pinning stays empty on reopening and accounts are isolated',async()=>{
  const storage=new Map();const f=fixture(null,storage);
  await f.runtime.loadSharedWidget(false);f.runtime.shWidgetRemove(1);
  const again=fixture(null,storage);await again.runtime.loadSharedWidget(false);
  assert.deepEqual(stored(again),[]);
  assert.equal(again.el('primary').hidden,false);
  assert.equal(again.el('select').value,'1');
  assert.equal(again.el('remove').disabled,true);
  const another=fixture(null,storage,222);await another.runtime.loadSharedWidget(false);
  assert.deepEqual(stored(another,222),[1]);
});
test('checkbox updates the intended list and prevents duplicate submission',async()=>{
  const f=fixture();await f.runtime.loadSharedWidget(false);await add(f,2);
  let complete;
  f.runtime._shOpen=2;
  f.runtime._shPost=async(url,method,body)=>{
    f.calls.push({url,method,body});
    return new Promise(resolve=>{complete=resolve;});
  };
  const first=f.runtime.shWidgetDone(20,true,2);
  await f.runtime.shWidgetDone(20,true,2);
  assert.equal(f.calls.filter(call=>call.method==='PATCH').length,1);
  assert.equal(f.calls.find(call=>call.method==='PATCH').url,'/api/shared/items/20');
  assert.match(f.el('items').innerHTML,/disabled/);
  complete({ok:true,changed:false});await first;
  assert.equal(f.runtime._shRev,-1);
  assert.ok(!f.el('items').innerHTML.includes('disabled'));
});
test('15s polling detects external changes in all pinned lists',async()=>{
  let rev=0;
  const f=fixture(url=>{
    if(url==='/api/shared')return response({ok:true,lists});
    const id=Number(url.match(/\d+/)[0]);
    return response({...detail(id,++rev),items:[{id:id*10,text:'Изменено '+id,done:rev>2}]});
  });
  await f.runtime.loadSharedWidget(false);await add(f,2);
  const before=f.calls.length;
  await f.advance();
  assert.equal(f.calls.length,before+3);
  assert.ok(f.calls.some(call=>call.url.startsWith('/api/shared/2?rev=')));
  assert.match(f.el('items').innerHTML,/Изменено 2/);
});
test('polling pauses on other tabs and hidden documents; visibility restores updates',async()=>{
  const f=fixture();await f.runtime.loadSharedWidget(false);
  const before=f.calls.length;
  f.runtime.currentTab='shared';await f.advance();assert.equal(f.calls.length,before);
  f.runtime.currentTab='today';f.runtime.document.hidden=true;
  await f.advance();assert.equal(f.calls.length,before);
  await f.visible();assert.equal(f.calls.length,before+2);
});
test('deletion or permission revoke of one list retains other cards',async()=>{
  let revoked=false;
  const f=fixture(url=>{
    if(url==='/api/shared')return response({ok:true,lists});
    const id=Number(url.match(/\d+/)[0]);
    if(revoked&&id===1)return response({ok:false,error:'revoked'},403);
    return response(detail(id));
  });
  await f.runtime.loadSharedWidget(false);await add(f,2);
  revoked=true;await f.runtime.loadSharedWidget(true);
  assert.deepEqual(stored(f),[2]);
  assert.equal(f.el('title').textContent,'Дела');
  assert.match(f.el('items').innerHTML,/&lt;молоко&gt; 2/);
});
test('network and expired authentication preserve previously loaded cards',async()=>{
  let unavailable=false,expired=false;
  const f=fixture(url=>{
    if(unavailable)throw new Error('offline');
    if(expired) {
      const r=response({ok:false},403);
      r.headers.get=name=>name==='X-NPCore-Auth'?'reopen':null;
      return r;
    }
    return response(url==='/api/shared'?{ok:true,lists}:detail(Number(url.match(/\d+/)[0])));
  });
  await f.runtime.loadSharedWidget(false);await add(f,2);
  const original=f.el('extra').innerHTML;
  unavailable=true;await f.runtime.loadSharedWidget(true);
  assert.equal(f.el('extra').innerHTML,original);
  assert.match(f.el('status').textContent,/Нет связи/);
  unavailable=false;expired=true;await f.runtime.loadSharedWidget(true);
  assert.equal(f.el('extra').innerHTML,original);
  assert.match(f.el('status').textContent,/Обновить вход/);
  assert.deepEqual(stored(f),[1,2]);
});
test('stale response from removed list cannot override a new selection',async()=>{
  const releases=[];
  const f=fixture(url=>{
    if(url==='/api/shared')return response({ok:true,lists});
    if(url==='/api/shared/1')return new Promise(done=>{releases.push(done);});
    return response(detail(2));
  });
  const pending=f.runtime.loadSharedWidget(false);await flush();
  f.runtime.shWidgetSelect('2');await flush();
  f.runtime.shWidgetRemove(1);
  releases.forEach(done=>done(response(detail(1))));
  await pending;await flush();
  assert.deepEqual(stored(f),[]);
  assert.equal(f.el('title').textContent,'Дела');
  assert.match(f.el('items').innerHTML,/молоко&gt; 2/);
  assert.doesNotMatch(f.el('items').innerHTML,/молоко&gt; 1/);
});
test('open jumps to specific shared list and local add uses only allowed list IDs',async()=>{
  const f=fixture();await f.runtime.loadSharedWidget(false);
  f.runtime.shWidgetSelect('9999');f.runtime.shWidgetAdd();
  assert.deepEqual(stored(f),[1]);
  await add(f,2);f.runtime.shWidgetOpen(2);
  assert.equal(f.runtime._shOpen,2);
  assert.equal(f.runtime.currentTab,'shared');
});
test('markup, source routing and Today integration are present',()=>{
  assert.match(html,/id="shared-widget-primary"/);
  assert.match(html,/id="shared-widget-extra"/);
  assert.match(html,/id="shared-widget-add"/);
  assert.match(html,/miniapp\/today-shared-widget\.js/);
  assert.match(html,/_sw\.style\.display = tab === 'today' \? '' : 'none'/);
});

test('Today starts the shared widget even before the list exists', async () => {
  const match = html.match(/async function loadToday\(\) \{[\s\S]*?\n\}/);
  assert.ok(match, 'loadToday function missing');
  const events = [];
  await vm.runInNewContext(match[0] + '\nloadToday()', {
    _todayLoadSequence: 0,
    _todayIdentity: () => 'fixture',
    _todaySharedWidgetBoot: () => events.push('boot'),
    document: {getElementById(id) { events.push(id); return null; }},
  }, {timeout: 1000});
  assert.deepEqual(events, ['boot', 'today-list']);
});

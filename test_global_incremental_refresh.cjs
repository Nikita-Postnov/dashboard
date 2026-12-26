const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const finance=fs.readFileSync(__dirname+'/miniapp_finance.js','utf8');
function section(source, start, end){
  const a=source.indexOf(start), b=source.indexOf(end,a+start.length);
  assert.ok(a>=0&&b>a,start);return source.slice(a,b);
}
const helper=section(html,'function _npPatchList(host, html) {','\nfunction _shopPatchDOM(');
const esc=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
test('incremental list keeps exact rows, input focus, selection, and does not move retained siblings on deletion',()=>{
  const dom=new JSDOM('<div id="host"></div>',{url:'https://test.local'});
  try{
    const doc=dom.window.document, host=doc.getElementById('host');
    const render=new Function(helper+'\nreturn _npPatchList;')();
    const form='<div><input id="draft"></div>';
    render(host,form+'<div id="a">A</div><div id="b">B</div><div id="c">C</div>');
    const input=doc.getElementById('draft'), b=doc.getElementById('b'), c=doc.getElementById('c');
    input.value='черновик';input.focus();input.setSelectionRange(2,4);
    let moves=0;const insert=host.insertBefore.bind(host);host.insertBefore=(node,before)=>{if(node===b||node===c)moves++;return insert(node,before);};
    render(host,form+'<div id="b">B</div><div id="c">C</div><div id="d">D</div>');
    assert.equal(doc.getElementById('draft'),input);
    assert.equal(doc.activeElement,input);assert.equal(input.value,'черновик');assert.equal(input.selectionStart,2);
    assert.equal(doc.getElementById('b'),b);assert.equal(doc.getElementById('c'),c);assert.equal(moves,0);
    render(host,form+'<div id="b">B updated</div><div id="c">C</div>');
    assert.notEqual(doc.getElementById('b'),b);assert.equal(doc.getElementById('c'),c);
  }finally{dom.window.close();}
});
test('template groups keep disclosure and unaffected nested cards when counts change',()=>{
  const dom=new JSDOM('<div id="host"></div>');
  try{
    const doc=dom.window.document,host=doc.getElementById('host'),render=new Function(helper+'\nreturn _npPatchList;')();
    const markup=(n,body)=>'<details data-np-key="templates" data-np-group><summary>'+n+'</summary><div data-np-key="items" data-np-group>'+body+'</div></details>';
    render(host,markup(2,'<div id="one">A</div><div id="two">B</div>'));
    const details=host.firstElementChild, one=doc.getElementById('one'), two=doc.getElementById('two');
    details.open=true;
    render(host,markup(3,'<div id="one">A</div><div id="two">B revised</div><div id="three">C</div>'));
    assert.equal(host.firstElementChild,details);assert.equal(details.open,true);
    assert.equal(doc.getElementById('one'),one);assert.notEqual(doc.getElementById('two'),two);
    assert.equal(details.querySelector('summary').textContent,'3');
  }finally{dom.window.close();}
});
test('local form state is retained when server markup did not change',()=>{
  const dom=new JSDOM('<div id="host"></div>');
  try{
    const doc=dom.window.document,host=doc.getElementById('host'),render=new Function(helper+'\nreturn _npPatchList;')();
    const form='<div data-np-key="form" data-np-local><input id="url"><div id="options" hidden></div></div>';
    render(host,form+'<div id="row">1</div>');
    const input=doc.getElementById('url');input.value='https://example.test';input.focus();
    doc.getElementById('options').hidden=false;
    render(host,form+'<div id="row">2</div>');
    assert.equal(doc.getElementById('url'),input);assert.equal(doc.activeElement,input);
    assert.equal(doc.getElementById('options').hidden,false);
  }finally{dom.window.close();}
});
test('subscriptions update the changed card without remounting another card or quick input',()=>{
  const dom=new JSDOM('<div id="host"></div><span id="subs-count"></span>');
  try{
    const doc=dom.window.document,host=doc.getElementById('host');
    const source=section(html,'function _subsRender(box, d) {','\nwindow.subsToggle');
    const render=new Function('document','escHtml','_subsOpen',helper+source+'\nreturn _subsRender;')(doc,esc,null);
    const one={id:1,name:'A',status:'active',days_left:4,remind_before:1,amount_label:'100',next_label:'next',period_label:'month'};
    const two={...one,id:2,name:'B'};
    render(host,{items:[one,two],active:2});
    const second=doc.getElementById('subs-2'),input=doc.getElementById('subs-quick-in');
    input.value='draft';input.focus();
    render(host,{items:[{...one,status:'paused'},two],active:1});
    assert.equal(doc.getElementById('subs-2'),second);assert.equal(doc.getElementById('subs-quick-in'),input);assert.equal(input.value,'draft');
    assert.ok(doc.getElementById('subs-1').classList.contains('paused'));
  }finally{dom.window.close();}
});
test('expenses reconcile one transaction inside its day and preserve other transactions',()=>{
  const dom=new JSDOM('<div id="host"></div>');
  try{
    const doc=dom.window.document,host=doc.getElementById('host');
    const source=section(finance,'function _expRender(box, d) {','\nwindow.expMonth');
    const render=new Function('escHtml','_expCat','_personalLocal',helper+source+'\nreturn _expRender;')(esc,null,{getItem:()=>null});
    const one={id:1,emoji:'x',note:'A',amount:100,amount_label:'100',category:'other'},two={...one,id:2,note:'B'};
    const payload={days:[{label:'Сегодня',total_label:'200',items:[one,two]}],categories:[],count:2,month_label:'Декабрь',total_label:'200'};
    render(host,payload);
    const day=host.querySelector('.exp-day'), second=host.querySelector('[data-np-key="expense:2"]'), input=doc.getElementById('exp-in');
    input.value='draft';input.focus();
    render(host,{...payload,total_label:'250',days:[{label:'Сегодня',total_label:'250',items:[{...one,amount_label:'150'},two]}]});
    assert.equal(host.querySelector('.exp-day'),day);assert.equal(host.querySelector('[data-np-key="expense:2"]'),second);
    assert.equal(doc.getElementById('exp-in'),input);assert.equal(input.value,'draft');
    assert.match(host.querySelector('[data-np-key="expense:1"]').textContent,/150/);
  }finally{dom.window.close();}
});
test('colleague refresh preserves search, untouched cards and binds selection to fresh data',async()=>{
  const dom=new JSDOM('<div id="colleagues-list"></div><span id="colleagues-count"></span>',{url:'https://test.local',runScripts:'outside-only'});
  try{
    const w=dom.window,doc=w.document;let items=[{id:1,version:1,name:'А'},{id:2,version:1,name:'Б'}];
    w.toast=()=>{};w.confirm=()=>true;w.fetch=async()=>({ok:true,status:200,json:async()=>({ok:true,items})});
    w.eval(section(html,'// Manually maintained, private colleague contacts.','// ─────── SHARED v1:'));
    await w.loadColleagues();
    const get=id=>doc.getElementById(id), search=get('colleagues-search'), card1=get('colleague-1'),card2=get('colleague-2');
    search.focus();search.value='Б';search.dispatchEvent(new w.Event('input'));
    items=[{...items[0],name:'А изменён',version:2},items[1]];
    await w.loadColleagues();
    assert.equal(get('colleagues-search'),search);assert.equal(doc.activeElement,search);assert.equal(search.value,'Б');
    assert.equal(get('colleague-2'),card2);assert.notEqual(get('colleague-1'),card1);
    search.value='';search.dispatchEvent(new w.Event('input'));
    const choose=[...doc.querySelectorAll('button')].find(x=>x.textContent==='Выбрать');choose.click();
    card2.querySelector('input').click();
    assert.match(get('colleague-bulk-actions').textContent,/Выбрано: 1/);
  }finally{dom.window.close();}
});
test('remaining previously whole-list renderers explicitly use the incremental helper',()=>{
  for(const [src,start,end] of [
    [html,'async function loadReminders() {','\nfunction _localNowDatetime('],
    [fs.readFileSync(__dirname+'/miniapp_watch.js','utf8'),'function _wtRender(box, d) {','\nfunction wtUrlChanged('],
    [fs.readFileSync(__dirname+'/miniapp_words.js','utf8'),'function _wdRender() {','\nwindow.wdToggle'],
    [finance,'function _mtrRender(box, d) {','\nfunction _mtrCard(']
  ]) assert.match(section(src,start,end),/_npPatchList\(/,start);
  assert.match(section(html,'function renderBirthdays() {','\nfunction openBdayModal('),/_bdayPatch\(/);
  assert.match(section(html,'function _bdayPatch(el, html) {','\nfunction renderBirthdays() {'),/_npPatchList\(/);
});

test('shared detail never detaches a retained input or an unchanged nested item during a refresh',()=>{
  const dom=new JSDOM('<div id="shared-list"></div>',{runScripts:'outside-only'});
  try{
    const w=dom.window,doc=w.document,host=doc.getElementById('shared-list');
    w.eval(section(html,'function _shPatchList(box, html, sameList) {','\nfunction _shRenderList('));
    const markup=text=>'<div class="sh-head">Список</div><div class="sh-add"><input id="sh-add-in"></div><section class="sh-item-group" data-np-key="group-open:1"><div class="sh-shop-entry"><span data-sh-image-item="1">'+text+'</span></div><div class="sh-shop-entry"><span data-sh-image-item="2">B</span></div></section>';
    w._shPatchList(host,markup('A'),false);
    const input=doc.getElementById('sh-add-in'),form=input.parentElement,group=host.querySelector('section'),second=host.querySelector('[data-sh-image-item="2"]').parentElement;
    input.focus();input.value='draft';
    const observer=new w.MutationObserver(()=>{});observer.observe(host,{childList:true,subtree:true});
    w._shPatchList(host,markup('A revised'),true);
    const removed=observer.takeRecords().flatMap(record=>Array.from(record.removedNodes));observer.disconnect();
    assert.equal(doc.activeElement,input);assert.equal(input.value,'draft');assert.equal(host.querySelector('section'),group);
    assert.ok(!removed.some(node=>node===form||node===group||node===second));
  }finally{dom.window.close();}
});
test('Today retains the existing section and untouched neighboring record without disconnecting either',()=>{
  const dom=new JSDOM('<div id="today-list"></div>',{runScripts:'outside-only'});
  try{
    const w=dom.window,doc=w.document,host=doc.getElementById('today-list');
    w.eval(section(html,'function _patchTodayCardChildren(','async function loadToday()'));
    const markup=text=>'<div data-workspace-block="todos"><div class="today-card" onclick="showTab(1)">'+text+'</div><div class="today-card" onclick="showTab(2)">B</div></div>';
    w._patchTodayDOM(host,markup('A'));
    const sectionNode=host.firstElementChild,second=sectionNode.children[1];
    const observer=new w.MutationObserver(()=>{});observer.observe(host,{childList:true,subtree:true});
    w._patchTodayDOM(host,markup('A revised'));
    const removed=observer.takeRecords().flatMap(record=>Array.from(record.removedNodes));observer.disconnect();
    assert.equal(host.firstElementChild,sectionNode);assert.equal(sectionNode.children[1],second);
    assert.ok(!removed.includes(sectionNode));assert.ok(!removed.includes(second));
  }finally{dom.window.close();}
});

test('task completion preserves neighboring cards even when move availability and group count change',()=>{
 const dom=new JSDOM('<div id="host"></div>',{runScripts:'outside-only'});
 try{
  const w=dom.window,doc=w.document,host=doc.getElementById('host');
  w.eval(section(html,'function _patchTodosDOM(container, html) {','\nasync function loadTodos()'));
  const card=(id,disabled=false,done=false)=>'<div id="todo-'+id+'" class="card"><button class="todo-move"'+(disabled?' disabled':'')+' onclick="moveTask()">↓</button><span>'+ (done?'done':'open')+'</span></div>';
  const header=n=>'<div class="todo-group-hd">Tasks '+n+'</div>';
  w._patchTodosDOM(host,header(3)+card(3)+card(2)+card(1,true));
  const two=doc.getElementById('todo-2'),three=doc.getElementById('todo-3'),button=two.querySelector('button');
  const observer=new w.MutationObserver(()=>{});observer.observe(host,{childList:true,subtree:true});
  w._patchTodosDOM(host,header(2)+card(3)+card(2,true)+header(1)+card(1,true,true));
  const removed=observer.takeRecords().flatMap(record=>Array.from(record.removedNodes));observer.disconnect();
  assert.equal(doc.getElementById('todo-2'),two);assert.equal(doc.getElementById('todo-3'),three);
  assert.equal(two.querySelector('button'),button);assert.equal(button.disabled,true);
  assert.ok(!removed.includes(two)&&!removed.includes(three));
 }finally{dom.window.close();}
});
test('notes retain other cards when an obsolete header and first note are replaced',()=>{
 const dom=new JSDOM('<div id="host"></div>',{runScripts:'outside-only'});
 try{
  const w=dom.window,doc=w.document,host=doc.getElementById('host');
  w.eval(section(html,'function _patchNotesDOM(container, html) {','\nfunction renderNotes()'));
  const card=(id,text)=>'<div class="card" id="note-'+id+'">'+text+'</div>';
  w._patchNotesDOM(host,'<div class="note-grp">Tag (3)</div>'+card(1,'A')+card(2,'B')+card(3,'C'));
  const two=doc.getElementById('note-2'),three=doc.getElementById('note-3');
  const observer=new w.MutationObserver(()=>{});observer.observe(host,{childList:true,subtree:true});
  w._patchNotesDOM(host,'<div class="note-grp">New tag (3)</div>'+card(1,'Edited')+card(2,'B')+card(3,'C'));
  const removed=observer.takeRecords().flatMap(record=>Array.from(record.removedNodes));observer.disconnect();
  assert.equal(doc.getElementById('note-2'),two);assert.equal(doc.getElementById('note-3'),three);
  assert.ok(!removed.includes(two)&&!removed.includes(three));
 }finally{dom.window.close();}
});

test('a background refresh cancels any pending older scroll restoration',async()=>{
 const dom=new JSDOM('<div id="shop-list"></div><div id="notes-list"></div>',{runScripts:'outside-only',pretendToBeVisual:true});
 try{
  const w=dom.window,doc=w.document,host=doc.getElementById('shop-list'),frames=[],jumps=[];
  let y=0,refreshing=false;
  Object.defineProperty(w,'scrollY',{get:()=>y});
  w.scrollTo=(x,next)=>{jumps.push(next);y=next;};
  w.requestAnimationFrame=fn=>{frames.push(fn);return frames.length;};
  w.NPWorkspace={isRefreshing:()=>refreshing};
  doc.body.dataset.npView='shop';
  w.eval(section(html,'function _keepScroll(containerId) {','\nfunction _renderRemTplBtn()'));
  w._keepScroll('shop-list');host.append(doc.createElement('span'));
  await Promise.resolve();
  assert.equal(frames.length,1,'first render schedules restoration');
  y=240;
  const syncStart=()=>{
    w._npActiveScrollCleanup?.();
    refreshing=true;
  };
  syncStart();frames.shift()();
  refreshing=false;
  w._keepScroll('notes-list');
  doc.getElementById('notes-list').append(doc.createElement('span'));
  await Promise.resolve();
  assert.equal(frames.length,0,'hidden preload never schedules active scroll restoration');
  assert.deepEqual(jumps,[]);assert.equal(y,240);
 }finally{dom.window.close();}
});

test('Today retains mounted cards while preceding counters and weather summary change',()=>{
 const dom=new JSDOM('<div id="today-list"></div>',{runScripts:'outside-only'});
 try{
  const w=dom.window,doc=w.document,host=doc.getElementById('today-list');
  w.eval(section(html,'function _patchTodayCardChildren(','async function loadToday()'));
  const markup=n=>'<div class="today-head">Day</div><div class="today-sum">Count '+n+'</div><div data-workspace-block="weather">Weather</div><div data-workspace-block="weather" data-today-rates-card>Rates</div><div data-workspace-block="todos"><div class="today-card" onclick="showTab(1)">A</div></div>';
  w._patchTodayDOM(host,markup(1));const sectionNode=host.querySelector('[data-workspace-block="todos"]'),card=sectionNode.firstElementChild,weather=host.querySelector('[data-workspace-block="weather"]:not([data-today-rates-card])'),rates=host.querySelector('[data-today-rates-card]');
  const observer=new w.MutationObserver(()=>{});observer.observe(host,{childList:true,subtree:true});
  w._patchTodayDOM(host,markup(2));const removed=observer.takeRecords().flatMap(r=>Array.from(r.removedNodes));observer.disconnect();
  assert.equal(host.querySelector('[data-workspace-block="todos"]'),sectionNode);
  assert.equal(sectionNode.firstElementChild,card);
  assert.equal(host.querySelector('[data-today-rates-card]'),rates);
  assert.equal(host.querySelector('[data-workspace-block="weather"]:not([data-today-rates-card])'),weather);
  assert.ok(!removed.some(n=>[sectionNode,card,weather,rates].includes(n)));
 }finally{dom.window.close();}
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync(__dirname + '/miniapp.html','utf8');
const workspace = fs.readFileSync(__dirname + '/miniapp_workspace.js','utf8');
const diag = fs.readFileSync(__dirname + '/miniapp_resilience.js','utf8');
function isolate(source,start,end) {
  const a=source.indexOf(start);
  const b=source.indexOf(end,a+start.length);
  assert.ok(a>=0&&b>a,'source section present: '+start);
  return source.slice(a,b);
}
function env(body='<div id="map-info"></div><div id="map-panel"></div>') {
  const dom = new JSDOM('<!doctype html><html><body>'+body+'</body></html>',{
    url:'https://npcore.example/miniapp',runScripts:'outside-only'
  });
  dom.window.Telegram={WebApp:{initDataUnsafe:{user:{id:101}}}};
  return dom;
}
const navCode=isolate(html,'function _npViewStorageKey()','function showTab(tab, focusId) {');
test('last tab and scroll are stored only under the current Telegram user',()=>{
  const dom=env(),w=dom.window;
  try{
    w.eval('let currentTab="notes";\n'+navCode);
    w._npSaveView(false);
    assert.deepEqual(JSON.parse(w.localStorage.getItem('npcore-view-v1:101')).tab,'notes');
    assert.equal(w._npReadView().tab,'notes');
    w.Telegram.WebApp.initDataUnsafe.user.id=102;
    assert.equal(w._npReadView(),null);
    w._npSaveView(true);
    assert.equal(JSON.parse(w.localStorage.getItem('npcore-view-v1:102')).tab,'notes');
    w.Telegram.WebApp.initDataUnsafe.user.id=101;
    assert.equal(w._npReadView().tab,'notes');
  }finally{dom.window.close();}
});
test('corrupt and old navigation state is ignored and update-session restore keeps precedence',()=>{
  const dom=env(),w=dom.window;
  try{
    w.eval('let currentTab="today";\n'+navCode);
    w.localStorage.setItem('npcore-view-v1:101','{');
    assert.equal(w._npReadView(),null);
    w.localStorage.setItem('npcore-view-v1:101',JSON.stringify({tab:'notes',y:10,at:Date.now()-8*86400000}));
    assert.equal(w._npReadView(),null);
    w.localStorage.setItem('npcore-view-v1:101',JSON.stringify({tab:'notes";alert(1)',at:Date.now()}));
    assert.equal(w._npReadView(),null);
    assert.match(html,/if \(window\._appUpdRestore &&/);
    assert.match(html,/NPBackNavigation\?\.setInitialTab\('today'\)/);
    assert.match(html,/showTab\('today'\)/);
    assert.doesNotMatch(html,/var _npView = _npReadView\(\)/);
  }finally{dom.window.close();}
});
const bootMemesBranch=isolate(html,"  else if (tab === 'memes') {","  else if (tab === 'todos')");
test('restored Memes tab initializes safely after deferred scripts, without reopening a left tab',()=>{
  for(const stillOnMemes of [true,false]){
    const dom=env(),w=dom.window;
    try{
      Object.defineProperty(w.document,'readyState',{configurable:true,value:'loading'});
      w.eval('var currentTab="memes";var tab="memes";var recordLoad;\nif(false){}\n'+bootMemesBranch);
      let calls=0;
      w.loadMemes=()=>{calls++;};
      if(!stillOnMemes)w.currentTab='notes';
      w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
      assert.equal(calls,stillOnMemes?1:0);
    }finally{w.close();}
  }
});
test('safe parallel data reads are deduplicated and maps have per-user offline cache',()=>{
  assert.match(workspace,/COALESCED_READS = new Set\(\[/);
  for(const p of ['/api/todos','/api/notes','/api/reminders','/api/shop','/api/map/places','/api/today','/api/shared']){
    assert.ok(workspace.includes("'"+p+"'"));
  }
  assert.match(workspace,/pendingReads\.set\(name,item\)/);
  assert.match(workspace,/pendingReads\.delete\(name\)/);
  assert.match(workspace,/const data=await item\.request/);
  assert.match(workspace,/if\(item\.generation!==readGeneration\)return W\.readJson\(input,options,onCached\)/);
  assert.match(workspace,/return structuredClone\(data\)/);
  assert.match(workspace,/callbacks\.forEach\(callback/);
  assert.match(workspace,/read-cache/);
});
const mapCode=isolate(html,'async function _placesLoad()','// НП: Изменяем только название');
test('offline map places display an explicit cached-state warning and preserve labels as text',async()=>{
  const dom=env(),w=dom.window;
  try{
    w.NPWorkspace={readJson:async(_url,_opt,onCached)=>{
      onCached(Date.now()-20000);
      return {items:[{name:'Дом <script>alert(1)</script>',lat:55,lon:37}]};
    }};
    w.eval('var _mapPts=[]; var _map=null;function _mapAdd(){};\n'+mapCode);
    await w._placesLoad();
    const box=w.document.getElementById('map-saved');
    assert.match(box.textContent,/Нет связи · сохранённые места/);
    assert.match(box.textContent,/Дом <script>alert\(1\)<\/script>/);
    assert.equal(box.querySelector('script'),null);
    assert.equal(box.querySelectorAll('button').length,4);
  }finally{dom.window.close();}
});
const mapSave=isolate(html,'window.mapSave = async function (i) {','window.mapSearch = async function');
test('map save never claims success for a rejected API response',async()=>{
  const dom=env('<div id="map-info"></div><input id="map-q" value="Работа">'),w=dom.window;
  try{
    w.eval('var _mapPts=[{lat:55,lon:37,label:"До"}];var _mapPaintPts=()=>{};var _placesLoad=async()=>{};\n'+mapSave);
    w.fetch=async()=>({ok:true,json:async()=>({ok:false,error:'Имя занято'})});
    await w.mapSave(0);
    assert.equal(w._mapPts[0].label,'До');
    assert.match(w.document.getElementById('map-info').textContent,/Имя занято/);
  }finally{dom.window.close();}
});
const retryCode=isolate(html,'async function _npSaveNotificationSettings(url, value) {','window.saveNotificationCenter = saveNotificationCenter;');
test('notification settings retry idempotent 503 once, never send a test notification',async()=>{
  const dom=env(),w=dom.window;
  try{
    const queue=[];
    w.setTimeout=fn=>{fn();return 1;};
    w.eval(retryCode);
    let attempts=0;
    w.fetch=async(url)=>{
      queue.push(url);attempts++;
      return attempts===1
        ? {ok:false,status:503,json:async()=>({})}
        : {ok:true,status:200,json:async()=>({ok:true})};
    };
    const result=await w._npSaveNotificationSettings('/api/notification_center',{digest_enabled:true});
    assert.equal(result.ok,true);
    assert.deepEqual(queue,['/api/notification_center','/api/notification_center']);
    assert.match(html,/window\.sendNotificationTest = sendNotificationTest/);
  }finally{dom.window.close();}
});
test('notification settings load refuses a late response after leaving its tab',async()=>{
  const dom=env('<section id="notify-time-box"></section><div id="ns-status"></div>'),w=dom.window;
  try{
    const source=isolate(html,'var _npNotificationLoadSequence = 0;','window.saveNotificationCenter = saveNotificationCenter;');
    w.eval('function _nsSetStatus(t){document.getElementById("ns-status").textContent=t;}\n'+source);
    const waiting=[];
    w.fetch=()=>new Promise(r=>{waiting.push(r);});
    const p=w.loadNotificationCenter();
    w.document.getElementById('notify-time-box').style.display='none';
    assert.equal(waiting.length,2);
    for (const resolve of waiting) resolve({
      ok:true,json:async()=>({ok:true,preferences:{},quiet:{}})
    });
    await p;
    assert.equal(w.document.getElementById('ns-digest-on'),null);
  }finally{dom.window.close();}
});
test('diagnostics have bounded HTTP health checks and never expose payloads',async()=>{
  const dom=env('<div id="system-list"></div>'),w=dom.window;
  try{
    w.setInterval=()=>0;w.setTimeout=()=>0;
    w.eval('var currentTab="system";\n'+diag);
    w.NPDiagnostics.render();
    const panel=w.document.getElementById('np-client-diagnostics');
    assert.ok(panel);
    assert.match(panel.textContent,/Диагностика MiniApp/);
    w.fetch=async()=>({ok:true,json:async()=>({ok:true})});
    assert.equal(await w.NPDiagnostics.check(),true);
    assert.equal(w.NPDiagnostics.snapshot().healthy,true);
    assert.match(panel.textContent,/сервер отвечает/);
    assert.equal(Object.keys(w.NPDiagnostics.snapshot()).some(k=>/token|payload|text|query/i.test(k)),false);
    assert.match(fs.readFileSync(__dirname+'/dashboard.py','utf8'),/\/miniapp\/resilience\.js/);
    assert.match(html,/<script src="\/miniapp\/resilience\.js" defer><\/script>/);
  }finally{dom.window.close();}
});

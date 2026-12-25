'use strict';
// НП: Проверки приоритета первого экрана перед фоновыми запросами.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');
const workspace=fs.readFileSync(__dirname+'/miniapp_workspace.js','utf8');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');

function extract(text,start,end) {
  const from=text.indexOf(start),until=text.indexOf(end,from+start.length);
  assert.ok(from>=0 && until>from,'Не найден тестируемый код: '+start);
  return text.slice(from,until);
}
function deferred() {
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));

const bootCode=extract(workspace,'  const BOOT_READ_CACHE_PATHS = [','  W.searchOffline = async function (');
const loadTodayCode=extract(html,'async function loadToday() {','function _updateTodayBadge(d) {');
const countCode=extract(html,'// НП: Счётчики второстепенных вкладок','function isBirthdayReminder(text) {');

function makeWarmupFixture(initialTab='today') {
  const dom=new JSDOM('<!doctype html><body></body>',{
    url:'https://miniapp.test',runScripts:'outside-only'
  });
  const w=dom.window;
  const calls=[];
  let runIdle=null;
  w.NPWorkspace={readJson(path){
    const d=deferred();
    calls.push({path,...d});
    return d.promise;
  }};
  w.requestIdleCallback=fn=>{runIdle=fn;return 1;};
  w.eval([
    'const W=window.NPWorkspace;',
    'function owned(){return true;}',
    "var currentTab="+JSON.stringify(initialTab)+";",
    bootCode,
    'window._waitForPrimaryScreen=waitForPrimaryScreen;'
  ].join('\n'));
  return {
    w,calls,idle:()=>runIdle,close:()=>w.close()
  };
}

test('background cache does not start before Today finishes',async()=>{
  const f=makeWarmupFixture();
  try {
    f.w._waitForPrimaryScreen();
    await tick();
    assert.equal(f.idle(),null);
    assert.deepEqual(f.calls,[]);
    f.w._npcoreTodaySettled=true;
    f.w.dispatchEvent(new f.w.Event('npcore-today-settled'));
    assert.equal(typeof f.idle(),'function');
    assert.deepEqual(f.calls,[],'idle scheduling must not start fetch immediately');
  }finally{f.close();}
});

test('boot warmup starts at most two reads and eventually warms all six paths',async()=>{
  const f=makeWarmupFixture();
  try {
    f.w._npcoreTodaySettled=true;
    f.w._waitForPrimaryScreen();
    f.w._waitForPrimaryScreen();
    assert.equal(typeof f.idle(),'function');
    f.idle()();
    assert.equal(f.calls.length,2);
    const ordered=['/api/notes','/api/todos','/api/reminders',
      '/api/shop','/api/checks','/api/todos/lists'];
    for(let i=0;i<ordered.length;i++) {
      assert.equal(f.calls[i]?.path,ordered[i]);
      f.calls[i].resolve({});
      await tick();
      assert.ok(f.calls.length<=Math.min(ordered.length,i+3));
    }
    assert.deepEqual(f.calls.map(item=>item.path),ordered);
  }finally{f.close();}
});

test('a saved non-Today tab can schedule warmup without Today event',()=>{
  const f=makeWarmupFixture('notes');
  try {
    f.w._waitForPrimaryScreen();
    assert.equal(typeof f.idle(),'function');
    assert.equal(f.calls.length,0);
  }finally{f.close();}
});

function makeTodayFixture() {
  const dom=new JSDOM(
    '<!doctype html><body><section id="today-list"></section></body>',{
      url:'https://miniapp.test',runScripts:'outside-only'
    });
  const w=dom.window,d=deferred();
  const events=[];
  w.addEventListener('npcore-today-settled',()=>events.push('settled'));
  w.NPWorkspace={
    isRefreshing:()=>false,deferRender:()=>false,refreshFailed(){},applyToday(){}
  };
  w._todayLoadRequest=d;
  w.eval([
     'var _todayFxSequence=0,_todayLoadSequence=0;',
    'function _todayIdentity(){return "synthetic-owner";}',
    'function _todaySharedWidgetBoot() {}',
    'function _cachedJson(){return window._todayLoadRequest.promise;}',
    'function _renderToday(){return \'<div class="today-sec">Загружено</div>\';}',
    'function _patchTodayDOM(box,markup){box.innerHTML=markup;}',
    'function _tmTick() {}',
    'function _updateTodayBadge() {}',
    loadTodayCode,
    'window._testLoadToday=loadToday;'
  ].join('\n'));
  return {w,d,events,close:()=>w.close()};
}

test('Today signals readiness after rendering, and only once',async()=>{
  const f=makeTodayFixture();
  try {
    const pending=f.w._testLoadToday();
    assert.equal(f.w._npcoreTodaySettled,undefined);
    assert.deepEqual(f.events,[]);
    f.d.resolve({reminders:[],todos:[]});
    await pending;
    assert.equal(f.w._npcoreTodaySettled,true);
    assert.deepEqual(f.events,['settled']);
    assert.match(f.w.document.getElementById('today-list').textContent,/Загружено/);
    await f.w._testLoadToday();
    assert.deepEqual(f.events,['settled']);
  }finally{f.close();}
});


test('Today error still releases deferred counters and cache warmup',async()=>{
  const f=makeTodayFixture();
  try {
    const pending=f.w._testLoadToday();
    f.d.reject(new Error('offline'));
    await pending;
    assert.equal(f.w._npcoreTodaySettled,true);
    assert.deepEqual(f.events,['settled']);
    assert.match(f.w.document.getElementById('today-list').textContent,/Ошибка загрузки/);
  }finally{f.close();}
});

test('tab counters follow Today, start once and retain a fallback',async()=>{
  const dom=new JSDOM('<!doctype html><body></body>',{
    url:'https://miniapp.test',runScripts:'outside-only'
  });
  const w=dom.window;
  let fallback=null;
  w.setTimeout=(fn,ms)=>{if(ms===2500)fallback=fn;return 1;};
  w.eval([
    "var currentTab='today';",
    'function loadCounts(){window._countCalls++;}',
    'window._countCalls=0;',
    countCode
  ].join('\n'));
  try {
    await tick();
    assert.equal(w._countCalls,0);
    w._npcoreTodaySettled=true;
    w.dispatchEvent(new w.Event('npcore-today-settled'));
    assert.equal(w._countCalls,1);
    fallback();
    assert.equal(w._countCalls,1,'fallback must not duplicate count request');
  }finally{w.close();}
});

test('tab counters load immediately if user begins in another tab',async()=>{
  const dom=new JSDOM('<!doctype html><body></body>',{
    url:'https://miniapp.test',runScripts:'outside-only'
  });
  const w=dom.window;
  w.eval([
    "var currentTab='notes';",
    'function loadCounts(){window._countCalls++;}',
    'window._countCalls=0;',
    countCode
  ].join('\n'));
  try {
    await tick();
    assert.equal(w._countCalls,1);
  }finally{w.close();}
});

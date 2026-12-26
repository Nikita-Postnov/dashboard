'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const code=fs.readFileSync(__dirname+'/miniapp_performance.js','utf8');

function fixture({resourceObserver=false}={}){
 const dom=new JSDOM('<body data-np-view="system"><div id="system-list"></div></body>',{url:'https://test.local/miniapp',runScripts:'outside-only'});
 const w=dom.window,requests=[],writes=[];
 let tick=1000,entries=[],onResource,pending=[];
 w.fetch=()=>{requests.push('fetch');throw Error('No network');};
 w.Storage.prototype.setItem=()=>{writes.push('storage');throw Error('No storage');};
 Object.defineProperty(w.performance,'now',{value:()=>tick});
 w.performance.getEntriesByType=type=>type==='resource'?entries:type==='navigation'?[{domContentLoadedEventEnd:1116,loadEventEnd:1153,transferSize:392,decodedBodySize:1200000}]:type==='paint'?[{name:'first-contentful-paint',startTime:1284}]:[];
 if(resourceObserver){
  w.PerformanceObserver=class {
   static supportedEntryTypes=['resource','paint'];
   constructor(callback){this.callback=callback;}
   observe(options){if(options.type==='resource')onResource=this.callback;}
   takeRecords(){const value=pending;pending=[];return value;}
  };
 }
 w._npcoreTodayPerf={settled:1208,render:8.4};
 w._npcoreEarlyLazy={'Слежение':54.2,'secret-name':999};
 w._npcoreEarlyCache=1;
 w.eval(code);
 w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
 const perf=w.NPMiniappPerformance;
 function feed(items){
   entries.push(...items);
   if(onResource)onResource({getEntries:()=>items});
 }
 return {dom,w,perf,requests,writes,feed,queue(items){pending.push(...items);},tick(t){tick=t;}};
}
const entry=(name,initiatorType,duration,transferSize,decodedBodySize)=>({name,initiatorType,duration,transferSize,decodedBodySize});
test('byte display, exact early startup timestamps, and actual local cache distinction',()=>{
 const f=fixture();try{
   f.feed([
    entry('https://test.local/miniapp/first.js?secret=do-not-show','script',8,280,3000),
    entry('https://test.local/miniapp/cached.js','script',2,0,5000),
    entry('https://test.local/miniapp/no-size.js','script',2,0,0),
    entry('https://other.invalid/private.js?hidden','script',3,9999,9999),
    entry('https://test.local/api/notes/998877?token=SECRET_TEXT','fetch',60,360,600),
    entry('https://test.local/api/today','fetch',120,0,700),
    entry('https://test.local/api/workspace/create','xmlhttprequest',200,550,100),
    entry('https://test.local/api/notes/998877/attach/123','img',10000,5000,5000)
   ]);
   f.perf.localRead(4.2);
   f.perf.onTab('system');const d=f.perf.snapshot(),panel=f.w.document.getElementById('np-startup-performance');
   assert.equal(d.domReady,1116);assert.equal(d.loaded,1153);assert.equal(d.firstPaint,1284);
   assert.equal(d.todayReady,1208);assert.equal(d.todayRendered,8);assert.equal(d.html.bytes,392);
   assert.equal(d.scripts.count,3);assert.equal(d.scripts.bytes,280);assert.equal(d.scripts.cached,1);assert.equal(d.scripts.unknown,1);
   assert.equal(d.api.count,3);assert.equal(d.api.max,200);assert.equal(d.api.traffic.cached,1);
   assert.equal(d.api.slow.label,'Синхронизация и отправка');assert.equal(d.localReads.count,2);assert.equal(d.localReads.last,4);
   assert.equal(d.lazy['Слежение'],54);assert.equal(d.lazy['secret-name'],undefined);
   assert.match(panel.textContent,/HTML: 392 Б по сети/);assert.match(panel.textContent,/учтено 280 Б/);
   assert.match(panel.textContent,/0 Б|кэш браузера/);
   const report=JSON.stringify(d)+panel.textContent;
   assert.doesNotMatch(report,/998877|SECRET_TEXT|do-not-show|other.invalid|secret-name|private.js|\/api\//);
   assert.deepEqual(f.requests,[]);assert.deepEqual(f.writes,[]);
 }finally{f.dom.window.close();}
});
test('resource observer keeps aggregate stats without duplicating buffered entries',()=>{
 const f=fixture({resourceObserver:true});try{
   const first=entry('https://test.local/api/todos?secret=abc','fetch',20,120,200);
   f.feed([first]);
   f.queue([entry('https://test.local/api/today','fetch',80,0,0)]);
   assert.equal(f.perf.snapshot().api.count,2);
   assert.equal(f.perf.snapshot().api.count,2);
   assert.equal(f.perf.snapshot().api.traffic.unknown,1);
   assert.equal(f.perf.snapshot().api.buffered,true);
 }finally{f.dom.window.close();}
});
test('switches measure synchronous logic and only still-active tracked loader settlements',async()=>{
 const f=fixture();try{
   const {perf,w}=f;
   w.document.body.dataset.npView='today';
   const first=perf.tabStarted('notes');f.tick(1010);w.document.body.dataset.npView='notes';
   let release;const deferred=new Promise(r=>release=r);
   perf.tabFinished(first,deferred);
   assert.equal(perf.snapshot().switches.last,10);
   const second=perf.tabStarted('todos');w.document.body.dataset.npView='todos';f.tick(1020);
   perf.tabFinished(second,Promise.resolve());f.tick(1030);await Promise.resolve();
   release();await deferred;
   const d=perf.snapshot();
   assert.equal(d.switches.count,2);assert.equal(d.loaders.count,1);assert.equal(d.lastTab.label,'Задачи');
   assert.equal(perf.tabStarted('todos'),null);
 }finally{f.dom.window.close();}
});
test('confirmed saves and local queue acknowledgement are separate; arbitrary labels ignored',()=>{
 const f=fixture();try{
   const {perf}=f;perf.saved('confirmed',100);perf.saved('queued',30);perf.saved('failed',12);
   perf.action('confirmed',50);perf.action('queued',20);
   perf.saved('private secret',99);perf.moduleLoaded('Взломанный URL?token=SECRET',22);
   for(const name of ['Пароли','Команды и тестирование','Словарь','Хранилище'])perf.moduleLoaded(name,42.4);
   perf.onTab('system');const d=perf.snapshot(),panel=f.w.document.getElementById('np-startup-performance');
   assert.equal(d.saves.confirmed.count,1);assert.equal(d.saves.queued.count,1);assert.equal(d.saves.failed.count,1);
   assert.equal(d.actions.confirmed.count,1);assert.equal(d.actions.queued.count,1);
   assert.equal(d.lazy['Хранилище'],42);
   assert.match(panel.textContent,/Записи в локальной очереди, ещё не подтверждены/);
   assert.doesNotMatch(JSON.stringify(d)+panel.textContent,/SECRET|private secret|Взломанный/);
   assert.deepEqual(f.requests,[]);assert.deepEqual(f.writes,[]);
 }finally{f.dom.window.close();}
});

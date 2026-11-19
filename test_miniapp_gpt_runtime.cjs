'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, 'miniapp_gpt_runtime.js'), 'utf8');

function response(events, split = 0) {
  const encoded = new TextEncoder().encode(
    events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('')
  );
  const chunks = split ? [encoded.slice(0, split), encoded.slice(split)] : [encoded];
  let index = 0;
  return {ok:true, status:200, body:{getReader() {
    return {async read() { return index < chunks.length ?
      {done:false, value:chunks[index++]} : {done:true}; },
      async cancel() {}};
  }}};
}
function setup(fetcher) {
  const elements = {};
  function element(id) {
    return {id, hidden:false, disabled:false, style:{}, value:'', children:[],
      parentNode:{insertBefore(child) { elements[child.id] = child; }},
      appendChild(child) {this.children.push(child); elements[child.id] = child;},
      addEventListener(name, cb) { this['on' + name] = cb; }};
  }
  elements['np-gpt-progress'] = element('np-gpt-progress');
  elements['gpt-input'] = element('gpt-input');
  elements['gpt-send'] = element('gpt-send');
  elements['gpt-input'].value = 'Первый вопрос';
  const win = {gptSend:function(){}, _gptHistory:[], _gptChats:[], _gptActiveId:null, _gptModel:'groq'};
  let saveCount = 0;
  const context = {
    window:win, document:{getElementById:id=>elements[id] || null,
      createElement:tag=>element(tag)}, fetch:fetcher, crypto:webcrypto,
    TextDecoder, TextEncoder, Uint8Array, AbortController, setTimeout, clearTimeout,
    _gptFindChat:id=>win._gptChats.find(c=>c.id===id) || null,
    _gptRender:()=>{}, _gptPaintStream:()=>{},
    _gptSaveChats:()=>{saveCount++;},
    _gptSave:()=>{
      let c=win._gptChats.find(c=>c.id===win._gptActiveId);
      if (!c) {
        c={id:'chat'+(win._gptChats.length+1), msgs:win._gptHistory};
        win._gptChats.push(c); win._gptActiveId=c.id;
      } else { c.msgs=win._gptHistory; }
    },
    _npGptProgressStart:()=>{}, _npGptProgressStop:()=>{},
    _npGptProgressSignal:()=>{}
  };
  vm.runInNewContext(source, context, {filename:'miniapp_gpt_runtime.js'});
  return {win, elements, get saves(){return saveCount;}};
}
async function waitFor(predicate, max=2000) {
  const end=Date.now()+max;
  while (!predicate() && Date.now()<end) await new Promise(r=>setTimeout(r,8));
  assert.ok(predicate(), 'operation did not finish');
}
test('response belongs to original chat even after switching', async () => {
  let release;
  const app=setup((url,opt)=>new Promise(resolve=>{release=resolve;}));
  app.win.gptSend();
  assert.equal(app.win._gptChats.length,1);
  const first=app.win._gptChats[0];
  app.win._gptChats.push({id:'second',msgs:[{role:'user',content:'Другой чат'}]});
  app.win._gptActiveId='second';
  app.win._gptHistory=app.win._gptChats[1].msgs;
  release(response([{seq:1,status:'processing'},{seq:2,delta:'Ответ в первый чат'},
    {seq:3,done:true,model:'test',elapsed:1.2}],9));
  await waitFor(()=>app.win.NPGptLive.active === null);
  assert.equal(first.msgs[1].content,'Ответ в первый чат');
  assert.equal(app.win._gptHistory.length,1);
  assert.equal(app.win._gptHistory[0].content,'Другой чат');
  assert.ok(app.saves>=1);
});
test('reconnect uses same request ID and last received sequence', async () => {
  const requests=[];
  const app=setup((url,opt)=>{
    const req=JSON.parse(opt.body); requests.push(req);
    return Promise.resolve(requests.length===1
      ?response([{seq:1,status:'processing'}])
      :response([{seq:2,delta:'Ответ'},{seq:3,done:true,model:'test'}]));
  });
  app.win.gptSend();
  await waitFor(()=>app.win.NPGptLive.active===null,2500);
  assert.equal(requests.length,2);
  assert.equal(requests[0].request_id,requests[1].request_id);
  assert.equal(requests[0].resume_only,false);
  assert.equal(requests[1].resume_only,true);
  assert.equal(requests[1].after,1);
  assert.equal(app.win._gptChats[0].msgs[1].content,'Ответ');
});
test('Stop aborts current fetch without retrying the provider', async () => {
  const urls=[];
  const app=setup((url,opt)=>{
    urls.push(url);
    if (url.endsWith('/cancel')) return Promise.resolve({ok:true});
    return new Promise((resolve,reject)=>{
      opt.signal.addEventListener('abort',()=>reject(Error('aborted')));
    });
  });
  app.win.gptSend();
  app.win.gptStop();
  await waitFor(()=>app.win.NPGptLive.active===null);
  assert.equal(urls.filter(u=>u==='/api/gpt/live').length,1);
  assert.ok(urls.includes('/api/gpt/live/cancel'));
  assert.match(app.win._gptChats[0].msgs[1].content,/остановлена/);
});
test('explicit server error does not trigger duplicate model request', async () => {
  const urls=[];
  const app=setup((url,opt)=>{
    urls.push(url);
    return Promise.resolve(response([{seq:1,status:'processing'},
      {seq:2,error:'Провайдер недоступен',done:true}]));
  });
  app.win.gptSend();
  await waitFor(()=>app.win.NPGptLive.active===null);
  assert.equal(urls.length,1);
  assert.match(app.win._gptChats[0].msgs[1].content,/Провайдер недоступен/);
});

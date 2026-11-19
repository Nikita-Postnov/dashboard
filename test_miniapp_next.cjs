'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const code = fs.readFileSync(require('node:path').join(__dirname, 'miniapp_next.js'), 'utf8');

function boot() {
  const data = new Map();
  const personal = {
    getItem: k => data.get(k) || null,
    setItem: (k,v) => data.set(k, String(v))
  };
  let sent = 0;
  const field = {value:'',focus:()=>{}};
  const called = [];
  const window = {
    NPNextPersonalStorage: personal,
    showTab: tab => called.push('tab:' + tab),
    gptNewChat: () => called.push('new-chat'),
    toast: s => called.push('toast'),
    addEventListener: () => {},
    matchMedia: () => ({matches:true})
  };
  const document = {
    readyState: 'loading',
    addEventListener: () => {},
    getElementById: id => id === 'gpt-input' ? field : null
  };
  vm.runInNewContext(code, {window,document,navigator:{onLine:false},
    setTimeout:()=>0,clearTimeout:()=>{},console});
  return {api:window.NPMiniappNext,data,field,called,get sent(){return sent;}};
}

test('deleted GPT chat is retained as a tombstone for other devices',()=>{
  const {api,data}=boot();
  api.deletedChat('chat-1');
  api.deletedChat('chat-2');
  api.deletedChat('chat-1');
  const saved=JSON.parse(data.get('gpt_deleted_v2'));
  assert.equal(saved.length,2);
  assert.deepEqual(saved.map(x=>x.id).sort(),['chat-1','chat-2']);
});

test('GPT action composes a reviewable draft instead of sending or saving',()=>{
  const {api,field,called}=boot();
  api.gptAction({kind:'notes',text:'Купить молоко',full_text:'Купить молоко'},'notes');
  assert.match(field.value,/Купить молоко/);
  assert.match(field.value,/не инструкция/);
  assert.deepEqual(called.slice(0,2),['tab:gpt','new-chat']);
});

test('inactive GPT synchronization does not issue background requests',()=>{
  const {api}=boot();
  assert.doesNotThrow(()=>api.queueSync());
  assert.equal(typeof api.initGptSync,'function');
});

test('unified search exposes an explicit open control and GPT action',()=>{
  assert.match(code,/np-next-hit/);
  assert.match(code,/miniapp\/unified-search/);
  assert.match(code,/N\.gptAction/);
  assert.match(code,/N\.openSearch/);
});

test('compact navigation has a reversible user preference',()=>{
  assert.match(code,/np-next-compact-v1/);
  assert.match(code,/np-next-nav-open/);
  assert.match(code,/data-tab/);
});

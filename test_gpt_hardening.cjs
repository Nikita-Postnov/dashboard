'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const start = html.indexOf('// Capture the originating history;');
const end = html.indexOf('var _GPT_PREV =', start);
assert.ok(start >= 0 && end > start, 'GPT isolation implementation missing');
const source = html.slice(start, end);

function setup(fetch) {
  const chats = new Map();
  const controls = {
    'gpt-input': {value:'',style:{height:'auto'}},
    'gpt-send': {disabled:false},
    'np-gpt-stop': {style:{display:'none'}}
  };
  const context = {
    document: {getElementById: id => controls[id] || null},
    fetch,
    AbortController,
    TextDecoder,
    Date,
    _npGptProgressStart: () => {},
    _npGptProgressStop: () => {},
    _npGptProgressSignal: () => {},
    _gptPaintStream: () => {},
    _gptRender: () => {},
    _gptSaveChats: () => {},
    _gptFindChat: id => chats.get(id),
    _gptSave: () => {
      const id = context.window._gptActiveId || 'c1';
      context.window._gptActiveId = id;
      chats.set(id, {id, msgs:context.window._gptHistory});
    }
  };
  context.window = context;
  context._gptHistory = [];
  context._gptActiveId = 'c1';
  vm.createContext(context);
  vm.runInContext(source, context, {timeout:1000});
  return {context, controls, chats};
}

function stream(parts) {
  let index = 0;
  return {ok:true, body:{getReader(){return {async read(){
    if (index >= parts.length) return {done:true};
    return {done:false,value:new TextEncoder().encode(parts[index++])};
  }}}}};
}
const event = obj => 'data: '+JSON.stringify(obj)+'\n\n';

test('response returns only to its originating chat after switching', async () => {
  let release;
  const received = new Promise(resolve => { release = resolve; });
  const {context, controls, chats} = setup(async () => received);
  controls['gpt-input'].value = 'Первый вопрос';
  const pending = context.gptSend();
  assert.equal(chats.get('c1').msgs.length, 2);
  const old = context._gptHistory;
  context._gptActiveId = 'c2';
  context._gptHistory = [{role:'user',content:'Другой вопрос'}];
  chats.set('c2',{id:'c2',msgs:context._gptHistory});
  release(stream([event({delta:'Ответ в первом чате'}),event({done:true,model:'test'})]));
  await pending;
  assert.match(old[1].content,/Ответ в первом чате/);
  assert.equal(context._gptHistory.length,1);
  assert.equal(context._gptHistory[0].content,'Другой вопрос');
});

test('second send is rejected until current request finishes', async () => {
  let release;
  const gate = new Promise(resolve => {release=resolve});
  let calls=0;
  const {context,controls} = setup(async () => {calls++;return gate});
  controls['gpt-input'].value='Первое';
  const pending=context.gptSend();
  controls['gpt-input'].value='Второе';
  await context.gptSend();
  assert.equal(calls,1);
  release(stream([event({delta:'ОК'}),event({done:true})]));
  await pending;
});

test('network failure does not silently resend request to non-stream endpoint', async () => {
  let calls=0;
  const {context,controls}=setup(async () => {calls++;throw Error('network');});
  controls['gpt-input'].value='Вопрос';
  await context.gptSend();
  assert.equal(calls,1);
  assert.match(context._gptHistory[1].content,/Связь прервалась/);
});

test('cancelled request preserves an explicit cancellation state', async () => {
  const {context,controls}=setup(async (_path,options) => {
    await new Promise((resolve,reject) => {
      options.signal.addEventListener('abort',() => reject(new Error('aborted')),{once:true});
    });
  });
  controls['gpt-input'].value='Отмени';
  const pending=context.gptSend();
  context.gptStop();
  await pending;
  assert.match(context._gptHistory[1].content,/Остановлено/);
  assert.equal(controls['np-gpt-stop'].style.display,'none');
});

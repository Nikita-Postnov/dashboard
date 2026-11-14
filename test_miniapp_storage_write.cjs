'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const code = fs.readFileSync(__dirname + '/miniapp_resilience.js', 'utf8');

function fixture(handler) {
  const dom = new JSDOM(
    '<!doctype html><div id="today-list"></div><div id="reminders-list"></div>' +
    '<div id="todos-list"></div><div id="system-list"></div>',
    {url:'https://npcore.example/miniapp',runScripts:'outside-only'}
  );
  const w = dom.window;
  w.setTimeout = () => 1;
  w.setInterval = () => 1;
  const requests = [];
  w.fetch = async (url,options) => {
    requests.push({url,options});
    return handler(url,options);
  };
  w.eval('var currentTab="system";\n'+code);
  w.NPDiagnostics.render();
  return {w,requests,close:()=>dom.window.close()};
}

const health = {ok:true,status:200,json:async()=>({ok:true})};
const counts = {ok:true,status:200,json:async()=>({reminders:1,todos:2})};
const saved = {ok:true,status:200,json:async()=>({
  ok:true,write:true,read:true,delete:true
})};

function response(url) {
  if (url === '/api/health') return health;
  if (url === '/api/counts') return counts;
  if (url === '/api/diagnostics/storage-write') return saved;
  throw Error('Unexpected diagnostic path: '+url);
}

test('успешная проверка выполняет записать-прочитать-удалить',async()=>{
  const f=fixture(response);
  try {
    assert.equal(await f.w.NPDiagnostics.runFull(),true);
    const record=f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='save');
    assert.equal(record.status,'ok');
    assert.match(f.w.NPDiagnostics.report(),/Служебная запись создана, прочитана и удалена/);
    assert.deepEqual(f.requests.map(x=>x.url),[
      '/api/health','/api/counts','/api/diagnostics/storage-write'
    ]);
    assert.equal(f.requests[2].options.method,'POST');
    assert.equal(f.requests[2].options.cache,'no-store');
    assert.equal(f.requests[2].options.body,'{}');
    assert.equal(f.requests[2].options.headers['Content-Type'],'application/json');
  } finally { f.close(); }
});

test('проверка записи не зависит от текстов пользовательских заметок',async()=>{
  const f=fixture(response);
  try {
    f.w.Telegram={WebApp:{initData:'secret-token',initDataUnsafe:{user:{id:919123}}}};
    const input=f.w.document.createElement('input');
    input.value='CONFIDENTIAL CLIENT NOTE';
    f.w.document.body.appendChild(input);
    await f.w.NPDiagnostics.runFull();
    assert.doesNotMatch(f.w.NPDiagnostics.report(),/CONFIDENTIAL|secret-token|919123/);
    assert.ok(f.requests.every(x=>!x.options.body || x.options.body==='{}'));
  }finally{f.close();}
});

test('неполное подтверждение удаления считается ошибкой',async()=>{
  const f=fixture(url=>url==='/api/diagnostics/storage-write'?
    {ok:true,status:200,json:async()=>({ok:true,write:true,read:true,delete:false})}
    : response(url));
  try {
    assert.equal(await f.w.NPDiagnostics.runFull(),false);
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='save').status,'error');
    assert.match(f.w.NPDiagnostics.report(),/не подтверждены/);
  } finally { f.close(); }
});

test('ошибка SQLite 503 выводится без деталей сервера',async()=>{
  const f=fixture(url=>url==='/api/diagnostics/storage-write'?
    {ok:false,status:503,json:async()=>({ok:false,error:'secret-db-path'})}
    : response(url));
  try {
    assert.equal(await f.w.NPDiagnostics.runFull(),false);
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='save').status,'error');
    assert.doesNotMatch(f.w.NPDiagnostics.report(),/secret-db-path/);
  } finally { f.close(); }
});

test('подписанная сессия истекла во время проверки записи',async()=>{
  const f=fixture(url=>url==='/api/diagnostics/storage-write'?
    {ok:false,status:403,json:async()=>({detail:'PRIVATE SESSION'})}
    : response(url));
  try {
    assert.equal(await f.w.NPDiagnostics.runFull(),false);
    assert.match(f.w.NPDiagnostics.report(),/Открой MiniApp заново из бота/);
    assert.doesNotMatch(f.w.NPDiagnostics.report(),/PRIVATE SESSION/);
  } finally { f.close(); }
});

test('недоступный личный API исключает отправку записи',async()=>{
  const f=fixture(url=>url==='/api/counts'?
    {ok:false,status:403,json:async()=>({})}:response(url));
  try {
    assert.equal(await f.w.NPDiagnostics.runFull(),false);
    assert.deepEqual(f.requests.map(x=>x.url),['/api/health','/api/counts']);
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='save').status,'warning');
  } finally { f.close(); }
});

test('недоступный сервер исключает отправку записи',async()=>{
  const f=fixture(url=>url==='/api/health'
    ? {ok:false,status:502,json:async()=>({ok:false})}
    :response(url));
  try {
    assert.equal(await f.w.NPDiagnostics.runFull(),false);
    assert.equal(f.requests.some(x=>x.url==='/api/diagnostics/storage-write'),false);
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='save').status,'warning');
  } finally { f.close(); }
});

test('повторные клики во время одной проверки не дублируют запись',async()=>{
  let resume;
  const f=fixture(url=>url==='/api/health'
    ? new Promise(resolve=>{resume=()=>resolve(health);})
    :response(url));
  try {
    const first=f.w.NPDiagnostics.runFull();
    const second=f.w.NPDiagnostics.runFull();
    resume();
    assert.deepEqual(await Promise.all([first,second]),[true,true]);
    assert.equal(f.requests.filter(x=>x.url==='/api/diagnostics/storage-write').length,1);
  } finally { f.close(); }
});

test('ошибка сети при записи видна как ошибка, а не успех',async()=>{
  const f=fixture(url=>{
    if (url==='/api/diagnostics/storage-write')throw Error('PRIVATE STORAGE ERROR');
    return response(url);
  });
  try {
    assert.equal(await f.w.NPDiagnostics.runFull(),false);
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='save').status,'error');
    assert.doesNotMatch(f.w.NPDiagnostics.report(),/PRIVATE STORAGE ERROR/);
  } finally { f.close(); }
});

'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const diag=fs.readFileSync(__dirname+'/miniapp_resilience.js','utf8');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');

function fixture(){
  const dom=new JSDOM('<!doctype html><div id="today-list"></div><div id="reminders-list"></div><div id="todos-list"></div><div id="system-list"></div>',{
    url:'https://npcore.example/miniapp',runScripts:'outside-only'
  });
  const w=dom.window;
  w.setTimeout=()=>1;
  w.setInterval=()=>1;
  w.eval('var currentTab="system";\n'+diag);
  w.NPDiagnostics.render();
  return {w,get:id=>w.document.getElementById(id),close:()=>dom.window.close()};
}

function allow(w, requests){
  w.fetch=async(url,options)=>{
    requests.push({url,options});
    if(url==='/api/health') return {ok:true,status:200,json:async()=>({ok:true})};
    if(url==='/api/counts') return {ok:true,status:200,json:async()=>({reminders:3,todos:2})};
    if(url==='/api/diagnostics/storage-write') return {ok:true,status:200,json:async()=>({ok:true,write:true,read:true,delete:true})};
    throw Error('Unexpected endpoint '+url);
  };
}

test('самодиагностика делает два GET и один изолированный POST для записи',async()=>{
  const f=fixture();
  try{
    const requests=[];allow(f.w,requests);
    assert.equal(await f.w.NPDiagnostics.runFull(),true);
    const panel=f.get('np-client-diagnostics');
    for(const phrase of ['Диагностика MiniApp','Загрузка интерфейса',
      'Локальное сохранение','Вход и личный API','Ошибки JavaScript',
      'Сохранение записей на сервере']){
      assert.ok(panel.textContent.includes(phrase),phrase);
    }
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.length,6);
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='api').status,'ok');
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='save').status,'ok');
    assert.deepEqual(requests.map(x=>x.url),[
      '/api/health','/api/counts','/api/diagnostics/storage-write'
    ]);
    requests.forEach((x,i)=>{
      assert.equal(x.options.cache,'no-store');
      assert.equal(x.options.method || 'GET',i===2?'POST':'GET');
      assert.equal(x.options.body,i===2?'{}':undefined);
    });
  }finally{f.close();}
});

test('отсутствие авторизации отображается без конфиденциальных данных',async()=>{
  const f=fixture();
  try{
    f.w.fetch=async url=>url==='/api/health'
      ? {ok:true,status:200,json:async()=>({ok:true})}
      : {ok:false,status:403,json:async()=>({detail:'PRIVATE SECRET'})};
    assert.equal(await f.w.NPDiagnostics.runFull(),false);
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='api').status,'error');
    assert.match(f.get('np-client-diagnostics-report').textContent,/заново из бота/);
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='save').status,'warning');
    assert.doesNotMatch(f.w.NPDiagnostics.report(),/PRIVATE SECRET/);
  }finally{f.close();}
});

test('неправильный формат ответа API — ошибка, а не успешная проверка',async()=>{
  const f=fixture();
  try{
    f.w.fetch=async url=>url==='/api/health'
      ? {ok:true,status:200,json:async()=>({ok:true})}
      : {ok:true,status:200,json:async()=>({ok:true,token:'private-token'})};
    assert.equal(await f.w.NPDiagnostics.runFull(),false);
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='api').status,'error');
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='save').status,'warning');
    assert.doesNotMatch(f.w.NPDiagnostics.report(),/private-token/);
  }finally{f.close();}
});

test('при недоступности localStorage выводится предупреждение',async()=>{
  const f=fixture();
  try{
    const requests=[];allow(f.w,requests);
    Object.defineProperty(f.w,'localStorage',{configurable:true,get(){throw Error('blocked');}});
    assert.equal(await f.w.NPDiagnostics.runFull(),true);
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='storage').status,'warning');
  }finally{f.close();}
});

test('ошибки JavaScript учитываются без сохранения текста и стека',async()=>{
  const f=fixture();
  try{
    const requests=[];allow(f.w,requests);
    const ev=new f.w.Event('error');
    ev.message='PRIVATE TEXT';
    f.w.dispatchEvent(ev);
    await f.w.NPDiagnostics.runFull();
    assert.equal(f.w.NPDiagnostics.snapshot().jsErrors,1);
    assert.equal(f.w.NPDiagnostics.snapshot().fullChecks.find(x=>x.id==='js').status,'warning');
    assert.doesNotMatch(f.w.NPDiagnostics.report(),/PRIVATE TEXT/);
  }finally{f.close();}
});

test('повторное нажатие не дублирует запросы',async()=>{
  const f=fixture();
  try{
    let count=0,release;
    f.w.fetch=url=>{
      count++;
      if(url==='/api/health')return new Promise(resolve=>{release=()=>resolve({ok:true,status:200,json:async()=>({ok:true})});});
      if(url==='/api/diagnostics/storage-write')return Promise.resolve({
        ok:true,status:200,json:async()=>({ok:true,write:true,read:true,delete:true})
      });
      return Promise.resolve({ok:true,status:200,json:async()=>({reminders:0,todos:0})});
    };
    const a=f.w.NPDiagnostics.runFull();
    const b=f.w.NPDiagnostics.runFull();
    release();
    assert.deepEqual(await Promise.all([a,b]),[true,true]);
    assert.equal(count,3);
  }finally{f.close();}
});

test('копируемый отчёт не содержит токенов и пользовательских записей',async()=>{
  const f=fixture();
  try{
    const requests=[];allow(f.w,requests);
    const input=f.w.document.createElement('textarea');
    input.value='СЕКРЕТ: клиент 123-45-67';
    f.w.document.body.append(input);
    f.w.Telegram={WebApp:{initData:'token_secret',initDataUnsafe:{user:{id:1234567}}}};
    await f.w.NPDiagnostics.runFull();
    const report=f.w.NPDiagnostics.report();
    for(const secret of ['СЕКРЕТ','123-45-67','1234567','token_secret'])
      assert.equal(report.includes(secret),false,secret);
    let copied='';
    f.w.navigator.clipboard={writeText:async text=>{copied=text;}};
    await f.w.NPDiagnostics.copyReport();
    assert.equal(copied,report);
  }finally{f.close();}
});

test('панель восстанавливается после перерисовки раздела Система',()=>{
  const f=fixture();
  try{
    const host=f.get('system-list');
    host.innerHTML='<div class="empty">Ошибка загрузки</div>';
    f.w.NPDiagnostics.render();
    assert.ok(host.querySelector('#np-client-diagnostics-check'));
    assert.match(html,/NPDiagnostics\?\.render\(\)/);
    assert.match(html,/NPDiagnostics\.runFull\(\)/);
  }finally{f.close();}
});

test('существующая быстрая проверка сервера продолжает работать',async()=>{
  const f=fixture();
  try{
    f.w.fetch=async()=>({ok:true,status:200,json:async()=>({ok:true})});
    assert.equal(await f.w.NPDiagnostics.check(),true);
    assert.equal(f.w.NPDiagnostics.snapshot().healthy,true);
    assert.match(f.get('np-client-diagnostics').textContent,/сервер отвечает/);
  }finally{f.close();}
});

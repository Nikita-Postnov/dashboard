'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');

const html=fs.readFileSync(path.join(__dirname,'miniapp.html'),'utf8');
const match=html.match(/<script>\s*\/\* Отложенная загрузка:[\s\S]*?<\/script>/);
assert.ok(match,'the HTML must bootstrap lazy sections');
const loader=match[0].replace(/^<script>/,'').replace(/<\/script>$/,'');
const finance=fs.readFileSync(path.join(__dirname,'miniapp_finance.js'),'utf8');
const spell=fs.readFileSync(path.join(__dirname,'miniapp_spell.js'),'utf8');
const perf=fs.readFileSync(path.join(__dirname,'miniapp_performance.js'),'utf8');
const vaultTools=fs.readFileSync(path.join(__dirname,'miniapp_vault_tools.js'),'utf8');

function fixture(tab='today') {
  const dom=new JSDOM('<!doctype html><html><head></head><body data-np-view="'+tab+'">'+
    '<div id="spell-list"></div><div id="expenses-list"></div>'+
    '<div id="meters-list"></div><div id="system-list"></div></body></html>',
    {url:'https://npcore.example',runScripts:'outside-only'});
  const {window}=dom,document=window.document;
  let pending=[],calls=[],loaded=[];
  const nativeAppend=document.head.appendChild.bind(document.head);
  document.head.appendChild=node=>{
    if(node.tagName==='SCRIPT'){
      calls.push(node.src);
      pending.push(node);
      return node;
    }
    return nativeAppend(node);
  };
  window.eval(loader);
  function resolveNext() {
    const script=pending.shift();
    assert.ok(script,'expected an async module request');
    if(script.src.includes('/spell.js')) {
      window.loadSpell=()=>{loaded.push('spell');return true;};
    }else if(script.src.includes('/finance.js')){
      window.loadExpenses=()=>{loaded.push('expenses');return true;};
      window.loadMeters=()=>{loaded.push('meters');return true;};
      window.expEdit=id=>{loaded.push('expense:'+id);return true;};
    }else if(script.src.includes('/vault-tools.js')){window.eval(vaultTools);loaded.push('vault');}
    else throw Error('unrecognized module URL: '+script.src);
    script.onload();
  }
  function rejectNext() {
    const script=pending.shift();assert.ok(script);
    script.onerror();
  }
  return {dom,window,calls,loaded,resolveNext,rejectNext};
}

test('initial Today view does not request Spell, Finance or Vault modules',()=>{
  const f=fixture();
  assert.deepEqual(f.calls,[]);
  assert.equal(typeof f.window.loadSpell,'function');
  assert.equal(typeof f.window.loadExpenses,'function');
  assert.equal(typeof f.window.loadMeters,'function');
  assert.equal(typeof f.window.expEdit,'function');
});

test('opening Spell requests only the spell module and loads just once',async()=>{
  const f=fixture('spell');
  const request=f.window.loadSpell();
  assert.equal(f.calls.length,1);
  assert.match(f.calls[0],/\/miniapp\/spell\.js\?/);
  f.resolveNext();
  await request;
  assert.deepEqual(f.loaded,['spell']);
  await f.window.loadSpell();
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.loaded,['spell','spell']);
});

test('expenses, meters and expense creation reuse a single finance script',async()=>{
  const f=fixture('expenses');
  const first=f.window.loadExpenses();
  const second=f.window.expEdit(null);
  assert.equal(f.calls.length,1);
  assert.match(f.calls[0],/\/miniapp\/finance\.js\?/);
  f.resolveNext();
  await Promise.all([first,second]);
  assert.deepEqual(f.loaded,['expenses','expense:null']);
  f.window.document.body.dataset.npView='meters';
  await f.window.loadMeters();
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.loaded,['expenses','expense:null','meters']);
});

test('change of tab before load completes does not write into unrelated view',async()=>{
  const f=fixture('spell');
  const req=f.window.loadSpell();
  f.window.document.body.dataset.npView='today';
  f.resolveNext();
  await req;
  assert.deepEqual(f.loaded,[]);
});

test('failed module request allows explicit retry without losing existing data',async()=>{
  const f=fixture('spell');
  const first=f.window.loadSpell();
  f.rejectNext();
  await first;
  assert.match(f.window.document.querySelector('#spell-list').textContent,/Повторить загрузку/);
  assert.equal(f.calls.length,1);
  const button=f.window.document.querySelector('#spell-list button');
  button.click();
  await Promise.resolve();
  assert.equal(f.calls.length,2);
  f.resolveNext();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(f.loaded.includes('spell'));
});

test('vault tools are on demand, coalesce requests and retry after failure',async()=> {
  const f=fixture('vault');
  try {
    assert.equal(f.window._totp,undefined);
    let first=f.window.NPLazyModules.ensure('vault');
    f.rejectNext();
    await assert.rejects(first);
    const second=f.window.NPLazyModules.ensure('vault');
    const third=f.window.NPLazyModules.ensure('vault');
    assert.equal(second,third);
    assert.equal(f.calls.length,2);
    assert.match(f.calls[1],/\/miniapp\/vault-tools\.js\?v=[a-f0-9]{16}$/);
    f.resolveNext();
    await second;
    assert.equal(typeof f.window._totp.parse,'function');
    assert.equal(typeof f.window.vaultCodes,'function');
    await f.window.NPLazyModules.ensure('vault');
    assert.equal(f.calls.length,2);
  } finally {f.dom.window.close();}
});

test('HTML was split into independent compilable modules with registered routes',()=>{
  assert.ok(finance.length>15000);
  assert.ok(spell.length>5000);
  // The November extraction baseline predates the new assistant, calendar and
  // navigation features. Keep a fixed, measured budget for the December build
  // and independently verify that both extracted modules stay out of HTML.
  assert.ok(html.length<=1251374,'HTML exceeded the audited 2026-12-11 baseline (1,251,374 UTF-16 code units)');
  assert.doesNotMatch(html,/\/\/ ─────── EXPENSES v1:/);
  assert.doesNotMatch(html,/\/\/ ─────── SPELLTAB v1:/);
  assert.match(html,/\/\/ ─────── BDAYGIFT v1:/,'birthday helpers remain eager');
  assert.match(html,/\/miniapp\/performance\.js\?/);
  assert.doesNotThrow(()=>new Function(finance));
  assert.doesNotThrow(()=>new Function(spell));
  assert.doesNotThrow(()=>new Function(perf));
  assert.doesNotThrow(()=>new Function(vaultTools));
  assert.doesNotMatch(html,/TOTP2FA v1:/,'vault helpers must not be embedded in the initial document');
  const py=fs.readFileSync(path.join(__dirname,'dashboard.py'),'utf8');
  for(const entry of ['/miniapp/spell.js','/miniapp/finance.js','/miniapp/performance.js','/miniapp/vault-tools.js'])
    assert.ok(py.includes('@app.get("'+entry+'")'),entry);
});

test('local performance dashboard exposes measurements without sending data',()=>{
  const f=fixture('system');
  const {window}=f;
  const fetched=[];
  window.fetch=()=>{fetched.push(true);throw Error('no telemetry allowed');};
  window.eval(perf);
  if(window.document.readyState==='loading')
    window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
  window.NPMiniappPerformance.onTab('system');
  const status=window.document.getElementById('np-startup-performance');
  assert.ok(status);
  assert.match(status.textContent,/Готовность страницы/);
  assert.match(status.textContent,/Данные никуда не отправляются/);
  window.NPMiniappPerformance.moduleLoaded('Финансы',98.6);
  assert.equal(window.NPMiniappPerformance.snapshot().lazy['Финансы'],99);
  assert.equal(fetched.length,0);
});

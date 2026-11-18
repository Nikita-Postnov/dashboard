'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, 'miniapp_aiops_status.js'), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

async function setup(data) {
  const dom = new JSDOM('<!doctype html><html><head></head><body>'+
    '<details id="aiops" open><summary>🤖 AI-Ops</summary><p>Старая история</p></details>'+
    '</body></html>', {
    url: 'https://npcore.test/miniapp',
    runScripts: 'outside-only'
  });
  const {window:w} = dom;
  let fetches = 0;
  w.fetch = async () => {
    fetches++;
    return {ok:true, json:async () => data};
  };
  w.eval(source);
  if (w.document.readyState === 'loading')
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  await tick(); await tick();
  return {dom, w, fetches:()=>fetches, pane:()=>w.document.querySelector('#np-aiops-provider-status')};
}

test('independent statuses render with no false infrastructure incident', async () => {
  const f = await setup({
    ok:true, paused:false, timer:'active',
    components:{
      infrastructure:{problem_count:0,problems:[]},
      ai:{active:'openrouter',groq_http:'403',openrouter_http:'200',
          checked_at:Math.floor(Date.now()/1000)},
      external:{warnings:['Groq: HTTP 403 — внешний отказ в доступе']}
    }
  });
  try {
    assert.equal(f.w.document.querySelectorAll('#np-aiops-provider-status').length,1);
    assert.match(f.pane().textContent,/По проверке всё работает/);
    assert.match(f.pane().textContent,/OpenRouter · резерв, HTTP 200/);
    assert.match(f.pane().textContent,/Groq: HTTP 403/);
    assert.match(f.w.document.querySelector('#aiops').textContent,/Старая история/);
    assert.equal(f.fetches(),1);
    f.w.document.querySelector('#aiops').dispatchEvent(new f.w.Event('toggle'));
    f.w.NPAIOpsProviderStatus.mount();
    await tick();
    assert.equal(f.fetches(),1, 'repeat toggle and remount must not duplicate GET');
  } finally {f.dom.window.close();}
});

test('legacy or stale provider state is not shown as healthy', async () => {
  const f = await setup({
    ok:true,paused:false,timer:'active',
    components:{infrastructure:{problem_count:0},ai:{active:'unknown',checked_at:0},external:{warnings:[]}}
  });
  try {
    assert.match(f.pane().textContent,/Ожидается проверка/);
    assert.doesNotMatch(f.pane().textContent,/По проверке всё работает/);
  } finally {f.dom.window.close();}
});

test('external warning content is escaped as text', async () => {
  const f = await setup({
    ok:true,paused:false,timer:'active',
    components:{
      infrastructure:{problem_count:0},
      ai:{active:'openrouter',groq_http:'403',openrouter_http:'200',
          checked_at:Math.floor(Date.now()/1000)},
      external:{warnings:['<img src=x onerror=alert(1)>']}
    }
  });
  try {
    assert.equal(f.pane().querySelector('img'),null);
    assert.match(f.pane().textContent,/<img src=x/);
  } finally {f.dom.window.close();}
});

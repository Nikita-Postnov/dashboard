'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');
const source = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const js = source.match(/<script id="npcore-tab-search-script">([\s\S]*?)<\/script>/);
assert.ok(js, 'tab search inline script exists');
function setup() {
  const dom = new JSDOM('<!doctype html><html><body><div class="np-tab-search">'
    + '<input id="np-tab-search-input"><button id="np-tab-search-clear"></button></div>'
    + '<div id="np-tab-search-empty" hidden>Вкладка не найдена. Скрытые вкладки можно включить в «Система → Мои вкладки».</div>'
    + '<nav class="tabs">'
    + '<button class="tab" data-tab="today"><span class="tab-icon">☀</span><span class="tab-label">Сегодня</span></button>'
    + '<button class="tab" data-tab="map"><span class="tab-label">Карта</span></button>'
    + '<button class="tab np-tab-hidden" data-tab="vault"><span class="tab-label">Пароли</span></button>'
    + '<button class="tab" data-tab="memes"><span class="tab-label">Мемы</span></button>'
    + '</nav></body></html>', {url:'https://npcore.test',runScripts:'outside-only'});
  const w = dom.window;
  w.eval(js[1]);
  const input = w.document.getElementById('np-tab-search-input');
  const empty = w.document.getElementById('np-tab-search-empty');
  const visible = () => [...w.document.querySelectorAll('.tabs > .tab')]
    .filter(t=>!t.classList.contains('np-tab-search-filtered') &&
      !t.classList.contains('np-tab-hidden')).map(t=>t.dataset.tab);
  const query = value => {input.value = value;input.dispatchEvent(new w.Event('input',{bubbles:true}));};
  return {w,input,empty,visible,query,close:()=>w.close()};
}
test('search matches existing tab labels and keeps original order',()=>{
  const f=setup();
  try {
    assert.deepEqual(f.visible(),['today','map','memes']);
    f.query('кАрт');
    assert.deepEqual(f.visible(),['map']);
    assert.equal(f.empty.hidden,true);
    f.query('');
    assert.deepEqual(f.visible(),['today','map','memes']);
  }finally{f.close();}
});
test('hidden tabs remain hidden and are not exposed by search',()=>{
  const f=setup();
  try {
    f.query('пароли');
    assert.deepEqual(f.visible(),[]);
    assert.equal(f.empty.hidden,false);
    assert.match(f.empty.textContent,/Скрытые вкладки/);
    f.query('');
    assert.equal(f.w.document.querySelector('[data-tab="vault"]').classList.contains('np-tab-hidden'),true);
  }finally{f.close();}
});
test('clearing search and choosing a result restore all available tabs',()=>{
  const f=setup();
  try {
    f.query('мем');
    assert.deepEqual(f.visible(),['memes']);
    f.w.document.querySelector('[data-tab="memes"]').click();
    assert.equal(f.input.value,'');
    assert.deepEqual(f.visible(),['today','map','memes']);
    f.query('кар');
    f.w.document.getElementById('np-tab-search-clear').click();
    assert.equal(f.input.value,'');
    assert.deepEqual(f.visible(),['today','map','memes']);
  }finally{f.close();}
});
test('enter selects first found tab and Escape resets filter',()=>{
  const f=setup();
  try {
    let clicks=0;
    f.w.document.querySelector('[data-tab="map"]').addEventListener('click',()=>clicks++);
    f.query('кар');
    f.input.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    assert.equal(clicks,1);
    assert.equal(f.input.value,'');
    f.query('мем');
    f.input.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    assert.deepEqual(f.visible(),['today','map','memes']);
  }finally{f.close();}
});
test('tab reorder and visibility preferences remain intact',()=>{
  const f=setup();
  try {
    const bar=f.w.document.querySelector('.tabs');
    const map=bar.querySelector('[data-tab="map"]');
    bar.prepend(map);
    f.w.NPTabSearch.apply();
    assert.deepEqual(f.visible(),['map','today','memes']);
    map.classList.add('np-tab-hidden');
    f.query('карта');
    assert.equal(f.empty.hidden,false);
    f.query('');
    assert.deepEqual(f.visible(),['today','memes']);
  }finally{f.close();}
});

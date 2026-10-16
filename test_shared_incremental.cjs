const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const source = fs.readFileSync('miniapp.html', 'utf8');
const start = source.indexOf('function _shPatchOverview(box, html) {');
const end = source.indexOf('function _shRenderOverview(box, d) {', start);

assert.ok(start >= 0 && end > start);

function setup() {
  const dom = new JSDOM(
    '<!doctype html><body><div id="shared-list"></div></body>',
    {runScripts:'outside-only', url:'https://miniapp.test/'}
  );
  dom.window.eval(source.slice(start,end));
  return dom;
}

const form = `
<div class="sh-new">
  <input id="sh-new-title">
  <select id="sh-new-kind">
    <option value="shop">Покупки</option>
    <option value="todo">Задачи</option>
  </select>
</div>
<div class="sh-tools"><button>Шаблоны</button></div>`;

const card = (id, title) =>
  `<div class="sh-card" onclick="shOpen(${id})">${title}</div>`;

test('shared overview keeps typed text, selected kind and focused input',()=>{
  const dom=setup();
  try {
    const {document,_shPatchOverview}=dom.window;
    const box=document.getElementById('shared-list');
    _shPatchOverview(box,form+card(1,'Список'));
    const input=document.getElementById('sh-new-title');
    const kind=document.getElementById('sh-new-kind');
    input.value='Новый список';
    input.focus();
    kind.value='todo';
    _shPatchOverview(box,form+card(1,'Список'));
    assert.equal(document.getElementById('sh-new-title'),input);
    assert.equal(input.value,'Новый список');
    assert.equal(document.activeElement,input);
    assert.equal(document.getElementById('sh-new-kind'),kind);
    assert.equal(kind.value,'todo');
  } finally {dom.window.close();}
});

test('shared overview preserves unchanged cards, updates changed cards and order',()=>{
  const dom=setup();
  try {
    const {document,_shPatchOverview}=dom.window;
    const box=document.getElementById('shared-list');
    _shPatchOverview(box,form+card(1,'Первый')+card(2,'Второй'));
    const first=box.querySelector('[onclick="shOpen(1)"]');
    const second=box.querySelector('[onclick="shOpen(2)"]');

    _shPatchOverview(box,form+card(2,'Второй')+card(1,'Изменён'));
    const cards=[...box.querySelectorAll('.sh-card')];
    assert.equal(cards.length,2);
    assert.equal(cards[0],second);
    assert.notEqual(cards[1],first);
    assert.equal(cards[1].textContent,'Изменён');

    _shPatchOverview(box,form+card(2,'Второй'));
    assert.equal(box.querySelectorAll('.sh-card').length,1);
    assert.equal(box.querySelector('.sh-card'),second);
  } finally {dom.window.close();}
});

test('shared overview retains the creation form when lists become empty',()=>{
  const dom=setup();
  try {
    const {document,_shPatchOverview}=dom.window;
    const box=document.getElementById('shared-list');
    _shPatchOverview(box,form+card(1,'Список'));
    const input=document.getElementById('sh-new-title');
    input.value='Черновик';
    _shPatchOverview(box,form+'<div class="empty">Общих списков нет</div>');
    assert.equal(document.getElementById('sh-new-title'),input);
    assert.equal(input.value,'Черновик');
    assert.equal(box.querySelectorAll('.sh-card').length,0);
    assert.equal(box.querySelector('.empty').textContent,'Общих списков нет');
  } finally {dom.window.close();}
});

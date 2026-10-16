const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const source = fs.readFileSync('miniapp.html', 'utf8');
const start = source.indexOf('function _shPatchList(box, html, sameList) {');
const end = source.indexOf('function _shRenderList(box, d, people) {', start);
assert.ok(start >= 0 && end > start);

function setup() {
  const dom = new JSDOM(
    '<!doctype html><body><div id="shared-list"></div></body>',
    {runScripts:'outside-only',url:'https://miniapp.test/'}
  );
  dom.window.eval(source.slice(start,end));
  const box = dom.window.document.getElementById('shared-list');
  return {dom,box,patch:dom.window._shPatchList};
}

function markup(items, title='Список') {
  return `
    <div class="sh-head">${title}</div>
    <div class="sh-add">
      <input id="sh-add-in">
      <button id="sh-add-photo">Фото</button>
    </div>
    <div id="sh-new-photo-meta">
      <span id="sh-new-photo-status"></span>
    </div>
    <div class="sh-add-quantity">
      <input id="sh-add-quantity" value="1">
      <select id="sh-add-unit">
        <option value="шт">шт</option>
        <option value="кг">кг</option>
      </select>
      <input id="sh-add-unit-custom">
    </div>
    <section class="sh-item-group">
      ${items.map(item=>`
        <div class="sh-shop-entry">
          <div data-sh-image-item="${item.id}">${item.text}</div>
          <div class="sh-quantity-controls">${item.quantity}</div>
        </div>
      `).join('')}
    </section>`;
}

test('shared detail keeps draft, quantity, unit, focus and photo status',()=>{
  const {dom,box,patch}=setup();
  try {
    patch(box,markup([{id:1,text:'Хлеб',quantity:1}]),false);
    const input=box.querySelector('#sh-add-in');
    const quantity=box.querySelector('#sh-add-quantity');
    const unit=box.querySelector('#sh-add-unit');
    const photo=box.querySelector('#sh-new-photo-status');

    input.value='Молоко';
    quantity.value='2.5';
    unit.value='кг';
    photo.textContent='Фото выбрано';
    input.focus();

    patch(box,markup([{id:1,text:'Хлеб',quantity:1},
                      {id:2,text:'Сыр',quantity:1}]),true);

    assert.equal(box.querySelector('#sh-add-in'),input);
    assert.equal(input.value,'Молоко');
    assert.equal(dom.window.document.activeElement,input);
    assert.equal(box.querySelector('#sh-add-quantity'),quantity);
    assert.equal(quantity.value,'2.5');
    assert.equal(box.querySelector('#sh-add-unit'),unit);
    assert.equal(unit.value,'кг');
    assert.equal(box.querySelector('#sh-new-photo-status'),photo);
    assert.equal(photo.textContent,'Фото выбрано');
  } finally {dom.window.close();}
});

test('shared detail preserves unchanged items and updates modified ones',()=>{
  const {dom,box,patch}=setup();
  try {
    patch(box,markup([{id:1,text:'Хлеб',quantity:1},
                      {id:2,text:'Сыр',quantity:1}]),false);
    const first=box.querySelector('[data-sh-image-item="1"]').parentElement;
    const second=box.querySelector('[data-sh-image-item="2"]').parentElement;

    patch(box,markup([{id:2,text:'Сыр',quantity:1},
                      {id:1,text:'Батон',quantity:2}]),true);

    const entries=[...box.querySelectorAll('.sh-shop-entry')];
    assert.equal(entries.length,2);
    assert.equal(entries[0],second);
    assert.notEqual(entries[1],first);
    assert.match(entries[1].textContent,/Батон/);
    assert.match(entries[1].textContent,/2/);

    patch(box,markup([{id:2,text:'Сыр',quantity:1}]),true);
    assert.equal(box.querySelectorAll('.sh-shop-entry').length,1);
    assert.equal(box.querySelector('.sh-shop-entry'),second);
  } finally {dom.window.close();}
});

test('opening another list does not retain the previous form',()=>{
  const {dom,box,patch}=setup();
  try {
    patch(box,markup([{id:1,text:'Хлеб',quantity:1}]),false);
    box.querySelector('#sh-add-in').value='Старый черновик';
    patch(box,markup([{id:3,text:'Новый список',quantity:1}]),false);
    assert.equal(box.querySelector('#sh-add-in').value,'');
    assert.equal(box.querySelectorAll('.sh-shop-entry').length,1);
  } finally {dom.window.close();}
});

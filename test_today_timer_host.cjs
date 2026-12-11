const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync('miniapp.html', 'utf8');
const a = html.indexOf('function _tmHost() {');
const b = html.indexOf('setInterval(_tmTick, 1000)', a);
assert.ok(a >= 0 && b > a);
const code = html.slice(a, b);

function setup() {
  const dom = new JSDOM(`
    <div id="today-timer-host"></div>
    <div id="today-list"></div>
    <div id="checks-list"></div>
  `, {runScripts:'outside-only'});
  const w = dom.window;
  w.eval(`
    var currentTab='today';
    var _tmState={active:null};
    function _tmPaint(){window.paints=(window.paints||0)+1;}
    function _tmLoad(){window.loads=(window.loads||0)+1;}
    ${code}
  `);
  return {dom,w};
}

test('таймер сразу появляется вне обновляемых карточек',()=>{
  const f=setup();
  try {
    f.w._tmTick();
    const timer=f.w.document.getElementById('tm-box');
    assert.ok(timer);
    assert.equal(timer.parentElement.id,'today-timer-host');
    assert.equal(f.w.paints,1);

    f.w.document.getElementById('today-list').innerHTML='Новые задачи';
    f.w._tmTick();
    assert.equal(f.w.document.getElementById('tm-box'),timer);
  } finally {f.dom.window.close();}
});

test('при смене вкладки таймер переносится без пересоздания',()=>{
  const f=setup();
  try {
    f.w._tmTick();
    const timer=f.w.document.getElementById('tm-box');
    f.w.currentTab='checks';
    f.w._tmTick();
    assert.equal(timer.parentElement.id,'checks-list');
    f.w.currentTab='today';
    f.w._tmTick();
    assert.equal(timer.parentElement.id,'today-timer-host');
    assert.equal(f.w.document.querySelectorAll('#tm-box').length,1);
  } finally {f.dom.window.close();}
});

test('контейнер находится перед списком Сегодня',()=>{
  assert.match(html,
    /id="today-timer-host"><\/div>\s*<div id="today-quick-entry"[^>]*><\/div>\s*<div id="today-list"/);
  assert.match(html,
    /timerHost\.style\.display = tab === 'today'/);
});

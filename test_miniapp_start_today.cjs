'use strict';
// НП: На новом открытии всегда показываем Сегодня, без восстановления
// старой вкладки из localStorage; обновление страницы сохраняет контекст.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const begin = html.indexOf('// init\nif (window._appUpdRestore &&');
const end = html.indexOf("if (typeof _bindSelHandlers === 'function')", begin);
assert.ok(begin >= 0 && end > begin, 'startup block exists');
const source = html.slice(begin, end);

function init(restore) {
  const calls = [];
  const w = {
    _appUpdRestore: restore,
    NPBackNavigation: {
      setInitialTab(value) { calls.push(['root', value]); }
    },
    scrollTo(x, y) { calls.push(['scroll', x, y]); },
  };
  const ctx = {
    window: w,
    document: {
      getElementById(name) { return name === 'reminders-list' || name === 'today-list' ? {} : null; }
    },
    showTab(tab) { calls.push(['tab', tab]); },
    _npReadView() { calls.push(['unexpectedRead']); return {tab: 'reminders', y: 4500}; },
    setTimeout(fn) { calls.push(['timer']); fn(); },
  };
  vm.runInNewContext(source, ctx);
  return calls;
}

test('новое открытие MiniApp всегда начинается с Сегодня', () => {
  assert.doesNotMatch(html, /_npStartSearch\s*=\s*true|focusStartupSearch/);
  const calls = init(null);
  assert.deepEqual(calls, [
    ['root', 'today'],
    ['tab', 'today'],
    ['scroll', 0, 0],
  ]);
});

test('автообновление открытой MiniApp сохраняет вкладку без потери контекста', () => {
  const calls = init({tab: 'reminders', y: 612});
  assert.deepEqual(calls, [
    ['root', 'reminders'],
    ['tab', 'reminders'],
    ['timer'],
    ['scroll', 0, 612],
  ]);
});

test('отметка заранее хорошо видна и доступна для касания', () => {
  assert.match(html, /class="rem-precomplete"/);
  assert.match(html, /padding:10px 12px;margin:10px 0/);
  assert.match(html, /min-width:23px;flex:0 0 23px/);
  assert.match(html, /accent-color:#48c580/);
  assert.match(html, /Отметить выполненным заранее/);
});

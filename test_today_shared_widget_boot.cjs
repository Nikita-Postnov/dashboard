'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const begin = source.indexOf('var _todaySharedWidgetBootPending = false;');
const end = source.indexOf('function _updateTodayBadge(d)', begin);
assert.ok(begin > -1 && end > begin, 'Today bootstrap is present in MiniApp');
const bootAndToday = source.slice(begin, end);

function setup(readyState = 'loading') {
  const listeners = [];
  const box = {
    innerHTML: '',
    _npcoreTodayMarkup: '',
    firstElementChild: null,
    querySelector() { return null; },
  };
  const status = {textContent: 'Загрузка…'};
  let rendered = 0, fetched = 0;
  const doc = {
    readyState,
    addEventListener(name, fn, options) { listeners.push({name, fn, options}); },
    getElementById(name) {
      if (name === 'today-list') return box;
      if (name === 'shared-widget-status') return status;
      return null;
    },
  };
  const events = [];
  const win = {
    NPWorkspace: {
      isRefreshing() {return false;},
      deferRender() {return false;},
      applyToday() {},
    },
    dispatchEvent(event) { events.push(event.type); return true; },
  };
  class BrowserEvent {
    constructor(type) { this.type = type; }
  }
  const ctx = {
    window: win, document: doc, Event: BrowserEvent, _todayFxSequence: 0,
    performance: require('node:perf_hooks').performance,
    async _cachedJson() { fetched++; return {todos: [], reminders: []}; },
    _renderToday() { return '<div class="today-sec">Готово</div>'; },
    _patchTodayDOM() { rendered++; box.firstElementChild = {classList: {contains: () => false}}; },
    _tmTick() {},
    _updateTodayBadge() {},
  };
  vm.createContext(ctx);
  vm.runInContext(bootAndToday, ctx);
  return {ctx, doc, win, status, listeners, events, box,
    rendered: () => rendered, fetched: () => fetched};
}

test('early Today boot keeps the actual Today API and rendering alive', async () => {
  const f = setup('loading');
  await f.ctx.loadToday();
  assert.equal(f.fetched(), 1);
  assert.equal(f.rendered(), 1);
  assert.deepEqual(f.events, ['npcore-today-settled']);
  assert.ok(Number.isFinite(f.win._npcoreTodayPerf.settled));
  assert.ok(f.win._npcoreTodayPerf.render >= 0);
  assert.equal(f.listeners.filter(x => x.name === 'DOMContentLoaded').length, 1);
  assert.match(f.box._npcoreTodayMarkup, /today-sec/);
});

test('two early Today refreshes queue only one module-ready initialization', async () => {
  const f = setup('loading');
  await f.ctx.loadToday();
  await f.ctx.loadToday();
  const ready = f.listeners.filter(x => x.name === 'DOMContentLoaded');
  assert.equal(ready.length, 1);
  let calls = 0;
  f.win.loadSharedWidget = fresh => {assert.equal(fresh, false); calls++;};
  ready[0].fn();
  assert.equal(calls, 1);
  assert.equal(f.rendered(), 1);
});

test('when defer module is already present refresh starts immediately', async () => {
  const f = setup('complete');
  let calls = 0;
  f.win.loadSharedWidget = fresh => {assert.equal(fresh, false); calls++;};
  await f.ctx.loadToday();
  assert.equal(calls, 1);
  assert.equal(f.fetched(), 1);
  assert.equal(f.listeners.length, 0);
});

test('missing module after DOM ready displays recoverable status without throwing', async () => {
  const f = setup('loading');
  await f.ctx.loadToday();
  f.doc.readyState = 'complete';
  f.listeners[0].fn();
  assert.match(f.status.textContent, /Не удалось загрузить общие списки/);
  let calls = 0;
  f.win.loadSharedWidget = () => {calls++;};
  await f.ctx.loadToday();
  assert.equal(calls, 1);
  assert.equal(f.fetched(), 2);
});

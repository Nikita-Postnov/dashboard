'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const source = html.match(/<script id="npcore-first-frame-script">([\s\S]*?)<\/script>/);
assert.ok(source, 'first-frame script must be inline in the head');

function fixture(initialTodaySettled = false, initialDomReady = false, tab = 'today') {
  const callbacks = { document: {}, window: {} };
  const classes = new Set(['np-first-frame-pending']);
  const timers = new Map();
  const rafQueue = [];
  const delays = [];
  let nextTimerId = 0;
  const document = {
    readyState: initialDomReady ? 'complete' : 'loading',
    body: {dataset:{npView:tab}},
    documentElement: { classList: {
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); }
    } },
    addEventListener(name, handler) { callbacks.document[name] = handler; }
  };
  const window = {
    _npcoreTodaySettled: initialTodaySettled,
    addEventListener(name, handler) { callbacks.window[name] = handler; }
  };
  const context = {
    document, window,
    setTimeout(fn, ms) { delays.push(ms); const id = ++nextTimerId; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) { rafQueue.push(fn); }
  };
  vm.runInNewContext(source[1], context);
  function flushPaint() {
    while (rafQueue.length) rafQueue.shift()();
  }
  return {
    classes, timers, callbacks, flushPaint, delays,
    domReady() { callbacks.document.DOMContentLoaded(); },
    todayReady() { callbacks.window['npcore-today-settled'](); }
  };
}

test('first screen starts hidden before any markup can paint', () => {
  assert.match(html, /<html lang="ru" id="npcore-miniapp" class="np-first-frame-pending">/);
  assert.match(html, /html#npcore-miniapp\.np-first-frame-pending body\s*\{\s*visibility:hidden!important/);
  assert.ok(html.indexOf('npcore-first-frame-style') < html.indexOf('</head>'));
});

test('first screen is not revealed after DOM alone', () => {
  const f = fixture();
  f.domReady();
  f.flushPaint();
  assert.equal(f.classes.has('np-first-frame-pending'), true);
});

test('first screen is revealed in one paint after DOM and Today settle', () => {
  const f = fixture();
  f.todayReady();
  f.flushPaint();
  assert.equal(f.classes.has('np-first-frame-pending'), true);
  f.domReady();
  assert.equal(f.classes.has('np-first-frame-pending'), true);
  f.flushPaint();
  assert.equal(f.classes.has('np-first-frame-pending'), false);
  assert.equal(f.timers.size, 0);
});

test('settle arriving before script and DOM readiness is handled', () => {
  const f = fixture(true);
  f.domReady();
  f.flushPaint();
  assert.equal(f.classes.has('np-first-frame-pending'), false);
});

test('failed or stalled initial loading eventually reveals the error state', () => {
  const f = fixture();
  for (const cb of [...f.timers.values()]) cb();
  assert.equal(f.classes.has('np-first-frame-pending'), false);
});

test('restored cold tab is visible without waiting for absent Today request', () => {
  const f = fixture(false, false, 'storage');
  f.domReady();f.flushPaint();
  assert.equal(f.classes.has('np-first-frame-pending'),false);
  assert.equal(f.timers.size,0);
});

test('slow Today data no longer keeps the loaded navigation invisible for eight seconds', () => {
  const f = fixture();
  f.domReady();
  assert.equal(f.delays.at(-1), 750);
  assert.equal(f.classes.has('np-first-frame-pending'), true);
  assert.equal(f.timers.size, 1);
  for (const cb of [...f.timers.values()]) cb();
  assert.equal(f.classes.has('np-first-frame-pending'), false);
  f.todayReady();f.flushPaint();
  assert.equal(f.classes.has('np-first-frame-pending'), false);
});

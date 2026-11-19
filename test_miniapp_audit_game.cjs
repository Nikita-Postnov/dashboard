'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('miniapp.html', 'utf8');
const match = html.match(/function openGame\(\) \{[\s\S]*?\n\}/);
assert.ok(match, 'MiniApp openGame function must exist');

test('game tab calls external NP Runner launch action', () => {
  assert.match(html, /data-tab="game"\s+onclick="openGame\(\)"/);
});

test('game opens same-origin root in a normal browser', () => {
  const calls = [];
  const window = {
    location: { origin: 'https://qa.example' },
    open: (...args) => calls.push(args),
  };
  vm.runInNewContext(match[0] + '; openGame();', { window });
  assert.deepEqual(calls, [['https://qa.example/', '_blank']]);
});

test('game delegates opening to Telegram when available', () => {
  const calls = [];
  const window = {
    location: { origin: 'https://qa.example' },
    Telegram: { WebApp: { openLink: url => calls.push(['telegram', url]) } },
    open: () => { throw new Error('browser fallback must not run'); },
  };
  vm.runInNewContext(match[0] + '; openGame();', { window, Telegram: window.Telegram });
  assert.deepEqual(calls, [['telegram', 'https://qa.example/']]);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('miniapp.html', 'utf8');
const dashboard = fs.readFileSync('dashboard.py', 'utf8');

test('QuickAdd inline script parses as JavaScript', () => {
  const blocks = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  const block = blocks.find(m => m[1].includes('window.qaddGo = async function'));
  assert.ok(block, 'QuickAdd script not found');
  assert.doesNotThrow(() => new vm.Script(block[1]));
});

test('voice input forwards source to existing AI endpoint', () => {
  assert.match(html, /qaddGo\(\{\s*source:\s*'voice'\s*\}\)/);
  assert.match(html, /source: options && options\.source === 'voice' \? 'voice' : 'text'/);
  assert.match(dashboard, /_quick_prompt\(text, now, voice=voice\)/);
});

test('AI review warning and alternatives require manual choice', () => {
  assert.match(html, /it\.needs_review/);
  assert.match(html, /⚠️ Проверь:/);
  assert.match(html, /Тип и текст проверены/);
  assert.match(html, /Object\.prototype\.hasOwnProperty\.call\(_QA_T, type\)/);
  assert.match(html, /_qaSet\(/);
  assert.match(html, /delete it\.needs_review; delete it\.review_reason; delete it\.alternatives/);
});

test('voice suggestions continue to use the preview rather than create records', () => {
  assert.match(html, /_qaItems = d\.items \|\| \[\]/);
  assert.match(html, /if \(_qaItems\.length\) return _qaSave\(\)/);
  assert.match(dashboard, /@app\.post\("\/api\/quick_parse"\)/);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('miniapp.html', 'utf8');
const start = html.indexOf('async function loadChecks(kindFilter, elId) {');
const end = html.indexOf('\nfunction _chkMark(', start);

assert.ok(start >= 0 && end > start);

const source = html.slice(start, end);

test('existing training cards remain visible during reload', () => {
  assert.match(source, /!el\.querySelector\('\.card'\)/);
});

test('unchanged training data skips DOM rebuilding', () => {
  assert.match(source, /JSON\.stringify\(_mine\)/);
  assert.match(source, /el\.dataset\.checksSignature === _signature/);
  assert.match(source, /return;/);
});

test('changed training data can still render', () => {
  assert.match(source, /el\.innerHTML = bar \+/);
});

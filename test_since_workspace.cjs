const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const workspace = fs.readFileSync(path.join(__dirname, 'miniapp_workspace.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');

test('elapsed dates are a separately registered Today workspace block', () => {
  assert.match(html, /id="since-box"/);
  assert.match(html, /📆 С даты прошло/);
  assert.match(workspace, /'countdown','since','fx'/);
  assert.match(workspace, /'cd-box','since-box','fx-box'/);
  assert.match(workspace, /'Отсчёты','С даты прошло','Валюты'/);
  assert.match(workspace, /today\.hidden\.includes\(id\)/);
});

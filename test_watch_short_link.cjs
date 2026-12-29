const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('miniapp_watch.js', 'utf8');
const body = html.split('window.wtAdd = async function () {')[1]
  .split('window.wtCheck = async function', 1)[0];

test('короткие ссылки Ozon определяются до запроса', () => {
  assert.match(body, /ozon.*ru.*t/);
  assert.match(body, /Для Ozon нужна полная ссылка/);
  assert.ok(
    body.indexOf('Для Ozon нужна полная ссылка') <
    body.indexOf("var btn = document.getElementById('wt-add')")
  );
});

test('полные ссылки продолжают использовать браузерный режим', () => {
  assert.match(body, /price_kind:/);
  assert.match(body, /ozon.*ru.*product/);
});

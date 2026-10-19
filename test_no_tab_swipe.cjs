const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('miniapp.html', 'utf8');
const swipe = html.split('//НП: Горизонтальный свайп больше не переключает вкладки MiniApp.')[1]
  .split('let _toastTimer = null;')[0];

test('Горизонтальный свайп не переключает вкладки', () => {
  assert.doesNotMatch(html, /function _switchTabBy\(/);
  assert.doesNotMatch(html, /const _SWIPE_TABS\s*=/);
  assert.doesNotMatch(swipe, /showTab\(order\[/);
});

test('Вертикальное обновление сохранено', () => {
  assert.match(swipe, /function _pullRefresh\(/);
  assert.match(swipe, /touchstart/);
  assert.match(swipe, /touchend/);
  assert.match(swipe, /_pullRefresh\(\)/);
});

test('Свайп галереи сохранён', () => {
  assert.match(html, /onSwipe:function\(direction\)/);
});

test('Внутренняя навигация Назад сохранена', () => {
  assert.match(html, /NPBackNavigation\?\.visit\(tab\)/);
});

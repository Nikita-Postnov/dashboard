const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync('miniapp.html', 'utf8');
const start = html.indexOf('// Продолжаем нумерованные');
assert.ok(start > 0);
const script = html.slice(
  html.lastIndexOf('<script>', start) + 8,
  html.indexOf('</script>', start)
);

function check(before, expected) {
  const dom = new JSDOM(
    '<textarea id="qc-text"></textarea>',
    { runScripts: 'outside-only' }
  );
  try {
    const w = dom.window;
    w.eval(script);
    const input = w.document.getElementById('qc-text');
    input.value = before;
    input.setSelectionRange(before.length, before.length);
    input.dispatchEvent(new w.KeyboardEvent('keydown', {
      key: 'Enter', bubbles: true, cancelable: true
    }));
    assert.equal(input.value, expected);
  } finally {
    dom.window.close();
  }
}

test('Нумерованный список продолжается', () => {
  check('1. Первый', '1. Первый\n2. ');
  check('9) Девятый', '9) Девятый\n10) ');
});

test('Пустой пункт завершает нумерованный список', () => {
  check('1. Первый\n2. ', '1. Первый\n');
});

test('Маркированные списки продолжаются', () => {
  check('- Первый', '- Первый\n- ');
  check('* Первый', '* Первый\n* ');
  check('• Первый', '• Первый\n• ');
});

test('Пустой маркированный пункт завершается', () => {
  check('• Первый\n• ', '• Первый\n');
});

test('Стрелка вверх не скрывается внизу страницы', () => {
  assert.match(html, /btn\.style\.display = \(y > 300 && _tabOk\)/);
  assert.doesNotMatch(html, /_tabOk && !_atBottom/);
});

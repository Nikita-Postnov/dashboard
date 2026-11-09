// НП: Проверяем положение плавающих кнопок внизу вкладки «Система».
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const start = html.indexOf('(function floatingControlLayout() {');
const end = html.indexOf('\n})();', start);
assert.ok(start >= 0 && end > start, 'Алгоритм размещения должен существовать');
const code = html.slice(start, end + 6);

function mock(tab, width, scrollY, docHeight = 1200) {
  const height = 640;
  const callbacks = [];
  function element(id, left, top, w, h, shown = true) {
    const style = {left: left + 'px', top: top + 'px',
      display: shown ? 'block' : 'none', visibility: ''};
    return {
      id, style, dataset: {}, nodeType: 1, parentElement: null,
      classList: { contains() { return false; } },
      offsetWidth: w, offsetHeight: h,
      getBoundingClientRect() {
        const x = parseFloat(style.left), y = parseFloat(style.top);
        return {left: x, right: x + w, top: y, bottom: y + h, width: w, height: h};
      }
    };
  }
  const elements = new Map([
    ['qadd-fab', element('qadd-fab', 14, 400, 48, 48)],
    ['scroll-top', element('scroll-top', width - 58, 520, 44, 44)],
    ['fab', element('fab', width - 62, 570, 48, 48, false)],
    ['system-list', element('system-list', 0, 0, width, height)],
  ]);
  const root = {scrollHeight: docHeight, scrollTop: scrollY};
  const document = {
    body: {scrollHeight: docHeight},
    documentElement: root, scrollingElement: root,
    getElementById(id) { return elements.get(id) || null; },
    querySelectorAll() { return []; },
    addEventListener() {}
  };
  const window = {
    document, innerWidth: width, innerHeight: height, scrollY,
    addEventListener() {}, Telegram: null
  };
  class MutationObserver { observe() {} disconnect() {} }
  const ctx = {document, window, currentTab: tab, MutationObserver,
    getComputedStyle(el) { return el.style; },
    requestAnimationFrame(fn) { callbacks.push(fn); return 1; }};
  vm.runInNewContext(code, ctx);
  assert.equal(callbacks.length, 1);
  callbacks.shift()();
  return Object.fromEntries(['qadd-fab', 'scroll-top'].map(id => {
    const el = elements.get(id);
    return [id, {x: parseFloat(el.style.left), y: parseFloat(el.style.top),
      visible: el.style.visibility !== 'hidden'}];
  }));
}

test('Внизу Системы обе кнопки сдвинуты внутрь в свободную зону', () => {
  assert.match(html, /#system-list\s*\{\s*padding-bottom:calc\(48px/);
  const position = mock('system', 360, 560);
  assert.equal(position['qadd-fab'].x, 46);
  assert.equal(position['scroll-top'].x, 270);
  assert.equal(position['qadd-fab'].y, 572);
  assert.equal(position['scroll-top'].y, 576);
  assert.ok(position['qadd-fab'].visible && position['scroll-top'].visible);
});

test('До конца прокрутки Системы положение сохраняется прежним', () => {
  const position = mock('system', 360, 400);
  assert.equal(position['qadd-fab'].x, 14);
  assert.equal(position['qadd-fab'].y, 400);
  assert.equal(position['scroll-top'].x, 302);
});

test('На других вкладках новое правило не действует', () => {
  const position = mock('today', 360, 560);
  assert.equal(position['qadd-fab'].x, 14);
  assert.equal(position['qadd-fab'].y, 400);
  assert.equal(position['scroll-top'].x, 302);
});

test('На узком экране кнопки не сталкиваются', () => {
  const position = mock('system', 200, 560);
  assert.equal(position['qadd-fab'].x, 24);
  assert.equal(position['scroll-top'].x, 132);
  assert.ok(position['scroll-top'].x - (position['qadd-fab'].x + 48) >= 10);
});

test('Без прокрутки Системы обе кнопки остаются на прежних местах', () => {
  const position = mock('system', 360, 0, 640);
  assert.equal(position['qadd-fab'].x, 14);
  assert.equal(position['scroll-top'].x, 302);
});

test('Нижний зазор компактный, но кнопки не накрывают последнюю карточку', () => {
  const bottomPadding = Number(html.match(/#system-list\s*\{\s*padding-bottom:calc\((\d+)px/)[1]);
  const sectionMargin = 18, bodyBottom = 12;
  const buttonHeight = 48, bottomInset = 8, buttonOffset = 12;
  const gapToButton = bottomPadding + sectionMargin + bodyBottom -
    (buttonHeight + bottomInset + buttonOffset);
  assert.ok(gapToButton >= 8 && gapToButton <= 24, 'Зазор должен быть 8–24 px, получено ' + gapToButton);
});

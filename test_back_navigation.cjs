const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(__dirname + '/miniapp_back_navigation.js', 'utf8');
const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');

function setup() {
  let position = 0;
  let tab = 'today';
  let telegramClick;
  let closeCalls = 0;
  let blocked = false;
  const entries = [null];
  const events = {};
  const overlays = {};

  const window = {
    Telegram: { WebApp: { BackButton: {
      show() {}, hide() {}, onClick(fn) { telegramClick = fn; }
    } } },
    addEventListener(name, fn) { events[name] = fn; }
  };

  const history = {
    replaceState(value) { entries[position] = value; },
    pushState(value) {
      entries.splice(position + 1);
      entries.push(value);
      position++;
    },
    back() {
      if (position > 0) {
        position--;
        events.popstate({state: entries[position]});
      }
    },
    forward() {
      if (position + 1 < entries.length) {
        position++;
        events.popstate({state: entries[position]});
      }
    }
  };

  const document = {
    readyState: 'complete',
    body: {},
    getElementById(id) { return overlays[id] || null; }
  };

  window.showTab = function (value) {
    tab = value;
    window.NPBackNavigation.visit(value);
  };
  window.qcClose = function () {
    closeCalls++;
    if (!blocked) overlays['qc-overlay'].open = false;
  };

  vm.runInNewContext(source, {window, history, document});

  return {
    nav: window.NPBackNavigation,
    visit: window.showTab,
    browserBack: history.back,
    browserForward: history.forward,
    telegramBack() { telegramClick(); },
    openEditor(isBlocked = false) {
      blocked = isBlocked;
      overlays['qc-overlay'] = {
        open: true,
        classList: { contains(name) {
          return name === 'show' && overlays['qc-overlay'].open;
        }}
      };
    },
    get tab() { return tab; },
    get closeCalls() { return closeCalls; },
    get position() { return position; }
  };
}

test('История вкладок: два перехода назад', () => {
  const f = setup();
  f.visit('notes');
  f.visit('shop');
  f.browserBack();
  assert.equal(f.tab, 'notes');
  f.browserBack();
  assert.equal(f.tab, 'today');
  assert.equal(f.nav.depth, 0);
});

test('Браузерная кнопка вперёд восстанавливает вкладку', () => {
  const f = setup();
  f.visit('notes');
  f.visit('shop');
  f.browserBack();
  f.browserForward();
  assert.equal(f.tab, 'shop');
  assert.equal(f.nav.depth, 2);
});

test('Telegram BackButton возвращает по истории', () => {
  const f = setup();
  f.visit('notes');
  f.telegramBack();
  assert.equal(f.tab, 'today');
});

test('Редактор закрывается раньше вкладки', () => {
  const f = setup();
  f.visit('notes');
  f.openEditor();
  f.browserBack();
  assert.equal(f.closeCalls, 1);
  assert.equal(f.position, 1);
  assert.equal(f.tab, 'notes');
  f.browserBack();
  assert.equal(f.tab, 'today');
});

test('Заблокированный редактор остаётся открыт', () => {
  const f = setup();
  f.visit('notes');
  f.openEditor(true);
  f.browserBack();
  assert.equal(f.tab, 'notes');
  assert.equal(f.position, 1);
  assert.equal(f.nav.depth, 1);
  assert.equal(f.closeCalls, 1);
});

test('Повторное открытие вкладки не увеличивает историю', () => {
  const f = setup();
  f.visit('notes');
  f.visit('notes');
  assert.equal(f.nav.depth, 1);
});

test('Корневой экран не добавляет лишнюю запись истории', () => {
  const f = setup();
  assert.equal(f.position, 0);
  assert.equal(f.nav.depth, 0);
});

test('Навигация встроена в HTML и подключена к showTab', () => {
  assert.match(html, /window\.NPBackNavigation\?\.visit\(tab\)/);
  assert.match(html, /npcoreMiniappNavigation/);
  assert.equal((html.match(/npcoreMiniappNavigation/g) || []).length, 1);
});

//НП: Последняя вкладка после перезапуска становится корнем истории.
test('Восстановленная вкладка является начальной', () => {
  const f = setup();
  f.nav.setInitialTab('notes');
  f.visit('notes');
  assert.equal(f.nav.depth, 0);
  f.visit('shop');
  assert.equal(f.nav.depth, 1);
  f.browserBack();
  assert.equal(f.tab, 'notes');
  assert.equal(f.nav.depth, 0);
});

test('Начальная вкладка присутствует в HTML-загрузке', () => {
  assert.match(
    fs.readFileSync(__dirname + '/miniapp.html', 'utf8'),
    /NPBackNavigation\?\.setInitialTab\(window\._appUpdRestore\.tab\)/
  );
});

//НП: Проверяем безопасную обработку динамических окон.
test('Навигация распознаёт динамические окна', () => {
  assert.match(source, /\.workspace-sheet/);
  assert.match(source, /#attach-lightbox/);
  assert.match(source, /#tpl-overlay/);
});

test('Закрытие динамических окон вызывает штатную кнопку', () => {
  assert.match(source, /close\.click\(\)/);
  assert.doesNotMatch(
    source.slice(
      source.indexOf('function closeEditor()'),
      source.indexOf('function restore(')
    ),
    /node\.remove\(\)|node\.style\.display\s*=/
  );
});

test('Навигация следит за добавлением динамических окон', () => {
  assert.match(source, /childList:\s*true/);
  assert.match(source, /attributeFilter:\s*\['class', 'style'\]/);
});

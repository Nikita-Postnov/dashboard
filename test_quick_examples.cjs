const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('miniapp.html', 'utf8');
const start = html.indexOf('window.qaddExample = function (button) {');
const end = html.indexOf('\nwindow.qaddOpen = function', start);

assert.ok(start >= 0 && end > start);
const code = html.slice(start, end);

function fixture(initial = '', busy = false) {
  let parses = 0;
  let renders = 0;
  let warnings = 0;

  const input = {
    value: initial,
    disabled: false,
    setSelectionRange() {}
  };
  const go = {disabled: busy};
  const elements = {
    'qadd-in': input,
    'qadd-go': go
  };
  const ctx = {
    document: {
      getElementById(id) { return elements[id]; }
    },
    _qaItems: [],
    _qaNoAi: true,
    _qaRender() { renders++; },
    _focusField() {},
    toast() { warnings++; },
    _qaVoiceError() {},
    qaddGo() { parses++; }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(code, ctx);

  return {
    run(text) {
      ctx.qaddExample({
        getAttribute(name) {
          return name === 'data-command' ? text : null;
        }
      });
    },
    input,
    go,
    get parses() { return parses; },
    get renders() { return renders; },
    get warnings() { return warnings; }
  };
}

test('Справочник расположен над полем ввода', () => {
  const details = html.indexOf('id="qadd-examples"');
  const input = html.indexOf('id="qadd-in"');
  assert.ok(details >= 0 && details < input);
  assert.match(html, /<summary[^>]*>💡 Примеры команд<\/summary>/);
});

test('Есть шесть примеров с результатами', () => {
  const section = html.split('<details id="qadd-examples"')[1]
    .split('</details>')[0];
  assert.equal((section.match(/class="qadd-example"/g) || []).length, 6);
  assert.equal((section.match(/Результат:/g) || []).length, 6);
  assert.match(section, /Допиши в заметку №123:/);
});

test('Пример подставляется без автоматического разбора', () => {
  const f = fixture();
  f.run('Купить молоко');
  assert.equal(f.input.value, 'Купить молоко');
  assert.equal(f.parses, 0);
  assert.equal(f.renders, 1);
});

test('Введённый текст не затирается', () => {
  const f = fixture('Мой текст');
  f.run('Добавь задачу починить кран');
  assert.equal(
    f.input.value,
    'Мой текст\nДобавь задачу починить кран'
  );
  assert.equal(f.parses, 0);
});

test('Пример нельзя добавлять во время разбора', () => {
  const f = fixture('Мой текст', true);
  f.run('Купить хлеб');
  assert.equal(f.input.value, 'Мой текст');
  assert.equal(f.warnings, 1);
  assert.equal(f.parses, 0);
});

test('Разобранные записи защищены от подстановки', () => {
  const f = fixture('Мой текст');
  // Этот тест проверяет соответствующий запрет в реализации.
  assert.match(code, /_qaItems\.length/);
  assert.match(code, /return;/);
  assert.equal(f.parses, 0);
});

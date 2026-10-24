const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync('miniapp.html', 'utf8');
const a = html.indexOf('function _patchTodayCardChildren(');
const b = html.indexOf('async function loadToday()', a);
assert.ok(a > 0 && b > a);

function setup() {
  const dom = new JSDOM('<div id="today-list"></div>', {
    runScripts: 'outside-only'
  });
  dom.window.eval(html.slice(a, b));
  const host = dom.window.document.getElementById('today-list');

  function markup(items) {
    const cards = items.map(([id, value]) =>
      `<div class="today-card" onclick="showTab('todos',${id})">${value}</div>`
    ).join('');
    return `<div class="today-sec" data-workspace-block="todos">` +
      `<div class="today-sec-hd">Задачи</div>${cards}</div>` +
      `<div class="today-sec" data-workspace-block="reminders">` +
      `<div class="today-sec-hd">Напоминания</div></div>`;
  }
  const patch = items => dom.window._patchTodayDOM(host, markup(items));
  const card = id => host.querySelector(
    `.today-card[onclick="showTab('todos',${id})"]`
  );
  return {dom, host, patch, card};
}

test('изменение задачи сохраняет соседнюю карточку', () => {
  const f = setup();
  try {
    f.patch([[1,'А'],[2,'Б']]);
    const first = f.card(1), second = f.card(2);
    const reminders = f.host.children[1];
    f.patch([[1,'А изменена'],[2,'Б']]);
    assert.notEqual(f.card(1), first);
    assert.equal(f.card(2), second);
    assert.equal(f.host.children[1], reminders);
  } finally {f.dom.window.close();}
});

test('локальное состояние карточки не теряется', () => {
  const f = setup();
  try {
    f.patch([[1,'А'],[2,'Б']]);
    const second = f.card(2);
    second.dataset.expanded = 'yes';
    second.style.maxHeight = 'none';
    f.patch([[1,'Изменено'],[2,'Б']]);
    assert.equal(f.card(2), second);
    assert.equal(second.dataset.expanded, 'yes');
    assert.equal(second.style.maxHeight, 'none');
  } finally {f.dom.window.close();}
});

test('удаление задачи сохраняет оставшуюся карточку', () => {
  const f = setup();
  try {
    f.patch([[1,'А'],[2,'Б']]);
    const first = f.card(1);
    f.patch([[1,'А']]);
    assert.equal(f.card(1), first);
    assert.equal(f.card(2), null);
  } finally {f.dom.window.close();}
});

test('повторные обновления сохраняют неизменившийся DOM', () => {
  const f = setup();
  try {
    f.patch([[1,'А'],[2,'Б']]);
    const second = f.card(2);
    f.patch([[1,'В'],[2,'Б']]);
    f.patch([[1,'Г'],[2,'Б']]);
    assert.equal(f.card(2), second);
  } finally {f.dom.window.close();}
});

test('изменение порядка карточек сохраняет их идентичность', () => {
  const f = setup();
  try {
    f.patch([[1,'А'],[2,'Б']]);
    const first = f.card(1), second = f.card(2);
    f.patch([[2,'Б'],[1,'А']]);
    assert.equal(f.card(1), first);
    assert.equal(f.card(2), second);
    assert.equal(f.host.querySelectorAll('.today-card')[0], second);
  } finally {f.dom.window.close();}
});

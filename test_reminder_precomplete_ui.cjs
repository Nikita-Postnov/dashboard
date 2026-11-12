// НП: Проверяем UI предварительного выполнения без запуска Telegram.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const start = html.indexOf('const _remPrecompletePending = new Set();');
const end = html.indexOf('async function skipRem(id) {', start);
assert.ok(start >= 0 && end > start);
const script = html.slice(start, end);

function fixture(reply = {ok: true}) {
  const dom = new JSDOM('<!doctype html><input type="checkbox" id="check">', {
    url: 'https://npcore.test', runScripts: 'dangerously'
  });
  const w = dom.window, calls = [], toasts = [];
  w.toast = message => toasts.push(String(message));
  w.loadReminders = async () => { calls.push({refresh: true}); };
  w.fetch = async (path, options) => {
    calls.push({path, options});
    return {
      ok: !reply.status || reply.status < 400,
      json: async () => reply,
    };
  };
  w.eval(script);
  return {dom, w, calls, toasts, checkbox: w.document.getElementById('check')};
}

test('карточка показывает галочку для разового и повторяющегося', () => {
  assert.match(html, /Отметить выполненным заранее/);
  assert.match(html, /r\.precompleted_due_ts/);
  assert.match(html, /const _advanceAllowed = \['once','every','weekdays','weekly','monthly','yearly','multi_weekly'\]/);
  assert.match(html, /onchange="setRemPrecompleted\(/);
  assert.match(html, /r\.status === 'completed'/);
});

test('галочка отправляет выбранный срок и отображает успех', async () => {
  const f = fixture();
  try {
    f.checkbox.checked = true;
    await f.w.setRemPrecompleted(9, true, 1893456000, null, f.checkbox);
    const req = f.calls.find(x => x.path);
    assert.equal(req.path, '/api/reminders/9/precomplete');
    assert.equal(req.options.method, 'POST');
    assert.deepEqual(JSON.parse(req.options.body), {
      completed: true,
      expected_next_run_utc_ts: 1893456000,
      expected_precompleted_due_ts: null,
    });
    assert.ok(f.calls.some(x => x.refresh));
    assert.ok(f.toasts.some(x => x.includes('Выполнено заранее')));
  } finally {
    f.dom.window.close();
  }
});

test('снятие галочки восстанавливает конкретное срабатывание', async () => {
  const f = fixture();
  try {
    await f.w.setRemPrecompleted(9, false, 1894060800, 1893456000, f.checkbox);
    const req = f.calls.find(x => x.path);
    assert.deepEqual(JSON.parse(req.options.body), {
      completed: false,
      expected_next_run_utc_ts: 1894060800,
      expected_precompleted_due_ts: 1893456000,
    });
    assert.ok(f.toasts.some(x => x.includes('восстановлено')));
  } finally {
    f.dom.window.close();
  }
});

test('при конфликте галочка возвращается в исходное состояние', async () => {
  const f = fixture({ok: false, status: 409, error: 'Расписание изменилось'});
  try {
    f.checkbox.checked = true;
    await f.w.setRemPrecompleted(9, true, 1893456000, null, f.checkbox);
    assert.equal(f.checkbox.checked, false);
    assert.equal(f.checkbox.disabled, false);
    assert.ok(f.toasts.some(x => x.includes('Расписание изменилось')));
  } finally {
    f.dom.window.close();
  }
});

test('календарные повторения не отключаются целиком', () => {
  assert.match(html, /Следующее повторение сохранено/);
  assert.match(html, /precomplete:'Выполнено заранее'/);
  assert.match(html, /undo_precomplete:'Снята отметка выполнения'/);
});

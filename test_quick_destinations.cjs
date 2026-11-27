const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const start = html.indexOf('var _qaItems = [];');
const source = html.slice(start, html.indexOf('</script>', start));
const target = { id: 7, preview: 'Исходный текст <не разметка>', version: 'a'.repeat(64) };

function fixture(handler) {
  const elements = new Map();
  for (const id of ['qadd-ov', 'qadd-in', 'qadd-qr', 'qadd-go', 'qadd-items', 'qadd-mic', 'qa-confirm-0']) {
    const classes = new Set();
    elements.set(id, {
      id, value: '', innerHTML: '', textContent: '', disabled: false, checked: false, style: {}, focus() {},
      classList: { add(name) { classes.add(name); }, remove(name) { classes.delete(name); }, contains(name) { return classes.has(name); } },
    });
  }
  const calls = [];
  const runtime = {
    document: { readyState: 'loading', getElementById(id) { return elements.get(id); }, addEventListener() {} },
    crypto: crypto.webcrypto,
    _focusField() {},
    setTimeout() {}, currentTab: 'system', _qrAny() { return false; }, toast() {},
    escHtml(value) { return String(value).replace(/[&<>"']/g, symbol => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[symbol]); },
    fetch: async (url, options) => {
      const body = options && options.body ? JSON.parse(options.body) : null;
      calls.push({ url, body });
      return handler ? handler(url, body) : response({ ok: true });
    },
  };
  runtime.window = runtime;
  vm.createContext(runtime);
  vm.runInContext(source, runtime);
  runtime.qaddOpen();
  return { runtime, elements, calls };
}

function response(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

function appendItem(changes = {}) {
  return { type: 'note_append', note_id: 7, text: 'Добавление\nВторой абзац', targets: [target], ...changes };
}

test('shared destination loads lazily and ignores invitations', async () => {
  const state = fixture(() => response({ ok: true, lists: [{ id: 12, title: 'Продукты <семья>' }], invites: [{ id: 77, title: 'Приглашение' }] }));
  assert.equal(state.calls.length, 0);
  state.runtime._qaItems = [{ type: 'shop', text: 'Хлеб' }];
  await state.runtime._qaSet(0, 'type', 'shared');
  assert.equal(state.calls[0].url, '/api/shared');
  assert.equal(state.runtime._qaItems[0].shared_id, undefined);
  assert.match(state.elements.get('qadd-items').innerHTML, /Продукты &lt;семья&gt;/);
  assert.doesNotMatch(state.elements.get('qadd-items').innerHTML, /Приглашение/);
  state.runtime._qaSet(0, 'shared_id', '12');
  await state.runtime.qaddGo();
  assert.equal(state.calls[1].url, '/api/shared/12/items');
  assert.equal(state.calls[1].body.text, 'Хлеб');
});

test('shared destination requires explicit available list selection', async () => {
  const state = fixture();
  state.runtime._qaSharedLists = [{ id: 12, title: 'Продукты' }];
  state.runtime._qaItems = [{ type: 'shared', text: 'Хлеб' }];
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 0);
  assert.match(state.runtime._qaItems[0].err, /Выбрать/);
  state.runtime._qaSet(0, 'shared_id', '99');
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 0);
  assert.equal(state.runtime._qaItems.length, 1);
});

test('empty lists and loading failures are visible without discarding draft', async () => {
  let fail = false;
  const state = fixture(() => fail ? response({ error: 'Недоступно' }, 503) : response({ ok: true, lists: [] }));
  state.runtime._qaItems = [{ type: 'shared', text: 'Хлеб' }];
  await state.runtime._qaLoadShared();
  assert.match(state.elements.get('qadd-items').innerHTML, /Нет общих списков/);
  fail = true;
  await state.runtime._qaLoadShared();
  assert.match(state.elements.get('qadd-items').innerHTML, /Недоступно/);
  assert.equal(state.runtime._qaItems[0].text, 'Хлеб');
});

test('removed membership rejects save and retains selection and text', async () => {
  const state = fixture(() => response({ detail: 'Нет доступа к списку' }, 403));
  state.runtime._qaSharedLists = [{ id: 12, title: 'Продукты' }];
  state.runtime._qaItems = [{ type: 'shared', text: 'Хлеб', shared_id: 12 }];
  await state.runtime.qaddGo();
  state.runtime.qaddClose(); state.runtime.qaddOpen();
  assert.equal(state.runtime._qaItems[0].shared_id, 12);
  assert.equal(state.runtime._qaItems[0].text, 'Хлеб');
  assert.match(state.runtime._qaItems[0].err, /Нет доступа/);
  assert.equal(state.calls.length, 1);
});

test('multiple shared items are saved to their explicitly selected lists', async () => {
  const state = fixture();
  state.runtime._qaSharedLists = [{ id: 12, title: 'Первый' }, { id: 13, title: 'Второй' }];
  state.runtime._qaItems = [{ type: 'shared', text: 'Хлеб', shared_id: 12 }, { type: 'shared', text: 'Яблоки', shared_id: 13 }];
  await state.runtime.qaddGo();
  assert.deepEqual(state.calls.map(call => call.url), ['/api/shared/12/items', '/api/shared/13/items']);
});

test('direct append parsing shows target without misleading AI failure message', async () => {
  const state = fixture(() => response({ ok: true, ai: false, direct: true, items: [appendItem()] }));
  state.elements.get('qadd-in').value = 'Допиши в заметку №7: тест';
  await state.runtime.qaddGo();
  assert.equal(state.runtime._qaNoAi, false);
  assert.match(state.elements.get('qadd-items').innerHTML, /Заметка №7/);
  assert.match(state.elements.get('qadd-items').innerHTML, /&lt;не разметка&gt;/);
  assert.doesNotMatch(state.elements.get('qadd-items').innerHTML, /ИИ не ответил/);
});

test('append requires explicit confirmation and never uses note creation', async () => {
  const state = fixture();
  state.runtime._qaItems = [appendItem()];
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 0);
  assert.match(state.runtime._qaItems[0].err, /Подтверди/);
  state.runtime._qaSet(0, 'confirmed', true, true);
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].url, '/api/notes/7/append');
  assert.equal(state.calls[0].body.version, target.version);
  assert.equal(state.calls[0].body.confirmed, true);
  assert.equal(state.calls[0].body.text, 'Добавление\nВторой абзац');
  assert.match(state.calls[0].body.request_id, /^[a-f0-9]{32}$/);
});

test('tag results never select a note automatically even for one candidate', async () => {
  const state = fixture();
  state.runtime._qaItems = [appendItem({ note_id: undefined, tag: 'Соня', targets: [target], confirmed: true })];
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 0);
  assert.match(state.elements.get('qadd-items').innerHTML, /Выбрать заметку/);
  state.runtime._qaSet(0, 'note_id', '7');
  assert.equal(state.runtime._qaItems[0].confirmed, false);
});

test('missing target or invalid type never creates a new note', async () => {
  for (const item of [appendItem({ targets: [], confirmed: true }), { type: 'unknown', text: 'Не создавать' }]) {
    const state = fixture();
    state.runtime._qaItems = [item];
    await state.runtime.qaddGo();
    assert.equal(state.calls.length, 0);
    assert.equal(state.runtime._qaItems.length, 1);
  }
});

test('text and target changes reset confirmation and retry identity', () => {
  const state = fixture();
  state.runtime._qaItems = [appendItem({ confirmed: true, request_id: 'old-request-123456' })];
  state.elements.get('qa-confirm-0').checked = true;
  state.runtime._qaSet(0, 'text', 'Другой текст', true);
  assert.equal(state.runtime._qaItems[0].confirmed, false);
  assert.equal(state.elements.get('qa-confirm-0').checked, false);
  assert.equal(state.runtime._qaItems[0].request_id, null);
  state.runtime._qaSet(0, 'confirmed', true, true);
  state.runtime._qaSet(0, 'note_id', '88', true);
  assert.equal(state.runtime._qaItems[0].confirmed, false);
  assert.doesNotMatch(state.elements.get('qadd-items').innerHTML, /Заметка №7/);
});

test('ambiguous tag selection shows selected real ID and not the first result', async () => {
  const state = fixture();
  state.runtime._qaItems = [appendItem({ note_id: undefined, tag: 'Соня', targets: [{ ...target, id: 88, preview: 'Другая заметка' }, target] })];
  state.runtime._qaSet(0, 'note_id', '7');
  assert.match(state.elements.get('qadd-items').innerHTML, /Заметка №7/);
  state.runtime._qaSet(0, 'confirmed', true, true);
  await state.runtime.qaddGo();
  assert.equal(state.calls[0].url, '/api/notes/7/append');
});

test('refresh obtains a new preview and requires fresh confirmation', async () => {
  const state = fixture(() => response({ ok: true, items: [{ ...target, preview: 'Изменено', version: 'b'.repeat(64) }] }));
  state.runtime._qaItems = [appendItem({ confirmed: true })];
  await state.runtime._qaCheckNote(0);
  assert.equal(state.calls[0].url, '/api/quick_notes?note_id=7');
  assert.equal(state.runtime._qaItems[0].confirmed, false);
  assert.equal(state.runtime._qaItems[0].targets[0].version, 'b'.repeat(64));
  assert.match(state.elements.get('qadd-items').innerHTML, /Изменено/);
});

test('late lookup response cannot restore an old target after ID edit', async () => {
  let respond;
  const state = fixture(() => new Promise(resolve => { respond = resolve; }));
  state.runtime._qaItems = [appendItem()];
  const checking = state.runtime._qaCheckNote(0);
  state.runtime._qaSet(0, 'note_id', '88', true);
  respond(response({ ok: true, items: [target] }));
  await checking;
  assert.equal(state.runtime._qaItems[0].targets.length, 0);
  assert.equal(state.runtime._qaItems[0].confirmed, false);
});

test('late lookup response cannot modify a replaced draft', async () => {
  let respond;
  const state = fixture(() => new Promise(resolve => { respond = resolve; }));
  state.runtime._qaItems = [appendItem()];
  const checking = state.runtime._qaCheckNote(0);
  state.runtime._qaItems = [{ type: 'note', text: 'Новый черновик' }];
  respond(response({ ok: true, items: [target] }));
  await checking;
  assert.equal(state.runtime._qaItems[0].targets, undefined);
  assert.equal(state.runtime._qaItems[0].text, 'Новый черновик');
});

test('lost response retries with the same idempotency key and retains draft', async () => {
  let failed = true;
  const state = fixture(() => {
    if (failed) throw new Error('Потерян ответ');
    return response({ ok: true, duplicate: true });
  });
  state.runtime._qaItems = [appendItem({ confirmed: true })];
  await state.runtime.qaddGo();
  state.runtime.qaddClose(); state.runtime.qaddOpen();
  const requestId = state.calls[0].body.request_id;
  assert.equal(state.runtime._qaItems[0].request_id, requestId);
  assert.equal(state.runtime._qaItems[0].confirmed, true);
  failed = false;
  await state.runtime.qaddGo();
  assert.equal(state.calls[1].body.request_id, requestId);
  assert.equal(state.runtime._qaItems.length, 0);
});

test('pending save blocks repeat actions and changes', async () => {
  let respond;
  const state = fixture(() => new Promise(resolve => { respond = resolve; }));
  state.runtime._qaItems = [appendItem({ confirmed: true })];
  const saving = state.runtime.qaddGo();
  assert.equal(state.elements.get('qadd-in').disabled, true);
  state.runtime._qaSet(0, 'text', 'Не заменить', true);
  state.runtime._qaDel(0);
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 1);
  assert.equal(state.runtime._qaItems[0].text, 'Добавление\nВторой абзац');
  respond(response({ ok: true }));
  await saving;
  assert.equal(state.elements.get('qadd-in').disabled, false);
});


test('read-only assistant answer is escaped and never creates a record', async () => {
  const state = fixture(() => response({ ok: true, direct: true, items: [], answer: {
    title: 'Задачи', lines: ['<img src=x onerror=alert(1)>'], count: 1, section: 'todos'
  }}));
  state.elements.get('qadd-in').value = 'Какие задачи у меня на сегодня?';
  await state.runtime.qaddGo();
  assert.equal(state.calls[0].body.assistant_queries, true);
  assert.equal(state.runtime._qaItems.length, 0);
  assert.match(state.elements.get('qadd-items').innerHTML, /&lt;img/);
  assert.match(state.elements.get('qadd-items').innerHTML, /Всего записей: 1/);
  assert.doesNotMatch(state.elements.get('qadd-items').innerHTML, /<img/);
  assert.notEqual(state.elements.get('qadd-go').textContent, 'Сохранить');
  await state.runtime.qaddGo();
  assert.deepEqual(state.calls.map(x => x.url), ['/api/quick_parse', '/api/quick_parse']);
  state.runtime._qaResetParsed();
  assert.equal(state.elements.get('qadd-items').innerHTML, '');
});

function taskChangeAnswer() {
  return { ok: true, direct: true, items: [], answer: { title: 'Предпросмотр', section: 'mutation',
    lines: ['Задача №7: Тест', 'Было: Не выполнена', 'Станет: Выполнена'], count: 3,
    change: { type: 'todo', action: 'done', value: true, ids: [7], expected: [{ id: 7, revision: 'a'.repeat(64) }] } } };
}
test('task change preview does not write until separate confirmation', async () => {
  const state = fixture(url => response(url === '/api/quick_parse' ? taskChangeAnswer() : { ok: true, count: 1 }));
  state.elements.get('qadd-in').value = 'Выполни задачу №7';
  await state.runtime.qaddGo();
  assert.deepEqual(state.calls.map(x => x.url), ['/api/quick_parse']);
  assert.match(state.elements.get('qadd-items').innerHTML, /Подтвердить изменение/);
  await state.runtime._qaApplyChange();
  assert.deepEqual(state.calls.map(x => x.url), ['/api/quick_parse', '/api/records/bulk']);
  assert.deepEqual(state.calls[1].body, taskChangeAnswer().answer.change);
  await state.runtime._qaApplyChange();
  assert.equal(state.calls.length, 2);
});
test('edited or closed task preview cannot be applied', async () => {
  const state = fixture(() => response(taskChangeAnswer()));
  state.elements.get('qadd-in').value = 'Выполни задачу №7';
  await state.runtime.qaddGo();
  state.elements.get('qadd-in').value = 'Другая команда';
  await state.runtime._qaApplyChange();
  assert.equal(state.calls.length, 1);
  state.runtime.qaddClose();
  state.runtime.qaddOpen({ autoVoice: false });
  await state.runtime._qaApplyChange();
  assert.equal(state.calls.length, 1);
});
test('conflict clears task preview without silently retrying a write', async () => {
  const state = fixture(url => url === '/api/quick_parse' ? response(taskChangeAnswer()) : response({ detail: 'Конфликт' }, 409));
  state.elements.get('qadd-in').value = 'Выполни задачу №7';
  await state.runtime.qaddGo();
  await state.runtime._qaApplyChange();
  await state.runtime._qaApplyChange();
  assert.equal(state.calls.length, 2);
  assert.equal(state.elements.get('qadd-in').value, 'Выполни задачу №7');
  assert.doesNotMatch(state.elements.get('qadd-items').innerHTML, /Подтвердить изменение/);
});


function reminderChangeAnswer(action = 'pause_until') {
  return { ok: true, direct: true, items: [], answer: { title: 'Предпросмотр изменения напоминания',
    section: 'mutation', lines: ['Напоминание №42: Совещание', 'Разовое; состояние: Активно',
      'Текущее срабатывание: 28.11.2026 10:00', 'Действие: Приостановить до 30.11.2026 09:00'],
    count: 4, change: { type: 'reminder', id: 42, action,
      value: action === 'pause_until' ? 1796022000 : null, expected_revision: 'b'.repeat(64) } } };
}
test('reminder change preview does not write until separate confirmation', async () => {
  const state = fixture(url => response(url === '/api/quick_parse' ? reminderChangeAnswer() : { ok: true }));
  state.elements.get('qadd-in').value = 'Приостанови напоминание о совещании до понедельника';
  await state.runtime.qaddGo();
  assert.deepEqual(state.calls.map(x => x.url), ['/api/quick_parse']);
  assert.match(state.elements.get('qadd-items').innerHTML, /Подтвердить изменение/);
  await state.runtime._qaApplyChange();
  assert.deepEqual(state.calls.map(x => x.url), ['/api/quick_parse', '/api/quick_reminders/apply']);
  assert.deepEqual(state.calls[1].body, reminderChangeAnswer().answer.change);
  await state.runtime._qaApplyChange();
  assert.equal(state.calls.length, 2);
});
test('edited or closed reminder preview cannot be applied', async () => {
  const state = fixture(() => response(reminderChangeAnswer()));
  state.elements.get('qadd-in').value = 'Приостанови напоминание о совещании';
  await state.runtime.qaddGo();
  state.elements.get('qadd-in').value = 'Другая команда';
  await state.runtime._qaApplyChange();
  assert.equal(state.calls.length, 1);
  state.runtime.qaddClose();
  state.runtime.qaddOpen({ autoVoice: false });
  await state.runtime._qaApplyChange();
  assert.equal(state.calls.length, 1);
});
test('reminder conflict clears confirmation and preserves the command', async () => {
  const state = fixture(url => url === '/api/quick_parse' ? response(reminderChangeAnswer()) : response({ error: 'Напоминание изменилось' }, 409));
  state.elements.get('qadd-in').value = 'Приостанови напоминание о совещании';
  await state.runtime.qaddGo();
  await state.runtime._qaApplyChange();
  await state.runtime._qaApplyChange();
  assert.equal(state.calls.length, 2);
  assert.equal(state.elements.get('qadd-in').value, 'Приостанови напоминание о совещании');
  assert.doesNotMatch(state.elements.get('qadd-items').innerHTML, /Подтвердить изменение/);
});

test('task rename uses existing versioned confirmation and escapes text', async () => {
  const answer = taskChangeAnswer();
  answer.answer.change.action = 'text';
  answer.answer.change.value = '<Новое название>';
  answer.answer.lines = ['Было: Тест', 'Станет: <Новое название>'];
  const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok: true, count: 1}));
  state.elements.get('qadd-in').value = 'Переименуй задачу №7 в «<Новое название>»';
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 1);
  assert.match(state.elements.get('qadd-items').innerHTML, /&lt;Новое название&gt;/);
  await state.runtime._qaApplyChange();
  assert.deepEqual(state.calls.map(x => x.url), ['/api/quick_parse', '/api/records/bulk']);
  assert.deepEqual(state.calls[1].body, answer.answer.change);
});
test('clearing deadline keeps null through confirmation', async () => {
  const answer = taskChangeAnswer();
  answer.answer.change.action = 'deadline_at';
  answer.answer.change.value = null;
  const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok: true, count: 1}));
  state.elements.get('qadd-in').value = 'Убери срок задачи №7';
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 1);
  await state.runtime._qaApplyChange();
  assert.equal(state.calls[1].body.value, null);
});

test('reminder rename is escaped and applied only after confirmation', async () => {
  const answer = reminderChangeAnswer('rename');
  answer.answer.change.value = '<Новый текст>';
  answer.answer.lines = ['Было: Совещание', 'Станет: <Новый текст>'];
  const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok: true}));
  state.elements.get('qadd-in').value = 'Переименуй напоминание №42 в «<Новый текст>»';
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 1);
  assert.match(state.elements.get('qadd-items').innerHTML, /&lt;Новый текст&gt;/);
  await state.runtime._qaApplyChange();
  assert.deepEqual(state.calls.map(x => x.url), ['/api/quick_parse', '/api/quick_reminders/apply']);
  assert.deepEqual(state.calls[1].body, answer.answer.change);
});

test('recurrence preview requires confirmation and preserves structured schedule', async () => {
  const answer = reminderChangeAnswer('set_recurrence');
  answer.answer.change.value = {kind:'multi_weekly',weekday_time_hhmm:'0,1,2,3,4,5,6|09:00',interval_seconds:null,anchor:1795770000,next_run_utc_ts:1795845600};
  answer.answer.lines = ['Было: Разовое','Станет: Ежедневно в 09:00 МСК'];
  const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok:true}));
  state.elements.get('qadd-in').value = 'Измени периодичность напоминания №42 на каждый день в 09:00';
  await state.runtime.qaddGo();
  assert.equal(state.calls.length,1);
  await state.runtime._qaApplyChange();
  assert.deepEqual(state.calls.map(x => x.url), ['/api/quick_parse','/api/quick_reminders/apply']);
  assert.deepEqual(state.calls[1].body,answer.answer.change);
});

test('note text edit uses versioned confirmation and escapes the preview', async () => {
  const answer = taskChangeAnswer();
  answer.answer.change.type = 'note';
  answer.answer.change.action = 'note_text';
  answer.answer.change.value = '<Новая заметка>';
  answer.answer.lines = ['Было: Тест', 'Станет: <Новая заметка>'];
  const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok: true,count:1}));
  state.elements.get('qadd-in').value = 'Измени текст заметки №7 на «<Новая заметка>»';
  await state.runtime.qaddGo();
  assert.equal(state.calls.length,1);
  assert.match(state.elements.get('qadd-items').innerHTML,/&lt;Новая заметка&gt;/);
  await state.runtime._qaApplyChange();
  assert.deepEqual(state.calls.map(x=>x.url),['/api/quick_parse','/api/records/bulk']);
  assert.deepEqual(state.calls[1].body,answer.answer.change);
});

test('expense change is posted only after confirmation to dedicated route', async () => {
  const answer = reminderChangeAnswer();
  answer.answer.change = {type:'expense',id:42,action:'amount',value:'1500.25',expected_revision:'b'.repeat(64)};
  answer.answer.lines = ['Было: 400 ₽','Станет: 1500,25 ₽'];
  const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok:true,count:1}));
  state.elements.get('qadd-in').value = 'Измени сумму расхода №42 на 1500,25 рублей';
  await state.runtime.qaddGo();
  assert.equal(state.calls.length,1);
  await state.runtime._qaApplyChange();
  assert.deepEqual(state.calls.map(x=>x.url),['/api/quick_parse','/api/quick_expenses/apply']);
  assert.deepEqual(state.calls[1].body,answer.answer.change);
});

test('colleague edit requires confirmation and uses the existing card version', async () => {
  const answer = reminderChangeAnswer();
  answer.answer.change = {type:'colleague',id:42,action:'position',value:'Инженер <QA>',version:3};
  answer.answer.lines = ['Было: Тестировщик','Станет: Инженер <QA>'];
  const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok:true,count:1}));
  state.elements.get('qadd-in').value = 'Измени должность коллеги №42 на «Инженер <QA>»';
  await state.runtime.qaddGo();
  assert.equal(state.calls.length,1);
  assert.match(state.elements.get('qadd-items').innerHTML,/&lt;QA&gt;/);
  await state.runtime._qaApplyChange();
  assert.deepEqual(state.calls.map(x=>x.url),['/api/quick_parse','/api/quick_colleagues/apply']);
  assert.deepEqual(state.calls[1].body,answer.answer.change);
});

test('colleague deletion requires separate explicit confirmation', async () => {
  const answer = reminderChangeAnswer();
  answer.answer.change = {type:'colleague',id:42,action:'delete',version:3,request_id:'a'.repeat(32),signature:'b'.repeat(64),expires:2000000000};
  answer.answer.lines = ['Удаление карточки <QA>'];
  const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok:true,deleted:1,count:1}));
  state.elements.get('qadd-in').value = 'Удали коллегу №42';
  await state.runtime.qaddGo();
  assert.equal(state.calls.length,1);
  assert.match(state.elements.get('qadd-items').innerHTML,/Подтвердить удаление/);
  assert.match(state.elements.get('qadd-items').innerHTML,/&lt;QA&gt;/);
  await state.runtime._qaApplyChange();
  assert.deepEqual(state.calls.map(x=>x.url),['/api/quick_parse','/api/quick_colleagues/apply']);
  assert.deepEqual(state.calls[1].body,answer.answer.change);
});

test('colleague restoration requires explicit confirmation', async () => {
  const answer = reminderChangeAnswer();
  answer.answer.change = {type:'colleague',id:42,action:'restore',version:3,request_id:'a'.repeat(32),signature:'b'.repeat(64),revision:'c'.repeat(64),expires:2000000000};
  answer.answer.lines = ['Восстановление карточки <QA>'];
  const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok:true,restored:1,count:1}));
  state.elements.get('qadd-in').value = 'Восстанови коллегу №42';
  await state.runtime.qaddGo();
  assert.equal(state.calls.length,1);
  assert.match(state.elements.get('qadd-items').innerHTML,/Подтвердить восстановление/);
  await state.runtime._qaApplyChange();
  assert.deepEqual(state.calls.map(x=>x.url),['/api/quick_parse','/api/quick_colleagues/apply']);
  assert.deepEqual(state.calls[1].body,answer.answer.change);
});

for (const action of ['delete','restore']) {
  test('expense '+action+' requires explicit confirmation', async () => {
    const answer = reminderChangeAnswer();
    answer.answer.change = {type:'expense',id:42,action,expected_revision:'c'.repeat(64),request_id:'a'.repeat(32),signature:'b'.repeat(64),expires:2000000000};
    answer.answer.lines = ['Расход <QA>'];
    const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok:true,count:1,id:43}));
    state.elements.get('qadd-in').value = (action === 'delete' ? 'Удали' : 'Восстанови')+' расход №42';
    await state.runtime.qaddGo();
    assert.equal(state.calls.length,1);
    assert.match(state.elements.get('qadd-items').innerHTML,action === 'delete' ? /Подтвердить удаление/ : /Подтвердить восстановление/);
    assert.match(state.elements.get('qadd-items').innerHTML,/&lt;QA&gt;/);
    await state.runtime._qaApplyChange();
    assert.deepEqual(state.calls.map(x=>x.url),['/api/quick_parse','/api/quick_expenses/apply']);
    assert.deepEqual(state.calls[1].body,answer.answer.change);
  });
}

for (const action of ['delete','restore']) {
  test('note archive '+action+' requires explicit confirmation', async () => {
    const answer = reminderChangeAnswer();
    answer.answer.change = {type:'note',id:42,action,expected_revision:'c'.repeat(64),request_id:'a'.repeat(32),signature:'b'.repeat(64),expires:2000000000};
    answer.answer.lines = ['Заметка <QA>'];
    const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok:true,count:1,id:42}));
    state.elements.get('qadd-in').value = (action === 'delete' ? 'Удали' : 'Восстанови')+' заметку №42';
    await state.runtime.qaddGo();
    assert.equal(state.calls.length,1);
    assert.match(state.elements.get('qadd-items').innerHTML,action === 'delete' ? /Подтвердить удаление/ : /Подтвердить восстановление/);
    await state.runtime._qaApplyChange();
    assert.deepEqual(state.calls.map(x=>x.url),['/api/quick_parse','/api/quick_notes/archive/apply']);
    assert.deepEqual(state.calls[1].body,answer.answer.change);
  });
}

for (const action of ['delete','restore']) {
  test('task archive '+action+' requires explicit confirmation', async () => {
    const answer = reminderChangeAnswer();
    answer.answer.change = {type:'todo',id:42,action,expected_revision:'c'.repeat(64),request_id:'a'.repeat(32),signature:'b'.repeat(64),expires:2000000000};
    answer.answer.lines = ['Задача <QA>'];
    const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok:true,count:1,id:42}));
    state.elements.get('qadd-in').value = (action === 'delete' ? 'Удали' : 'Восстанови')+' задачу №42';
    await state.runtime.qaddGo();
    assert.equal(state.calls.length,1);
    assert.match(state.elements.get('qadd-items').innerHTML,action === 'delete' ? /Подтвердить удаление/ : /Подтвердить восстановление/);
    await state.runtime._qaApplyChange();
    assert.deepEqual(state.calls.map(x=>x.url),['/api/quick_parse','/api/quick_tasks/archive/apply']);
    assert.deepEqual(state.calls[1].body,answer.answer.change);
  });
}

for (const action of ['delete','restore']) {
  test('reminder archive '+action+' requires explicit confirmation', async () => {
    const answer = reminderChangeAnswer();
    answer.answer.change = {type:'reminder',id:42,action,expected_revision:'c'.repeat(64),request_id:'a'.repeat(32),signature:'b'.repeat(64),expires:2000000000};
    answer.answer.lines = ['Напоминание <QA>'];
    const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok:true,count:1,id:42}));
    state.elements.get('qadd-in').value = (action === 'delete' ? 'Удали' : 'Восстанови')+' напоминание №42';
    await state.runtime.qaddGo();
    assert.equal(state.calls.length,1);
    assert.match(state.elements.get('qadd-items').innerHTML,action === 'delete' ? /Подтвердить удаление/ : /Подтвердить восстановление/);
    await state.runtime._qaApplyChange();
    assert.deepEqual(state.calls.map(x=>x.url),['/api/quick_parse','/api/quick_reminders/archive/apply']);
    assert.deepEqual(state.calls[1].body,answer.answer.change);
  });
}

for (const action of ['delete','restore']) {
  test('shared item archive '+action+' requires explicit confirmation', async () => {
    const answer = reminderChangeAnswer();
    answer.answer.change = {type:'shared_item',id:42,action,expected_revision:'c'.repeat(64),request_id:'a'.repeat(32),signature:'b'.repeat(64),expires:2000000000};
    answer.answer.lines = ['Пункт <QA>'];
    const state = fixture(url => response(url === '/api/quick_parse' ? answer : {ok:true,count:1,id:43,list_id:7}));
    state.elements.get('qadd-in').value = (action === 'delete' ? 'Удали' : 'Восстанови')+' пункт общего списка №42';
    await state.runtime.qaddGo();
    assert.equal(state.calls.length,1);
    assert.match(state.elements.get('qadd-items').innerHTML,action === 'delete' ? /Подтвердить удаление/ : /Подтвердить восстановление/);
    await state.runtime._qaApplyChange();
    assert.deepEqual(state.calls.map(x=>x.url),['/api/quick_parse','/api/quick_shared/archive/apply']);
    assert.deepEqual(state.calls[1].body,answer.answer.change);
  });
}

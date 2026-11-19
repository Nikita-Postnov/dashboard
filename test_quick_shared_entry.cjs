const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const start = html.indexOf('var _qaItems = [];');
const end = html.indexOf('</script>', start);
assert.ok(start >= 0 && end > start, 'Quick Add must be present');
const source = html.slice(start, end);

function fixture(handler) {
  const elements = new Map();
  const ids = [
    'qadd-ov', 'qadd-in', 'qadd-qr', 'qadd-go', 'qadd-items',
    'qadd-mic', 'qadd-quick-route', 'qadd-route-mode',
    'qadd-route-shared', 'qadd-route-list', 'qadd-route-status',
    'qadd-route-reload', 'qadd-files-button',
  ];
  for (const id of ids) {
    const classes = new Set();
    elements.set(id, {
      id, value: '', disabled: false, innerHTML: '', textContent: '',
      style: {}, placeholder: '', focus() { this.focused = true; },
      classList: {
        add(value) { classes.add(value); },
        remove(value) { classes.delete(value); },
        contains(value) { return classes.has(value); },
      },
    });
  }
  const requests = [], notices = [];
  const runtime = {
    document: {
      readyState: 'loading',
      activeElement: null,
      addEventListener() {},
      getElementById(id) { return elements.get(id); },
    },
    toast(message) { notices.push(message); },
    _focusField() {},
    _qrAny() { return false; },
    currentTab: 'today',
    showTab(tab) { notices.push('showTab:' + tab); },
    setTimeout() {},
    escHtml(value) {
      return String(value).replace(/[&<>"']/g, x => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      }[x]));
    },
    fetch: async (url, opts) => {
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      requests.push({ url, body });
      return handler ? handler(url, body) : {
        ok: true, status: 200,
        json: async () => ({ ok: true, lists: [], items: [] }),
      };
    },
  };
  runtime.window = runtime;
  vm.createContext(runtime);
  vm.runInContext(source, runtime);
  runtime.qaddOpen({ autoVoice: false });
  return { runtime, elements, requests, notices };
}

function response(data, status = 200) {
  return { ok: status < 400, status, json: async () => data };
}

test('floating capture replaces duplicate Today buttons without changing voice, text or destination modes', () => {
  assert.ok(!html.includes('id="today-quick-voice"'), 'duplicate voice button must be removed');
  assert.ok(!html.includes('id="today-quick-text"'), 'duplicate text button must be removed');
  assert.ok(html.includes('id="qadd-fab" title="Быстро распознать" onclick="_qaddFabClick()"'), 'floating capture must remain');
  assert.ok(html.includes('window._qaddFabClick = function ()'), 'floating click handler must remain');
  assert.ok(html.includes('window.qaddOpen = function (options)'), 'shared voice/text form must remain');
  assert.ok(html.includes('options && options.autoVoice === false'), 'text-only launch must remain');
  assert.ok(html.includes('window.qaddMic();'), 'voice launch must remain');
  assert.ok(html.includes('id="qadd-in"'), 'text field must remain');
  assert.ok(html.includes('id="qadd-route-mode"'), 'destination mode must remain');
  assert.ok(html.includes('id="qadd-route-list"'), 'shared-list destination must remain');
  assert.ok(html.includes('value="shared">👥 В общий список'), 'shared destination must remain');
});

test('shared lists are fetched only after choosing shared destination', async () => {
  const state = fixture(() => response({
    ok: true, lists: [{ id: 31, title: 'Семья <продукты>' }],
    invites: [{ id: 8, title: 'Неактивное приглашение' }],
  }));
  assert.equal(state.requests.length, 0);
  await state.runtime._qaQuickModeChanged('shared');
  assert.deepEqual(state.requests.map(x => x.url), ['/api/shared']);
  assert.match(state.elements.get('qadd-route-list').innerHTML, /Семья &lt;продукты&gt;/);
  assert.doesNotMatch(state.elements.get('qadd-route-list').innerHTML, /Неактивное приглашение/);
  assert.equal(state.elements.get('qadd-route-list').value, '');
  assert.match(state.elements.get('qadd-in').placeholder, /общий список/);
});

test('text entry creates reviewable shared items and saves only after confirmation', async () => {
  const state = fixture((url) => url === '/api/shared'
    ? response({ ok: true, lists: [{ id: 31, title: 'Продукты' }] })
    : response({ ok: true }));
  await state.runtime._qaQuickModeChanged('shared');
  state.runtime._qaQuickListChanged('31');
  state.elements.get('qadd-in').value = 'Хлеб\nМолоко';
  await state.runtime.qaddGo();
  assert.equal(state.runtime._qaItems.length, 2);
  assert.deepEqual(Array.from(state.runtime._qaItems, it => it.type), ['shared', 'shared']);
  assert.deepEqual(Array.from(state.runtime._qaItems, it => it.shared_id), [31, 31]);
  assert.deepEqual(state.requests.map(r => r.url), ['/api/shared']);
  assert.match(state.elements.get('qadd-items').innerHTML, /Продукты/);
  assert.equal(state.elements.get('qadd-go').textContent, 'Сохранить (2)');
  await state.runtime.qaddGo();
  assert.deepEqual(state.requests.map(r => r.url), [
    '/api/shared', '/api/shared/31/items', '/api/shared/31/items',
  ]);
  assert.deepEqual(state.requests.slice(1).map(r => r.body.text), ['Хлеб', 'Молоко']);
  assert.equal(state.runtime._qaItems.length, 0);
  assert.ok(state.notices.includes('showTab:today'));
});

test('voice text uses the same safe shared preview, not automatic save', async () => {
  const state = fixture((url) => url === '/api/shared'
    ? response({ ok: true, lists: [{ id: 31, title: 'Семья' }] })
    : response({ ok: true }));
  await state.runtime._qaQuickModeChanged('shared');
  state.runtime._qaQuickListChanged('31');
  state.elements.get('qadd-in').value = 'Проверить аптечку, купить бинты';
  await state.runtime.qaddGo({ source: 'voice' });
  assert.deepEqual(state.requests.map(r => r.url), ['/api/shared']);
  assert.equal(state.runtime._qaItems[0].text, 'Проверить аптечку, купить бинты');
  assert.equal(state.runtime._qaItems[0].type, 'shared');
});

test('no destination means no draft preview or write', async () => {
  const state = fixture((url) => url === '/api/shared'
    ? response({ ok: true, lists: [{ id: 31, title: 'Семья' }] })
    : response({ ok: true }));
  await state.runtime._qaQuickModeChanged('shared');
  state.elements.get('qadd-in').value = 'Хлеб';
  await state.runtime.qaddGo();
  assert.equal(state.runtime._qaItems.length, 0);
  assert.deepEqual(state.requests.map(r => r.url), ['/api/shared']);
  assert.match(state.notices.join(' '), /выбери доступный общий список/i);
  state.runtime._qaQuickListChanged('999');
  await state.runtime.qaddGo();
  assert.equal(state.runtime._qaItems.length, 0);
});

test('shared mode rejects attachment instead of silently creating a note', async () => {
  const state = fixture((url) => url === '/api/shared'
    ? response({ ok: true, lists: [{ id: 31, title: 'Семья' }] })
    : response({ ok: true }));
  await state.runtime._qaQuickModeChanged('shared');
  state.runtime._qaQuickListChanged('31');
  state.runtime._qaFiles = [{ key: 'file-1', file: {} }];
  state.elements.get('qadd-in').value = 'Список покупок';
  await state.runtime.qaddGo();
  assert.equal(state.runtime._qaItems.length, 0);
  assert.match(state.notices.join(' '), /без вложений/);
});

test('existing automatic quick parse remains the default', async () => {
  const state = fixture((url) => url === '/api/quick_parse'
    ? response({ ok: true, items: [{ type: 'todo', text: 'Проверить договор' }], ai: true })
    : response({ ok: true }));
  state.elements.get('qadd-in').value = 'Надо проверить договор';
  await state.runtime.qaddGo();
  assert.deepEqual(state.requests.map(r => r.url), ['/api/quick_parse']);
  assert.equal(state.runtime._qaItems[0].type, 'todo');
});

test('selections cannot silently change during pending preview', async () => {
  const state = fixture((url) => url === '/api/shared'
    ? response({ ok: true, lists: [{ id: 31, title: 'Семья' }, { id: 32, title: 'Работа' }] })
    : response({ ok: true }));
  await state.runtime._qaQuickModeChanged('shared');
  state.runtime._qaQuickListChanged('31');
  state.elements.get('qadd-in').value = 'Документы';
  await state.runtime.qaddGo();
  state.runtime._qaQuickListChanged('32');
  state.runtime._qaQuickModeChanged('auto');
  assert.equal(state.runtime._qaItems[0].type, 'shared');
  assert.equal(state.runtime._qaItems[0].shared_id, 31);
  assert.match(state.notices.join(' '), /Сначала сохрани/);
});

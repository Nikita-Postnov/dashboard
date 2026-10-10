const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const passwordStart = html.indexOf('async function _vfCopyGenerated(');
const editorStart = html.indexOf('var _shopEditId = null;');
assert.notEqual(passwordStart, -1);
assert.notEqual(editorStart, -1);
const passwordSource = html.slice(passwordStart, html.indexOf('function vfAddField()', passwordStart));
const editorSource = html.slice(editorStart, html.indexOf('window.shopToggle =', editorStart));

function passwordFixture(options = {}) {
  const writes = [];
  const toasts = [];
  let selected;
  let fallbackCount = 0;
  let randomCalls = 0;
  const fields = new Map();
  for (const id of ['vf-pass', 'vf-a1-p', 'vf-x1']) {
    fields.set(id, {
      value: '', type: 'password', focused: false,
      focus() { this.focused = true; },
      select() { selected = this; },
    });
  }
  const runtime = {
    navigator: {},
    document: {
      getElementById(id) { return fields.get(id) || null; },
      execCommand(command) {
        assert.equal(command, 'copy');
        fallbackCount++;
        if (options.fallbackThrows) throw new Error('Clipboard unavailable');
        if (options.fallback === false) return false;
        writes.push(selected.value);
        return true;
      },
    },
    crypto: {
      getRandomValues(values) { values.fill(++randomCalls); return values; },
    },
    toast(message) { toasts.push(message); },
  };
  if (options.clipboard !== false) {
    runtime.navigator.clipboard = {
      writeText(value) {
        if (options.writeText) return options.writeText(value);
        if (options.synchronousThrow) throw new Error('Permission denied');
        writes.push(value);
        return Promise.resolve();
      },
    };
  }
  vm.createContext(runtime);
  vm.runInContext(passwordSource, runtime);
  return { runtime, fields, writes, toasts, fallbackCount: () => fallbackCount };
}

test('main generated password is copied and revealed without losing its value', async () => {
  const state = passwordFixture();
  await state.runtime.vfGenPass();
  const field = state.fields.get('vf-pass');
  assert.equal(field.value.length, 20);
  assert.equal(field.type, 'text');
  assert.deepEqual(state.writes, [field.value]);
  assert.deepEqual(state.toasts, ['Сгенерирован и скопирован']);
  assert.equal(state.fallbackCount(), 0);
});

test('additional account and arbitrary generated fields are also copied', async () => {
  const state = passwordFixture();
  await state.runtime.vfGenInto('vf-a1-p');
  await state.runtime.vfGenInto('vf-x1');
  assert.deepEqual(state.writes, [state.fields.get('vf-a1-p').value, state.fields.get('vf-x1').value]);
  assert.notEqual(state.writes[0], state.writes[1]);
});

test('missing fields neither generate nor copy anything', async () => {
  const state = passwordFixture();
  state.fields.delete('vf-pass');
  await state.runtime.vfGenPass();
  await state.runtime.vfGenInto('missing');
  assert.equal(state.writes.length, 0);
  assert.equal(state.toasts.length, 0);
});

test('missing Clipboard API uses checked fallback copying', async () => {
  const state = passwordFixture({ clipboard: false });
  await state.runtime.vfGenPass();
  assert.deepEqual(state.writes, [state.fields.get('vf-pass').value]);
  assert.equal(state.fallbackCount(), 1);
  assert.deepEqual(state.toasts, ['Сгенерирован и скопирован']);
});

test('permission rejection falls back to copying the generated field', async () => {
  const state = passwordFixture({ writeText() { return Promise.reject(new Error('Permission denied')); } });
  await state.runtime.vfGenPass();
  assert.deepEqual(state.writes, [state.fields.get('vf-pass').value]);
  assert.equal(state.fallbackCount(), 1);
});

test('synchronous Clipboard API failure also uses the fallback', async () => {
  const state = passwordFixture({ synchronousThrow: true });
  await state.runtime.vfGenPass();
  assert.deepEqual(state.writes, [state.fields.get('vf-pass').value]);
  assert.equal(state.fallbackCount(), 1);
});

test('failed fallback retains and selects the password for manual copying', async () => {
  const state = passwordFixture({ clipboard: false, fallback: false });
  await state.runtime.vfGenPass();
  assert.equal(state.fields.get('vf-pass').value.length, 20);
  assert.equal(state.fields.get('vf-pass').focused, true);
  assert.equal(state.writes.length, 0);
  assert.deepEqual(state.toasts, ['Сгенерирован. Скопировать пароль из поля вручную']);
});

test('throwing fallback does not claim success or discard the generated password', async () => {
  const state = passwordFixture({ clipboard: false, fallbackThrows: true });
  await state.runtime.vfGenPass();
  assert.equal(state.fields.get('vf-pass').value.length, 20);
  assert.equal(state.writes.length, 0);
  assert.deepEqual(state.toasts, ['Сгенерирован. Скопировать пароль из поля вручную']);
});

test('stale clipboard rejection cannot copy a subsequently edited value', async () => {
  let rejectCopy;
  const state = passwordFixture({ writeText() { return new Promise((resolve, reject) => { rejectCopy = reject; }); } });
  const copying = state.runtime.vfGenPass();
  state.fields.get('vf-pass').value = 'User edit';
  rejectCopy(new Error('Permission denied'));
  await copying;
  assert.equal(state.fallbackCount(), 0);
  assert.equal(state.toasts.length, 0);
});

function editorFixture(fetchHandler) {
  const requests = [];
  const classes = new Set();
  const fields = new Map([
    ['shop-edit-overlay', { classList: { add(value) { classes.add(value); }, remove(value) { classes.delete(value); } } }],
    ['shop-edit-text', { value: '', focus() {} }],
    ['shop-edit-error', { textContent: '' }],
    ['shop-edit-save', { disabled: false }],
    ['shop-1', { querySelector() { return { textContent: 'Хлеб <без разметки>' }; } }],
  ]);
  let reloadCount = 0;
  const runtime = {
    document: { getElementById(id) { return fields.get(id) || null; } },
    setTimeout(callback) { callback(); },
    toast() {}, _focusField(target) { target.focus(); },
    loadShop() { reloadCount++; },
    async fetch(url, options) {
      requests.push({ url, method: options.method, body: JSON.parse(options.body) });
      return fetchHandler ? fetchHandler() : { ok: true, json: async () => ({ ok: true }) };
    },
  };
  runtime.window = runtime;
  vm.createContext(runtime);
  vm.runInContext(editorSource, runtime);
  return { runtime, fields, requests, shown: () => classes.has('show'), reloadCount: () => reloadCount };
}

test('shop editor loads literal text without marking the purchase bought', () => {
  const state = editorFixture();
  state.runtime.shopEdit(1);
  assert.equal(state.shown(), true);
  assert.equal(state.fields.get('shop-edit-text').value, 'Хлеб <без разметки>');
  assert.equal(state.requests.length, 0);
});

test('shop editor saves only trimmed text to the existing purchase', async () => {
  const state = editorFixture();
  state.runtime.shopEdit(1);
  state.fields.get('shop-edit-text').value = '  Хлеб цельнозерновой  ';
  await state.runtime.shopEditSave();
  assert.deepEqual(state.requests, [{ url: '/api/shop/1', method: 'PATCH', body: { text: 'Хлеб цельнозерновой' } }]);
  assert.equal(state.shown(), false);
  assert.equal(state.reloadCount(), 1);
  assert.equal(state.fields.get('shop-edit-save').disabled, false);
  assert.equal(state.fields.get('shop-edit-text').disabled, false);
});

test('cancelling shop editing does not send a mutation', async () => {
  const state = editorFixture();
  state.runtime.shopEdit(1);
  state.runtime.shopEditClose();
  await state.runtime.shopEditSave();
  assert.equal(state.shown(), false);
  assert.equal(state.requests.length, 0);
});

test('blank shop text keeps the editor open without sending a mutation', async () => {
  const state = editorFixture();
  state.runtime.shopEdit(1);
  state.fields.get('shop-edit-text').value = ' \n ';
  await state.runtime.shopEditSave();
  assert.equal(state.shown(), true);
  assert.equal(state.requests.length, 0);
  assert.equal(state.fields.get('shop-edit-error').textContent, 'Написать, что купить');
});

test('server rejection preserves the edited shop draft and allows retry', async () => {
  let rejected = true;
  const state = editorFixture(() => ({ ok: !rejected, json: async () => ({ ok: !rejected, error: 'Временно недоступно' }) }));
  state.runtime.shopEdit(1);
  state.fields.get('shop-edit-text').value = 'Не потерять';
  await state.runtime.shopEditSave();
  assert.equal(state.shown(), true);
  assert.equal(state.fields.get('shop-edit-text').value, 'Не потерять');
  assert.equal(state.fields.get('shop-edit-error').textContent, 'Временно недоступно');
  assert.equal(state.reloadCount(), 0);
  rejected = false;
  await state.runtime.shopEditSave();
  assert.equal(state.shown(), false);
  assert.equal(state.reloadCount(), 1);
});

test('network failure preserves the draft and reports a retryable error', async () => {
  const state = editorFixture(() => { throw new Error('Network down'); });
  state.runtime.shopEdit(1);
  state.fields.get('shop-edit-text').value = 'Не потерять';
  await state.runtime.shopEditSave();
  assert.equal(state.shown(), true);
  assert.equal(state.fields.get('shop-edit-text').value, 'Не потерять');
  assert.match(state.fields.get('shop-edit-error').textContent, /Текст сохранён в форме/);
  assert.equal(state.fields.get('shop-edit-save').disabled, false);
  assert.equal(state.fields.get('shop-edit-text').disabled, false);
});

test('pending shop save cannot be submitted twice or dismissed', async () => {
  let respond;
  const state = editorFixture(() => new Promise(resolve => { respond = resolve; }));
  state.runtime.shopEdit(1);
  const saving = state.runtime.shopEditSave();
  state.runtime.shopEditClose();
  state.runtime.shopEdit(1);
  await state.runtime.shopEditSave();
  assert.equal(state.requests.length, 1);
  assert.equal(state.shown(), true);
  assert.equal(state.fields.get('shop-edit-text').disabled, true);
  respond({ ok: true, json: async () => ({ ok: true }) });
  await saving;
  assert.equal(state.shown(), false);
  assert.equal(state.fields.get('shop-edit-text').disabled, false);
});

test('editing a missing purchase does nothing', () => {
  const state = editorFixture();
  state.runtime.shopEdit(999);
  assert.equal(state.shown(), false);
  assert.equal(state.requests.length, 0);
});

test('shop editor backdrop has no click-to-dismiss handler', () => {
  const markup = html.match(/<div id="shop-edit-overlay"[^>]*>/)[0];
  assert.equal(/\bonclick=/.test(markup), false);
});


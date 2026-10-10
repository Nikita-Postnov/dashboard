const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const start = html.indexOf('var _qaItems = [];');
assert.notEqual(start, -1);
const source = html.slice(start, html.indexOf('</script>', start));
const qrSource = html.match(/function _todayQrDone\(t\) \{[\s\S]*?\n\}/)[0];
const overlayTag = html.match(/<div id="qadd-ov"[^>]*>/)[0];
const backdropHandler = (overlayTag.match(/onclick="([^"]*)"/) || [])[1];

function fixture(fetchHandler) {
  const elements = new Map();
  const listeners = new Map();
  for (const id of ['qadd-ov', 'qadd-in', 'qadd-qr', 'qadd-go', 'qadd-items', 'qadd-mic']) {
    const classes = new Set();
    elements.set(id, {
      id,
      tagName: id === 'qadd-in' ? 'TEXTAREA' : 'DIV',
      value: '',
      innerHTML: '',
      textContent: '',
      disabled: false,
      style: {},
      focus() {},
      classList: {
        add(name) { classes.add(name); },
        remove(name) { classes.delete(name); },
        contains(name) { return classes.has(name); },
      },
    });
  }
  const calls = [];
  const runtime = {
    document: {
      readyState: 'loading',
      getElementById(id) { return elements.get(id); },
      addEventListener(name, callback) {
        if (!listeners.has(name)) listeners.set(name, []);
        listeners.get(name).push(callback);
      },
    },
    _focusField() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    currentTab: 'system',
    _qrAny() { return false; },
    toast() {},
    escHtml(value) { return String(value).replace(/[&<>"']/g, symbol => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[symbol]); },
    fetch: async (url, options) => {
      const body = options && options.body ? JSON.parse(options.body) : null;
      calls.push({ url, body });
      return fetchHandler ? fetchHandler(url, body) : { ok: true, json: async () => ({ ok: true }) };
    },
    matchMedia() { return { matches: true }; },
  };
  runtime.window = runtime;
  vm.createContext(runtime);
  vm.runInContext(source + '\n' + qrSource, runtime);
  return {
    runtime,
    elements,
    calls,
    clickBackdrop() {
      if (!backdropHandler) return;
      runtime.event = { target: elements.get('qadd-ov') };
      vm.runInContext('(function () {' + backdropHandler + '}).call(document.getElementById("qadd-ov"));', runtime);
    },
    keydown(key, target) {
      for (const callback of listeners.get('keydown') || []) callback({ key, target, shiftKey: false, preventDefault() {} });
    },
  };
}

test('empty form opens without old items', () => {
  const state = fixture();
  state.runtime.qaddOpen();
  assert.equal(state.elements.get('qadd-in').value, '');
  assert.equal(state.runtime._qaItems.length, 0);
  assert.equal(state.elements.get('qadd-go').textContent, 'Разобрать');
});

test('backdrop click keeps typed text and the modal open', () => {
  const state = fixture();
  state.runtime.qaddOpen();
  state.elements.get('qadd-in').value = 'Заметка, которую долго писал';
  state.clickBackdrop();
  assert.equal(state.elements.get('qadd-ov').classList.contains('show'), true);
  assert.equal(state.elements.get('qadd-in').value, 'Заметка, которую долго писал');
});

test('explicit close and reopen preserve multiline text', () => {
  const state = fixture();
  state.runtime.qaddOpen();
  state.elements.get('qadd-in').value = 'Первый абзац\nВторой абзац';
  state.runtime.qaddClose();
  assert.equal(state.elements.get('qadd-ov').classList.contains('show'), false);
  state.runtime.qaddOpen();
  assert.equal(state.elements.get('qadd-in').value, 'Первый абзац\nВторой абзац');
});

test('type changes and reopen preserve edited parsed items', () => {
  const state = fixture();
  state.runtime.qaddOpen();
  state.runtime._qaItems = [{ type: 'note', text: 'Запись', when: '2026-10-12T10:00' }];
  state.runtime._qaSet(0, 'text', 'Исправленная запись', true);
  state.runtime._qaSet(0, 'type', 'reminder');
  assert.equal(state.elements.get('qadd-ov').classList.contains('show'), true);
  state.clickBackdrop();
  assert.equal(state.elements.get('qadd-ov').classList.contains('show'), true);
  state.runtime.qaddClose();
  state.runtime.qaddOpen();
  assert.equal(state.runtime._qaItems[0].type, 'reminder');
  assert.equal(state.runtime._qaItems[0].text, 'Исправленная запись');
  assert.equal(state.runtime._qaItems[0].when, '2026-10-12T10:00');
  assert.equal(state.elements.get('qadd-go').textContent, 'Сохранить');
});

test('Escape on a select does not dismiss the form', () => {
  const state = fixture();
  state.runtime.qaddOpen();
  state.keydown('Escape', { id: 'type', tagName: 'SELECT' });
  assert.equal(state.elements.get('qadd-ov').classList.contains('show'), true);
});

test('Escape outside a select closes while preserving the draft', () => {
  const state = fixture();
  state.runtime.qaddOpen();
  state.elements.get('qadd-in').value = 'Черновик';
  state.keydown('Escape', state.elements.get('qadd-in'));
  assert.equal(state.elements.get('qadd-ov').classList.contains('show'), false);
  state.runtime.qaddOpen();
  assert.equal(state.elements.get('qadd-in').value, 'Черновик');
});

test('backdrop click does not cancel a voice recording', () => {
  const state = fixture();
  state.runtime.qaddOpen();
  let stopped = false;
  state.runtime._qaRec = { state: 'recording', stop() { stopped = true; } };
  state.clickBackdrop();
  assert.equal(stopped, false);
  assert.equal(state.elements.get('qadd-ov').classList.contains('show'), true);
});

test('reopening during parsing preserves input and the busy button', async () => {
  let respond;
  const response = new Promise(resolve => { respond = resolve; });
  const state = fixture(() => response);
  state.runtime.qaddOpen();
  state.elements.get('qadd-in').value = 'Купить молоко';
  const parsing = state.runtime.qaddGo();
  state.runtime.qaddClose();
  state.runtime.qaddOpen();
  assert.equal(state.elements.get('qadd-in').value, 'Купить молоко');
  assert.equal(state.elements.get('qadd-go').disabled, true);
  assert.equal(state.elements.get('qadd-go').textContent, '⏳');
  respond({ ok: true, json: async () => ({ ok: true, ai: true, items: [{ type: 'shop', text: 'Молоко' }] }) });
  await parsing;
  assert.equal(state.runtime._qaItems[0].text, 'Молоко');
  assert.equal(state.elements.get('qadd-go').disabled, false);
});

test('complete save clears the draft and the fallback state', async () => {
  const state = fixture();
  state.runtime.qaddOpen();
  state.elements.get('qadd-in').value = 'Сохранённая запись';
  state.runtime._qaItems = [{ type: 'note', text: 'Сохранённая запись' }];
  state.runtime._qaNoAi = true;
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 1);
  assert.equal(state.elements.get('qadd-ov').classList.contains('show'), false);
  state.runtime.qaddOpen();
  assert.equal(state.elements.get('qadd-in').value, '');
  assert.equal(state.runtime._qaItems.length, 0);
  assert.equal(state.runtime._qaNoAi, false);
});

test('failed save preserves unsaved items across reopen', async () => {
  const state = fixture(() => ({ ok: false, status: 503, json: async () => ({ error: 'Нет связи' }) }));
  state.runtime.qaddOpen();
  state.elements.get('qadd-in').value = 'Не потерять';
  state.runtime._qaItems = [{ type: 'note', text: 'Не потерять' }];
  await state.runtime.qaddGo();
  state.runtime.qaddClose();
  state.runtime.qaddOpen();
  assert.equal(state.runtime._qaItems.length, 1);
  assert.equal(state.runtime._qaItems[0].text, 'Не потерять');
  assert.equal(state.runtime._qaItems[0].err, 'Нет связи');
});

test('partial save keeps only failed items on reopen', async () => {
  const state = fixture();
  state.runtime.qaddOpen();
  state.runtime._qaItems = [{ type: 'note', text: 'Сохранится' }, { type: 'expense', text: 'Без суммы' }];
  await state.runtime.qaddGo();
  state.runtime.qaddClose();
  state.runtime.qaddOpen();
  assert.equal(state.calls.length, 1);
  assert.equal(state.runtime._qaItems.length, 1);
  assert.equal(state.runtime._qaItems[0].text, 'Без суммы');
});

test('QR from Today preserves already parsed records instead of parsing or saving them', async () => {
  const state = fixture(() => ({ ok: true, json: async () => ({ ok: true, ai: true, items: [{ type: 'note', text: 'Новый QR' }] }) }));
  state.runtime._qaItems = [{ type: 'note', text: 'Старый черновик' }];
  state.runtime._todayQrDone('Новый QR');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.calls.length, 0);
  assert.equal(state.runtime._qaItems[0].text, 'Старый черновик');
  assert.equal(state.elements.get('qadd-ov').classList.contains('show'), true);
});

test('QR from Today previews literal content; only a user parse submits it', async () => {
  const state = fixture(() => ({ ok: true, json: async () => ({ ok: true, ai: true, items: [{ type: 'note', text: 'QR' }] }) }));
  const text = 'javascript:alert(1)\n<img src=x onerror="alert(2)">';
  state.runtime._todayQrDone(text);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.calls.length, 0);
  assert.equal(state.elements.get('qadd-in').value, text);
  assert.equal(state.elements.get('qadd-go').textContent, 'Разобрать');
  assert.equal(state.elements.get('qadd-items').innerHTML, '');
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].url, '/api/quick_parse');
  assert.equal(state.calls[0].body.text, text);
});

test('QR preview appends to existing multiline text without changing attachments', () => {
  const state = fixture();
  state.elements.get('qadd-in').value = 'Первый абзац\nВторой абзац';
  const file = {key:123,file:{name:'photo.png'}};
  state.runtime._qaFiles = [file];
  state.runtime._todayQrDone('https://example.test/full/path?x=1&y=2');
  assert.equal(state.elements.get('qadd-in').value, 'Первый абзац\nВторой абзац\nhttps://example.test/full/path?x=1&y=2');
  assert.equal(state.runtime._qaFiles[0], file);
  assert.equal(state.calls.length, 0);
});

test('a late QR callback cannot change an in-flight parse or an attachment retry', () => {
  for (const busy of [true,false]) {
    const state = fixture();
    state.elements.get('qadd-in').value = 'Исходный текст';
    state.elements.get('qadd-go').disabled = busy;
    state.elements.get('qadd-in').disabled = !busy;
    state.runtime._todayQrDone('Новый QR');
    assert.equal(state.elements.get('qadd-in').value, 'Исходный текст');
    assert.equal(state.calls.length, 0);
  }
});


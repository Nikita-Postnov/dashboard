const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { File } = require('node:buffer');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const updateStart = html.indexOf('var _appVer =');
const updateSource = html.slice(updateStart, html.indexOf('window._appVerCheck = _appVerCheck;', updateStart)) + 'window._appVerCheck = _appVerCheck;';
const helperStart = html.indexOf('var _draftFileSequence = 0;');
const helperEnd = html.indexOf('\n})();', helperStart) + '\n})();'.length;
const editorSource = html.slice(helperStart, helperEnd);
const quickStart = html.indexOf('var _qaItems = [];');
const quickSource = html.slice(quickStart, html.indexOf('</script>', quickStart));
const cancelSource = html.match(/async function qcCancel\(\) \{[\s\S]*?\n\}/)[0];

function response(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

function fixture(handler) {
  const elements = new Map();
  const listeners = new Map();
  const revoked = [];
  const storage = new Map();
  const flags = { reloads: 0, confirmed: false, confirmations: 0 };
  for (const id of ['qc-overlay', 'qc-text', 'qc-tags', 'qc-title', 'qc-tags-wrap', 'qc-list-wrap', 'qc-list-custom', 'qc-list', 'qc-attach-sec', 'qc-attach-input', 'qc-attach-list', 'qc-attach-hint', 'qc-voice-btn', 'qc-save', 'qadd-ov', 'qadd-in', 'qadd-go', 'qadd-items', 'qadd-files-list', 'qadd-files-button', 'qadd-files-input', 'qadd-mic', 'qadd-qr']) {
    const classes = new Set();
    let markup = '';
    const element = {
      id, value: '', textContent: '', disabled: false, style: {}, options: [], focus() {},
      get innerHTML() { return markup; }, set innerHTML(value) { markup = value; this.options = []; },
      appendChild(option) { this.options.push(option); },
      querySelectorAll() { return [...elements.values()].filter(item => item.id.startsWith('qc-')); },
      classList: { add(name) { classes.add(name); }, remove(name) { classes.delete(name); }, contains(name) { return classes.has(name); } },
    };
    elements.set(id, element);
  }
  elements.get('qc-list').value = 'default';
  const calls = [];
  const toasts = [];
  const runtime = {
    document: {
      readyState: 'loading', activeElement: null, hidden: false,
      body: { appendChild(element) { elements.set(element.id, element); } },
      querySelectorAll() { return []; },
      getElementById(id) { return elements.get(id); }, createElement() { return { value: '', textContent: '', style: {} }; },
      addEventListener(name, callback) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(callback); },
    },
    File, Blob, FormData, crypto: crypto.webcrypto,
    URL: { createObjectURL() { return 'blob:fixture/' + crypto.randomUUID(); }, revokeObjectURL(url) { revoked.push(url); } },
    _kbReset() {}, _focusField() {}, loadNotes() {}, loadTodos() {}, listLabel(value) { return value; }, _qrAny() { return false; },
    location: { reload() { flags.reloads++; } },
    sessionStorage: { getItem(key) { return storage.get(key) || null; }, setItem(key, value) { storage.set(key, value); } },
    confirm() { flags.confirmations++; return flags.confirmed; },
    setTimeout() {}, setInterval() { return 1; }, clearInterval() {}, currentTab: 'system',
    toast(text) { toasts.push(text); },
    escHtml(value) { return String(value).replace(/[&<>"']/g, symbol => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[symbol]); },
    fetch: async (url, options) => {
      let body = options && options.body;
      if (body instanceof FormData) body = { record: body.get('record') ? JSON.parse(body.get('record')) : null, files: body.getAll('files'), file: body.get('file') };
      else if (body) body = JSON.parse(body);
      calls.push({ url, body, method: options && options.method || 'GET' });
      if (url === '/miniapp/version') return response({ v: 'new-version' });
      if (url === '/api/todos/lists') return response(['default', 'Работа']);
      return handler ? handler(url, body) : response({ ok: true, id: 10, attachment: { id: 'uploaded', name: 'example.png' } });
    },
  };
  runtime.window = runtime;
  vm.createContext(runtime);
  vm.runInContext(editorSource + '\n' + quickSource + '\n' + cancelSource + '\n' + updateSource, runtime);
  runtime._appVer = 'old-version';
  return { runtime, elements, calls, toasts, revoked, listeners, storage, flags };
}

function image(name = 'example.png') {
  return new File(['synthetic image'], name, { type: 'image/png' });
}

async function updateIsDeferred(state) {
  await state.runtime._appVerCheck();
  assert.equal(state.flags.reloads, 0);
  assert.ok(state.elements.get('app-upd-bar'));
  assert.equal(state.storage.get('appUpdTried'), undefined);
}

test('closed quick input retains multiline text when a new version arrives', async () => {
  const state = fixture();
  state.runtime.qaddOpen();
  const text = 'Первый абзац\nВторой абзац';
  state.elements.get('qadd-in').value = text;
  state.runtime.qaddClose();
  await updateIsDeferred(state);
  state.runtime.qaddOpen();
  assert.equal(state.elements.get('qadd-in').value, text);
});

test('hidden quick attachments alone prevent automatic refresh', async () => {
  const state = fixture();
  state.runtime._qaChooseFiles({ files: [image()], value: '' });
  state.runtime.qaddClose();
  await updateIsDeferred(state);
  assert.equal(state.runtime._qaFiles.length, 1);
  assert.equal(state.revoked.length, 0);
});

test('parsed quick entries remain protected even with an empty original input', async () => {
  const state = fixture();
  state.runtime._qaItems = [{ type: 'shop', text: 'Купить молоко' }];
  await updateIsDeferred(state);
  assert.equal(state.runtime._qaItems[0].text, 'Купить молоко');
});

for (const mode of ['note', 'todo']) {
  test('closed ' + mode + ' editor preserves text, metadata and file during refresh', async () => {
    const state = fixture();
    await state.runtime.qcOpen(mode);
    state.elements.get('qc-text').value = 'Черновик';
    state.elements.get('qc-tags').value = 'тег';
    state.elements.get('qc-list').value = 'Работа';
    state.runtime._qcQueueFiles([image()]);
    state.runtime.qcClose();
    await updateIsDeferred(state);
    await state.runtime.qcOpen(mode);
    assert.equal(state.elements.get('qc-text').value, 'Черновик');
    assert.equal(state.elements.get('qc-tags').value, 'тег');
    assert.equal(state.runtime._qcNewDraft().files.length, 1);
    if (mode === 'todo') assert.equal(state.elements.get('qc-list').value, 'Работа');
    assert.equal(state.revoked.length, 0);
  });

  test(mode + ' attachment without text still protects the closed editor', async () => {
    const state = fixture();
    await state.runtime.qcOpen(mode);
    state.runtime._qcQueueFiles([image()]);
    state.runtime.qcClose();
    await updateIsDeferred(state);
  });
}

test('switching editor modes keeps an earlier hidden draft protected', async () => {
  const state = fixture();
  await state.runtime.qcOpen('note');
  state.elements.get('qc-text').value = 'Заметка';
  await state.runtime.qcOpen('todo');
  state.runtime.qcClose();
  await updateIsDeferred(state);
  assert.equal(state.runtime._qcDrafts.note.text, 'Заметка');
});

for (const [field, value] of [['tags', 'тег'], ['custom', 'Свой список'], ['list', 'Работа']]) {
  test('metadata-only draft with ' + field + ' defers refresh', async () => {
    const state = fixture();
    state.runtime._qcDrafts.todo = { text: '', files: [], [field]: value };
    await updateIsDeferred(state);
  });
}

test('opening and closing empty editors does not permanently disable updates', async () => {
  const state = fixture();
  await state.runtime.qcOpen('note'); state.runtime.qcClose();
  await state.runtime.qcOpen('todo'); state.runtime.qcClose();
  state.elements.get('qadd-in').value = ' \n ';
  await state.runtime._appVerCheck();
  assert.equal(state.flags.reloads, 1);
  assert.equal(state.flags.confirmations, 0);
  assert.equal(JSON.parse(state.storage.get('appUpdTried')), 'new-version');
  assert.equal(JSON.parse(state.storage.get('appUpd')).tab, 'system');
});

test('manual update cancellation retains draft, files and retry marker', async () => {
  const state = fixture();
  state.runtime._qaChooseFiles({ files: [image()], value: '' });
  await updateIsDeferred(state);
  state.elements.get('app-upd-bar').onclick({ type: 'click' });
  assert.equal(state.flags.confirmations, 1);
  assert.equal(state.flags.reloads, 0);
  assert.equal(state.runtime._qaFiles.length, 1);
  assert.equal(state.storage.get('appUpdTried'), undefined);
  assert.equal(state.revoked.length, 0);
});

test('manual update reloads only after explicit confirmation', async () => {
  const state = fixture();
  state.elements.get('qadd-in').value = 'Черновик';
  await updateIsDeferred(state);
  state.flags.confirmed = true;
  state.elements.get('app-upd-bar').onclick({ type: 'click' });
  assert.equal(state.flags.confirmations, 1);
  assert.equal(state.flags.reloads, 1);
  assert.equal(JSON.parse(state.storage.get('appUpdTried')), 'new-version');
});

test('automatic reload entry point also respects hidden drafts', () => {
  const state = fixture();
  state.elements.get('qadd-in').value = 'Черновик';
  assert.equal(state.runtime._appReloadNow(true), false);
  assert.equal(state.flags.reloads, 0);
  assert.equal(state.flags.confirmations, 0);
});

for (const flag of ['_qcSaving', '_qcAttachBusy', '_voiceBusy', '_vcBusy']) {
  test(flag + ' blocks automatic and confirmed manual reloads', async () => {
    const state = fixture();
    state.runtime[flag] = true;
    await updateIsDeferred(state);
    state.flags.confirmed = true;
    state.elements.get('app-upd-bar').onclick();
    assert.equal(state.flags.reloads, 0);
    assert.equal(state.flags.confirmations, 0);
    assert.ok(state.toasts.length);
  });
}

for (const field of ['_mediaRec', '_qaRec']) {
  test(field + ' recording blocks refresh without prompting', async () => {
    const state = fixture(); state.runtime[field] = { state: 'recording' };
    await updateIsDeferred(state);
    state.flags.confirmed = true;
    state.elements.get('app-upd-bar').onclick();
    assert.equal(state.flags.reloads, 0);
    assert.equal(state.flags.confirmations, 0);
  });
}

test('quick recognition and voice response remain protected after closing the window', async () => {
  const state = fixture();
  for (const id of ['qadd-go', 'qadd-mic']) {
    state.elements.get(id).disabled = true;
    await updateIsDeferred(state);
    state.elements.get('app-upd-bar').onclick();
    assert.equal(state.flags.reloads, 0);
    state.elements.get(id).disabled = false;
  }
});

test('typing during the version request is checked before automatic reload', async () => {
  const state = fixture();
  let resolve;
  state.runtime.fetch = () => new Promise(done => { resolve = done; });
  const check = state.runtime._appVerCheck();
  state.elements.get('qadd-in').value = 'Введено во время запроса';
  resolve(response({ v: 'new-version' }));
  await check;
  assert.equal(state.flags.reloads, 0);
  assert.ok(state.elements.get('app-upd-bar'));
});

test('failed save retains editor draft and continues deferring update', async () => {
  const state = fixture(() => response({ ok: false, error: 'Нет связи' }, 503));
  await state.runtime.qcOpen('note');
  state.elements.get('qc-text').value = 'Сохранить позже';
  state.runtime._qcQueueFiles([image()]);
  await state.runtime.qcSave(); state.runtime.qcClose();
  await updateIsDeferred(state);
  assert.equal(state.runtime._qcDrafts.note.files.length, 1);
});

test('successful editor save releases files and allows automatic refresh', async () => {
  const state = fixture();
  await state.runtime.qcOpen('note');
  state.runtime._qcQueueFiles([image()]);
  await state.runtime.qcSave();
  await state.runtime._appVerCheck();
  assert.equal(state.flags.reloads, 1);
  assert.equal(state.revoked.length, 1);
});

test('explicit draft cancellation allows automatic refresh', async () => {
  const state = fixture();
  await state.runtime.qcOpen('todo');
  state.elements.get('qc-text').value = 'Отменяемая задача';
  state.runtime._qcQueueFiles([image()]);
  await state.runtime.qcCancel();
  await state.runtime._appVerCheck();
  assert.equal(state.flags.reloads, 1);
  assert.equal(state.revoked.length, 1);
});

test('successful quick save clears the draft and allows refresh', async () => {
  const state = fixture();
  state.elements.get('qadd-in').value = 'Сохраняемая заметка';
  state.runtime._qaItems = [{ type: 'note', text: 'Сохраняемая заметка' }];
  await state.runtime.qaddGo();
  await state.runtime._appVerCheck();
  assert.equal(state.flags.reloads, 1);
  assert.equal(state.runtime._qaItems.length, 0);
  assert.equal(state.elements.get('qadd-in').value, '');
});

test('hidden document, missing version and same version cause no reload', async () => {
  const state = fixture();
  state.runtime.document.hidden = true;
  await state.runtime._appVerCheck();
  assert.equal(state.calls.length, 0);
  state.runtime.document.hidden = false;
  for (const v of ['', 'old-version']) {
    state.runtime.fetch = async () => response({ v });
    await state.runtime._appVerCheck();
    assert.equal(state.flags.reloads, 0);
  }
});

test('failed storage access does not bypass draft protection or block an idle reload', async () => {
  const state = fixture();
  state.runtime.sessionStorage = { getItem() { throw Error('disabled'); }, setItem() { throw Error('disabled'); } };
  state.elements.get('qadd-in').value = 'Черновик';
  await updateIsDeferred(state);
  state.elements.get('qadd-in').value = '';
  await state.runtime._appVerCheck();
  assert.equal(state.flags.reloads, 1);
});


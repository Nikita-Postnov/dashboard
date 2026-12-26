const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { File } = require('node:buffer');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const helperStart = html.indexOf('var _draftFileSequence = 0;');
const helperEnd = html.indexOf('\n})();', helperStart) + '\n})();'.length;
const editorSource = html.slice(helperStart, helperEnd);
const batchSource=html.slice(html.indexOf('async function _uploadAttachmentBatch('),html.indexOf('function _remAttachmentLock()'));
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
      readyState: 'loading', getElementById(id) { return elements.get(id); }, createElement() { return { value: '', textContent: '' }; },
      addEventListener(name, callback) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(callback); },
    },
    File, Blob, FormData, crypto: crypto.webcrypto,
    URL: { createObjectURL() { return 'blob:fixture/' + crypto.randomUUID(); }, revokeObjectURL(url) { revoked.push(url); } },
    _kbReset() {}, _focusField() {}, loadNotes() {}, loadTodos() {}, listLabel(value) { return value; }, _qrAny() { return false; },
    setTimeout() {}, setInterval() { return 1; }, clearInterval() {}, currentTab: 'system',
    toast(text) { toasts.push(text); },
    escHtml(value) { return String(value).replace(/[&<>"']/g, symbol => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[symbol]); },
    fetch: async (url, options) => {
      let body = options && options.body;
      if (body instanceof FormData) body = { record: body.get('record') ? JSON.parse(body.get('record')) : null, files: body.getAll('files'), file: body.get('file') };
      else if (body) body = JSON.parse(body);
      calls.push({ url, body, method: options && options.method || 'GET' });
      if (url === '/api/todos/lists') return response(['default', 'Работа']);
      return handler ? handler(url, body) : response({ ok: true, id: 10, attachment: { id: 'uploaded', name: 'example.png' } });
    },
  };
  runtime.window = runtime;
  vm.createContext(runtime);
  vm.runInContext(batchSource + '\n' + editorSource + '\n' + quickSource + '\n' + cancelSource, runtime);
  return { runtime, elements, calls, toasts, revoked, listeners };
}

function image(name = 'example.png') {
  return new File(['synthetic image'], name, { type: 'image/png' });
}

test('new note shows attachments and queues files without creating a server record', async () => {
  const state = fixture();
  await state.runtime.qcOpen('note');
  await state.runtime.uploadAttach({ files: [image(), new File(['text'], 'document.txt')], value: 'chosen' });
  assert.equal(state.elements.get('qc-attach-sec').style.display, '');
  assert.equal(state.runtime._qcNewDraft().files.length, 2);
  assert.equal(state.calls.length, 0);
  assert.match(state.elements.get('qc-attach-list').innerHTML, /blob:fixture/);
  assert.match(state.elements.get('qc-attach-hint').textContent, /10 файлов.*20 МБ.*50 МБ/);
});

test('attachment-only note is sent in one multipart request and draft clears after success', async () => {
  const state = fixture();
  await state.runtime.qcOpen('note');
  state.runtime._qcQueueFiles([image()]);
  await state.runtime.qcSave();
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].url, '/api/records/with-attachments');
  assert.equal(state.calls[0].body.record.type, 'note');
  assert.equal(state.calls[0].body.record.text, '');
  assert.equal(state.calls[0].body.files.length, 1);
  assert.match(state.calls[0].body.record.request_id, /^[a-f0-9]{32}$/);
  assert.equal(state.runtime._qcDrafts.note, undefined);
  assert.equal(state.elements.get('qc-overlay').classList.contains('show'), false);
  assert.equal(state.revoked.length, 1);
});

test('new task keeps list, text and files across close and reopen', async () => {
  const state = fixture();
  await state.runtime.qcOpen('todo');
  state.elements.get('qc-text').value = 'Текст задачи';
  state.elements.get('qc-list').value = 'Работа';
  state.runtime._qcQueueFiles([image()]);
  state.runtime.qcClose();
  await state.runtime.qcOpen('todo');
  assert.equal(state.elements.get('qc-text').value, 'Текст задачи');
  assert.equal(state.elements.get('qc-list').value, 'Работа');
  assert.equal(state.runtime._qcNewDraft().files.length, 1);
  await state.runtime.qcSave();
  const saved = state.calls.find(call => call.url === '/api/records/with-attachments');
  assert.equal(saved.body.record.list, 'Работа');
  assert.equal(saved.body.record.type, 'todo');
});

test('note and task drafts remain isolated and never show attachments of an edited record', async () => {
  const state = fixture();
  await state.runtime.qcOpen('note'); state.runtime._qcQueueFiles([image('note.png')]);
  state.runtime.qcClose();
  await state.runtime.qcOpen('todo');
  assert.equal(state.runtime._qcNewDraft().files.length, 0);
  state.runtime.qcClose();
  state.runtime._notesCache = [{ id: 99, attachments: [{ id: 'existing', name: 'existing.txt' }] }];
  state.runtime._qcMode = 'note'; state.runtime._qcEditNoteId = 99;
  state.runtime.renderAttachList();
  assert.match(state.elements.get('qc-attach-list').innerHTML, /existing.txt/);
  assert.doesNotMatch(state.elements.get('qc-attach-list').innerHTML, /note.png/);
  state.runtime.qcClose(); await state.runtime.qcOpen('note');
  assert.equal(state.runtime._qcNewDraft().files[0].file.name, 'note.png');
});

test('removing a queued file and cancelling do not send mutations or leave an empty record', async () => {
  const state = fixture();
  await state.runtime.qcOpen('note'); state.runtime._qcQueueFiles([image()]);
  const key = state.runtime._qcNewDraft().files[0].key;
  state.runtime._qcRemoveDraftFile(key);
  await state.runtime.qcSave();
  assert.equal(state.calls.length, 0);
  assert.match(state.toasts.at(-1), /текст или вложение/);
  state.runtime._qcQueueFiles([image()]);
  await state.runtime.qcCancel();
  assert.equal(state.calls.length, 0);
  assert.equal(state.runtime._qcDrafts.note, undefined);
  assert.equal(state.revoked.length, 2);
});

test('failed multipart save preserves text, files and retry identity through reopen', async () => {
  let failed = true;
  const state = fixture(() => failed ? response({ error: 'Сбой сохранения' }, 503) : response({ ok: true, id: 10, duplicate: true }));
  await state.runtime.qcOpen('note'); state.runtime._qcQueueFiles([image()]);
  state.elements.get('qc-text').value = 'Не потерять';
  await state.runtime.qcSave();
  const key = state.calls[0].body.record.request_id;
  state.runtime.qcClose(); await state.runtime.qcOpen('note');
  assert.equal(state.elements.get('qc-text').value, 'Не потерять');
  assert.equal(state.runtime._qcNewDraft().files.length, 1);
  failed = false; await state.runtime.qcSave();
  assert.equal(state.calls[1].body.record.request_id, key);
  assert.equal(state.calls.length, 2);
});

test('pending multipart save blocks a second save, cancellation and form changes', async () => {
  let respond;
  const state = fixture(() => new Promise(resolve => { respond = resolve; }));
  await state.runtime.qcOpen('note'); state.runtime._qcQueueFiles([image()]);
  const saving = state.runtime.qcSave();
  await state.runtime.qcSave(); await state.runtime.qcCancel(); state.runtime.qcClose(); await state.runtime.qcOpen('todo');
  assert.equal(state.calls.length, 1);
  assert.equal(state.elements.get('qc-text').disabled, true);
  assert.equal(state.runtime._qcMode, 'note');
  assert.equal(state.elements.get('qc-overlay').classList.contains('show'), true);
  respond(response({ ok: true, id: 10 })); await saving;
  assert.equal(state.elements.get('qc-text').disabled, false);
});

test('paste adds images to a new form but plain text paste is not intercepted', async () => {
  const state = fixture(); await state.runtime.qcOpen('note');
  let prevented = false;
  const event = { target: state.elements.get('qc-text'), preventDefault() { prevented = true; }, clipboardData: { items: [{ type: 'image/png', getAsFile() { return image(); } }] } };
  for (const listener of state.listeners.get('paste')) listener(event);
  assert.equal(prevented, true);
  assert.equal(state.runtime._qcNewDraft().files.length, 1);
  assert.equal(state.calls.length, 0);
  prevented = false; event.clipboardData.items = [{ type: 'text/plain' }];
  for (const listener of state.listeners.get('paste')) listener(event);
  assert.equal(prevented, false);
});

test('queued file limits fail atomically without discarding previously selected files', async () => {
  const state = fixture(); await state.runtime.qcOpen('note'); state.runtime._qcQueueFiles([image()]);
  assert.equal(state.runtime._qcQueueFiles([{ size: 20 * 1024 * 1024 + 1, name: 'too-large', type: '' }]), false);
  assert.equal(state.runtime._qcQueueFiles(Array.from({ length: 10 }, () => image())), false);
  assert.equal(state.runtime._qcNewDraft().files.length, 1);
});

test('clipboard files other than images are queued without changing their names or types', async () => {
  const state = fixture(); await state.runtime.qcOpen('note');
  const file = new File(['synthetic pdf'], 'document.pdf', { type: 'application/pdf' });
  let prevented = false;
  for (const listener of state.listeners.get('paste')) listener({ target: state.elements.get('qc-text'), preventDefault() { prevented = true; }, clipboardData: { items: [{ getAsFile() { return file; } }] } });
  assert.equal(prevented, true);
  assert.equal(state.runtime._qcNewDraft().files[0].file.name, 'document.pdf');
  assert.equal(state.runtime._qcNewDraft().files[0].file.type, 'application/pdf');
  assert.equal(state.calls.length, 0);
});

test('existing note uploads still use the existing attachment route', async () => {
  const state = fixture();
  state.runtime._qcMode = 'note'; state.runtime._qcEditNoteId = 99;
  state.runtime._notesCache = [{ id: 99, text: '', attachments: [] }];
  await state.runtime.uploadAttach({ files: [image()], value: 'chosen' });
  assert.equal(state.calls[0].url, '/api/notes/99/attach');
  assert.equal(state.runtime._notesCache[0].attachments.length, 1);
  assert.equal(state.runtime._qcAttachBusy, 0);
});

test('attachment-only existing note can save edited tags without placeholder text', async () => {
  const state = fixture();
  state.runtime._qcMode = 'note'; state.runtime._qcEditNoteId = 99;
  state.runtime._notesCache = [{ id: 99, text: '', attachments: [{ id: 'existing' }] }];
  state.elements.get('qc-tags').value = 'новый';
  await state.runtime.qcSave();
  assert.equal(state.calls[0].url, '/api/notes/99');
  assert.equal(state.calls[0].method, 'PUT');
  assert.equal(state.calls[0].body.text, '');
});

test('saving an existing note does not overwrite a separate unsaved new-note draft', async () => {
  const state = fixture(); await state.runtime.qcOpen('note');
  state.elements.get('qc-text').value = 'Новый черновик'; state.runtime._qcQueueFiles([image()]);
  state.runtime.qcClose();
  state.runtime._qcMode = 'note'; state.runtime._qcEditNoteId = 99;
  state.runtime._notesCache = [{ id: 99, text: 'Старая заметка', attachments: [] }];
  state.elements.get('qc-text').value = 'Редактирование старой заметки';
  await state.runtime.qcSave(); await state.runtime.qcOpen('note');
  assert.equal(state.elements.get('qc-text').value, 'Новый черновик');
  assert.equal(state.runtime._qcNewDraft().files.length, 1);
});

test('attachment-only quick draft requires visible confirmation step and persists through close', async () => {
  const state = fixture(); state.runtime.qaddOpen();
  state.runtime._qaChooseFiles({ files: [image()], value: 'chosen' });
  state.runtime.qaddClose(); state.runtime.qaddOpen();
  assert.equal(state.runtime._qaFiles.length, 1);
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 0);
  assert.equal(state.runtime._qaItems[0].files.length, 1);
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].body.record.text, '');
  assert.equal(state.calls[0].url, '/api/records/with-attachments');
});

test('quick draft text parsing does not discard files even if AI returns shopping items', async () => {
  const state = fixture(() => response({ ok: true, ai: true, items: [{ type: 'shop', text: 'Бананы' }, { type: 'shop', text: 'Яблоки' }] }));
  state.runtime.qaddOpen(); state.elements.get('qadd-in').value = 'Купить бананы, яблоки';
  state.runtime._qaChooseFiles({ files: [image()], value: 'chosen' });
  await state.runtime.qaddGo();
  assert.equal(state.runtime._qaItems.length, 3);
  assert.equal(state.runtime._qaItems[0].type, 'note');
  assert.equal(state.runtime._qaItems[0].files.length, 1);
  assert.equal(state.runtime._qaItems[1].type, 'shop');
});

test('quick attachment failure keeps request identity and files; retry creates no extra request identity', async () => {
  let failed = true;
  const state = fixture(() => { if (failed) throw new Error('Ответ потерян'); return response({ ok: true, duplicate: true }); });
  state.runtime.qaddOpen(); state.runtime._qaChooseFiles({ files: [image()], value: '' });
  await state.runtime.qaddGo(); await state.runtime.qaddGo();
  const identity = state.calls[0].body.record.request_id;
  assert.equal(state.runtime._qaItems[0].files.length, 1);
  assert.equal(state.elements.get('qadd-in').disabled, true);
  state.runtime.qaddClose(); state.runtime.qaddOpen();
  failed = false; await state.runtime.qaddGo();
  assert.equal(state.calls[1].body.record.request_id, identity);
  assert.equal(state.runtime._qaItems.length, 0);
  assert.equal(state.elements.get('qadd-in').disabled, false);
});

test('source edits return unsaved parsed attachments to the quick draft instead of losing them', async () => {
  const state = fixture(); state.runtime.qaddOpen();
  state.runtime._qaChooseFiles({ files: [image()], value: '' }); await state.runtime.qaddGo();
  state.runtime._qaResetParsed();
  assert.equal(state.runtime._qaItems.length, 0);
  assert.equal(state.runtime._qaFiles.length, 1);
  assert.equal(state.revoked.length, 0);
});

test('unsupported quick destination does not silently save elsewhere or drop attachments', async () => {
  const state = fixture(); state.runtime.qaddOpen();
  state.runtime._qaChooseFiles({ files: [image()], value: '' }); await state.runtime.qaddGo();
  state.runtime._qaSet(0, 'type', 'shop');
  await state.runtime.qaddGo();
  assert.equal(state.calls.length, 0);
  assert.equal(state.runtime._qaItems[0].files.length, 1);
  assert.match(state.runtime._qaItems[0].err, /Вложения доступны/);
});

test('voice before first save queues audio and transcribes without creating a record', async () => {
  const state = fixture(() => response({ ok: true, text: 'Распознанный текст' }));
  await state.runtime.qcOpen('note');
  let stopped = false;
  state.runtime.navigator = { mediaDevices: { async getUserMedia() { return { getTracks() { return [{ stop() { stopped = true; } }]; } }; } } };
  state.runtime.MediaRecorder = class {
    static isTypeSupported() { return true; }
    constructor(stream, options) { this.mimeType = options.mimeType; this.state = 'inactive'; }
    start() { this.state = 'recording'; }
  };
  await state.runtime.toggleVoiceRec();
  const recorder = state.runtime._mediaRec;
  recorder.ondataavailable({ data: new Blob(['synthetic audio'], { type: 'audio/webm' }) });
  recorder.state = 'inactive'; await recorder.onstop();
  assert.equal(state.calls[0].url, '/api/quick_voice');
  assert.equal(state.runtime._qcNewDraft().files.length, 1);
  assert.equal(state.elements.get('qc-text').value, 'Распознанный текст');
  assert.equal(state.runtime._voiceBusy, false);
  assert.equal(stopped, true);
});


test('existing record uploads serialize files and a lost-response retry restores metadata', async () => {
  let release, count=0;
  const pending=new Promise(r=>release=r);
  const state=fixture(async()=>{ count++; if(count===1)return pending; return response({ok:true,attachment:{id:'next',name:'b.txt'}}); });
  state.runtime._qcMode='note';state.runtime._qcEditNoteId=99;
  state.runtime._notesCache=[{id:99,text:'record',attachments:[]}];
  const uploading=state.runtime.uploadAttach({files:[image(),new File(['b'],'b.txt')],value:'chosen'});
  assert.equal(state.runtime._qcAttachBusy,1);
  assert.equal(state.calls.length,1);
  await state.runtime.uploadAttach({files:[image('unrelated.png')],value:'chosen'});
  assert.equal(state.calls.length,1);
  release(response({ok:false,duplicate:true,attachment:{id:'old',name:'example.png'}}));
  await uploading;
  assert.equal(state.calls.length,2);
  assert.deepEqual(Array.from(state.runtime._notesCache[0].attachments,a=>a.id),['old','next']);
  assert.match(state.elements.get('qc-attach-hint').textContent,/Добавлено: 1.*Уже прикреплено: 1/);
  assert.equal(state.runtime._qcAttachBusy,0);
});
test('failed file is identified even when another upload succeeds',async()=>{
  let count=0;
  const state=fixture(()=>{if(++count===1)throw Error('offline');return response({ok:true,attachment:{id:'ok',name:'good.txt'}});});
  state.runtime._qcMode='todo';state.runtime._qcEditTodoId=8;
  state.runtime._todosCache=[{id:8,text:'task',attachments:[]}];
  await state.runtime.uploadAttach({files:[new File(['a'],'failed.txt'),new File(['b'],'good.txt')],value:'chosen'});
  assert.equal(state.runtime._todosCache[0].attachments.length,1);
  assert.match(state.elements.get('qc-attach-hint').textContent,/Не подтверждено: 1.*failed.txt/);
});

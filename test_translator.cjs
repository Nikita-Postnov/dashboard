const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const start = html.indexOf('var _translatorState =');
assert.notEqual(start, -1);
const source = html.slice(start, html.indexOf('// ── GPT чат', start));
const busySource = html.slice(html.indexOf('function _appBusy()'), html.indexOf('function _appReloadNow('));
const languages = [
  { code: 'ru', label: 'Русский', name: 'Russian' },
  { code: 'en', label: 'Английский', name: 'English' },
  { code: 'ar', label: 'Арабский', name: 'Arabic' },
];

function fixture(storage = new Map(), userId = 111) {
  const pending = [];
  const toasts = [];
  const copied = [];
  const fields = new Map();
  const flags = { confirm: true, execCopy: true, selected: false, storageReadsDenied: false, storageWritesDenied: false, writes: 0 };
  for (const name of ['list', 'from', 'to', 'from-custom', 'to-custom', 'input', 'output', 'status', 'count', 'go', 'copy', 'detected']) {
    const classes = new Set();
    const element = {
      value: name === 'from' ? 'auto' : name === 'to' ? 'other' : name === 'to-custom' ? 'English' : '',
      hidden: false, disabled: false, textContent: '', innerHTML: '',
      classList: { toggle(token, on) { if (on) classes.add(token); else classes.delete(token); }, contains(token) { return classes.has(token); } },
      focus() {}, select() { flags.selected = true; },
    };
    fields.set('translator-' + name, element);
  }
  const runtime = {
    document: {
      activeElement: null,
      getElementById(name) { return fields.get(name) || null; },
      querySelectorAll() { return []; }, querySelector() { return null; },
      execCommand(command) { assert.equal(command, 'copy'); return flags.execCopy; },
    },
    navigator: { clipboard: { async writeText(text) { copied.push(text); } } },
    Telegram: { WebApp: { initDataUnsafe: { user: { id: userId } } } },
    localStorage: {
      getItem(key) { if (flags.storageReadsDenied) throw Error('blocked'); return storage.get(key) || null; },
      setItem(key, value) { if (flags.storageWritesDenied) throw Error('blocked'); flags.writes++; storage.set(key, value); },
    },
    confirm() { return flags.confirm; },
    fetch(url, options) { return new Promise((resolve, reject) => pending.push({ url, options, resolve, reject })); },
    escHtml(value) { return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); },
    toast(message) { toasts.push(message); },
  };
  runtime.window = runtime;
  vm.createContext(runtime);
  vm.runInContext(source + busySource, runtime);
  function field(name) { return fields.get('translator-' + name); }
  function respond(index, data, status = 200) { pending[index].resolve({ ok: status < 400, status, json: async () => data }); }
  async function initialize() {
    const ready = runtime.loadTranslator();
    respond(pending.length - 1, { ok: true, max_length: 8000, languages });
    await ready;
  }
  async function translate(text = 'Привет', output = 'Hello', detected = 'Russian') {
    field('input').value = text;
    runtime.translatorChanged();
    const request = runtime.translatorTranslate();
    respond(pending.length - 1, { ok: true, text: output, detected_language: detected });
    await request;
  }
  return { runtime, pending, toasts, copied, flags, field, respond, initialize, translate, storage };
}

test('all inline scripts remain valid and new tab joins help, switching and swiping', () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(match => !/\bsrc\s*=|application\/json/i.test(match[1]));
  scripts.forEach((match, index) => new vm.Script(match[2], { filename: 'miniapp-' + index + '.js' }));
  assert.match(html, /data-tab="translator" onclick="showTab\('translator'\)"/);
  assert.match(html, /else if \(tab === 'translator'\) loadTranslator\(\)/);
  const reference = fs.readFileSync(path.join(__dirname, 'miniapp_reference.js'), 'utf8');
  const guide = JSON.parse(reference.match(/const GUIDE = (\[[\s\S]*?\n\]);/)[1]);
  const article = guide.find(row => row.tab === 'translator');
  assert.equal(article?.title, '🌐 Переводчик');
  assert.ok(article.topics.length && article.images.length);
  assert.doesNotMatch(html, /const _SWIPE_TABS =/);
  assert.match(html, /document\.addEventListener\('touchstart'/);
  assert.match(source, /textarea id="translator-output" dir="auto" readonly/);
  assert.doesNotMatch(source, /sessionStorage|\/api\/notes|\/api\/gpt/);
});

test('metadata initializes defaults and repeat visits preserve typed text', async () => {
  const state = fixture();
  await state.initialize();
  assert.equal(state.field('from').value, 'auto');
  assert.equal(state.field('to').value, 'en');
  assert.equal(state.field('to-custom').hidden, true);
  state.field('input').value = 'Не потеряй этот черновик';
  await state.runtime.loadTranslator();
  assert.equal(state.pending.length, 1);
  assert.equal(state.field('input').value, 'Не потеряй этот черновик');
});

test('selected languages restore in a fresh Mini App session without translation calls', async () => {
  const first = fixture(); await first.initialize();
  first.field('from').value = 'en'; first.field('to').value = 'ru';
  first.runtime.translatorChanged();
  const second = fixture(first.storage); await second.initialize();
  assert.equal(second.field('from').value, 'en');
  assert.equal(second.field('to').value, 'ru');
  assert.equal(second.field('from-custom').hidden, true);
  assert.equal(second.field('to-custom').hidden, true);
  assert.equal(second.pending.length, 1);
  assert.equal(second.pending[0].url, '/api/translator/languages');
  assert.equal(second.field('input').value, '');
  assert.equal(second.field('output').value, '');
});

test('auto source and custom target names persist across reopening', async () => {
  const first = fixture(); await first.initialize();
  first.field('to').value = 'other'; first.field('to-custom').value = 'Western Armenian';
  first.runtime.translatorChanged();
  const second = fixture(first.storage); await second.initialize();
  assert.equal(second.field('from').value, 'auto');
  assert.equal(second.field('to').value, 'other');
  assert.equal(second.field('to-custom').value, 'Western Armenian');
  assert.equal(second.field('to-custom').hidden, false);
});

test('custom source and standard target restore before metadata and survive failed loading', async () => {
  const first = fixture(); await first.initialize();
  first.field('from').value = 'other'; first.field('from-custom').value = '日本語';
  first.field('to').value = 'ru'; first.runtime.translatorChanged();
  const second = fixture(first.storage);
  const ready = second.runtime.loadTranslator();
  assert.equal(second.field('from-custom').value, '日本語');
  assert.equal(second.field('to-custom').value, 'Russian');
  second.respond(0, { ok: false }, 503); await ready;
  assert.equal(second.runtime._translatorRequest().source, '日本語');
  assert.equal(second.runtime._translatorRequest().target, 'Russian');
  await second.initialize();
  assert.equal(second.field('from-custom').value, '日本語');
  assert.equal(second.field('to').value, 'ru');
});

test('language changes during metadata fetch remain current and persisted', async () => {
  const first = fixture();
  const ready = first.runtime.loadTranslator();
  first.field('from').value = 'other'; first.field('from-custom').value = 'Arabic';
  first.field('to-custom').value = 'Russian'; first.runtime.translatorChanged();
  first.respond(0, { ok: true, languages }); await ready;
  assert.equal(first.field('from').value, 'ar'); assert.equal(first.field('to').value, 'ru');
  const second = fixture(first.storage); await second.initialize();
  assert.equal(second.field('from').value, 'ar'); assert.equal(second.field('to').value, 'ru');
});

test('swap and clear preserve the last direction across reopening', async () => {
  const first = fixture(); await first.initialize();
  first.field('from').value = 'ru'; first.field('to').value = 'en';
  first.runtime.translatorChanged(); first.runtime.translatorSwap(); first.runtime.translatorClear();
  const second = fixture(first.storage); await second.initialize();
  assert.equal(second.field('from').value, 'en'); assert.equal(second.field('to').value, 'ru');
});

test('stored preference contains only languages and ignores repeated text edits', async () => {
  const state = fixture(); await state.initialize();
  state.field('from').value = 'ru'; state.field('to').value = 'en'; state.runtime.translatorChanged();
  const writes = state.flags.writes;
  await state.translate('Секретный текст', 'Private translation');
  state.field('input').value += ' ещё текст'; state.runtime.translatorChanged();
  assert.equal(state.flags.writes, writes);
  assert.equal(state.storage.size, 1);
  assert.deepEqual(JSON.parse([...state.storage.values()][0]), { from: 'Russian', to: 'English' });
  assert.doesNotMatch([...state.storage.values()].join(''), /Секретный|Private translation/);
});

test('language choices are separate for different users on one device', async () => {
  const first = fixture(); await first.initialize();
  first.field('from').value = 'ar'; first.field('to').value = 'ru'; first.runtime.translatorChanged();
  const other = fixture(first.storage, 222); await other.initialize();
  assert.equal(other.field('from').value, 'auto'); assert.equal(other.field('to').value, 'en');
  other.field('to').value = 'ar'; other.runtime.translatorChanged();
  const again = fixture(first.storage); await again.initialize();
  assert.equal(again.field('from').value, 'ar'); assert.equal(again.field('to').value, 'ru');
});

for (const value of ['not-json', 'null', '[]', '{"from":12,"to":"Russian"}', '{"from":"English","to":"auto"}', JSON.stringify({ from: 'x'.repeat(65), to: 'Russian' })]) {
  test('invalid stored preferences fall back safely: ' + value.slice(0, 30), async () => {
    const state = fixture(new Map([['translator_languages_v1:111', value]]));
    await state.initialize();
    assert.equal(state.field('from').value, 'auto'); assert.equal(state.field('to').value, 'en');
  });
}

test('unavailable storage does not prevent selecting languages, translating and copying', async () => {
  const state = fixture(); state.flags.storageReadsDenied = true; state.flags.storageWritesDenied = true;
  await state.initialize();
  state.field('from').value = 'ru'; state.field('to').value = 'en';
  await state.translate('Привет', 'Hello'); await state.runtime.translatorCopy();
  assert.equal(state.field('output').value, 'Hello'); assert.deepEqual(state.copied, ['Hello']);
});

test('plain browser without Telegram user data also restores its language choices', async () => {
  const first = fixture(); first.runtime.Telegram = null; await first.initialize();
  first.field('from').value = 'en'; first.field('to').value = 'ru'; first.runtime.translatorChanged();
  const second = fixture(first.storage); second.runtime.Telegram = null; await second.initialize();
  assert.equal(second.field('from').value, 'en'); assert.equal(second.field('to').value, 'ru');
});

test('source and target allow named languages outside dropdown without automatic requests', async () => {
  const state = fixture();
  await state.initialize();
  state.field('from').value = 'other';
  state.field('from-custom').value = 'Western Armenian';
  state.field('to').value = 'other';
  state.field('to-custom').value = '日本語';
  state.field('input').value = 'Текст';
  state.runtime.translatorChanged();
  assert.equal(state.pending.length, 1);
  const request = state.runtime.translatorTranslate();
  assert.deepEqual(JSON.parse(state.pending[1].options.body), { text: 'Текст', source: 'Western Armenian', target: '日本語' });
  state.respond(1, { ok: true, text: '文', detected_language: 'Armenian' });
  await request;
  assert.equal(state.field('output').value, '文');
});

test('input is sent only on explicit translate and profanity, formatting, HTML stay literal', async () => {
  const state = fixture();
  await state.initialize();
  const input = '  Блядь!\n<script>test()</script> 😈\n';
  const output = '  Fuck!\n<script>test()</script> 😈\n';
  state.field('input').value = input;
  state.runtime.translatorChanged();
  assert.equal(state.pending.length, 1);
  await state.translate(input, output);
  assert.equal(JSON.parse(state.pending[1].options.body).text, input);
  assert.equal(state.pending[1].url, '/api/translator');
  assert.equal(state.pending[1].options.cache, 'no-store');
  assert.equal(state.field('output').value, output);
  assert.equal(state.field('output').innerHTML, '');
  assert.equal(state.field('input').value, input);
  assert.equal(state.field('copy').disabled, false);
  assert.equal(state.field('detected').textContent, 'Исходный язык: Русский');
});

test('double-click while busy makes one translation request', async () => {
  const state = fixture();
  await state.initialize();
  state.field('input').value = 'Привет';
  const first = state.runtime.translatorTranslate();
  await state.runtime.translatorTranslate();
  assert.equal(state.pending.length, 2);
  assert.equal(state.field('go').disabled, true);
  state.respond(1, { ok: true, text: 'Hello', detected_language: 'Russian' });
  await first;
  assert.equal(state.field('go').disabled, false);
});

test('empty text, missing language and oversized text are not sent or truncated', async () => {
  const state = fixture();
  await state.initialize();
  state.field('input').value = ' \n ';
  await state.runtime.translatorTranslate();
  state.field('input').value = 'hi';
  state.field('to').value = 'other';
  state.field('to-custom').value = '';
  await state.runtime.translatorTranslate();
  state.field('to-custom').value = 'English';
  state.field('input').value = '😈'.repeat(8001);
  state.runtime.translatorChanged();
  await state.runtime.translatorTranslate();
  assert.equal(state.pending.length, 1);
  assert.equal(state.field('input').value.length, 16002);
  assert.equal(state.field('count').textContent, '8001 / 8000');
  assert.equal(state.field('go').disabled, true);
  assert.match(state.field('status').textContent, /8000/);
});

test('edited input or language makes old result non-copyable and keeps text', async () => {
  const state = fixture();
  await state.initialize();
  await state.translate();
  state.field('to').value = 'ar';
  state.runtime.translatorChanged();
  await state.runtime.translatorCopy();
  assert.equal(state.copied.length, 0);
  assert.equal(state.field('copy').disabled, true);
  assert.equal(state.field('input').value, 'Привет');
  assert.match(state.field('status').textContent, /изменён/);
});

test('late old response cannot overwrite newer translation', async () => {
  const state = fixture();
  await state.initialize();
  state.field('input').value = 'старый';
  const older = state.runtime.translatorTranslate();
  state.field('input').value = 'новый';
  state.runtime.translatorChanged();
  const newer = state.runtime.translatorTranslate();
  state.respond(2, { ok: true, text: 'new', detected_language: 'Russian' });
  await newer;
  state.respond(1, { ok: true, text: 'old', detected_language: 'Russian' });
  await older;
  assert.equal(state.field('output').value, 'new');
  assert.equal(state.field('input').value, 'новый');
  assert.equal(state.field('status').textContent, 'Готово');
});

test('late old failure cannot reset active loading or replace success', async () => {
  const state = fixture();
  await state.initialize();
  state.field('input').value = 'первый';
  const older = state.runtime.translatorTranslate();
  state.field('input').value = 'второй';
  state.runtime.translatorChanged();
  const newer = state.runtime.translatorTranslate();
  state.pending[1].reject(new Error('old failure'));
  await older;
  assert.equal(state.field('go').disabled, true);
  assert.equal(state.field('status').textContent, 'Перевожу…');
  state.respond(2, { ok: true, text: 'second', detected_language: 'Russian' });
  await newer;
  assert.equal(state.field('status').textContent, 'Готово');
});

test('server errors preserve draft and successful prior result', async () => {
  const state = fixture();
  await state.initialize();
  await state.translate();
  const request = state.runtime.translatorTranslate();
  state.respond(2, { ok: false, error: 'Лимит сервиса перевода' }, 503);
  await request;
  assert.equal(state.field('input').value, 'Привет');
  assert.equal(state.field('output').value, 'Hello');
  assert.equal(state.field('go').disabled, false);
  assert.match(state.field('status').textContent, /Лимит/);
});

test('invalid response and network failure do not show successful result', async () => {
  for (const failure of ['json', 'network', 'shape', 'null']) {
    const state = fixture();
    await state.initialize();
    state.field('input').value = 'Привет';
    const request = state.runtime.translatorTranslate();
    if (failure === 'network') state.pending[1].reject(new Error('Нет связи'));
    else if (failure === 'json') state.pending[1].resolve({ ok: false, json: async () => { throw new Error('Unexpected token <'); } });
    else state.respond(1, failure === 'null' ? null : { ok: true, text: null, detected_language: 'Russian' });
    await request;
    assert.equal(state.field('input').value, 'Привет');
    assert.equal(state.field('output').value, '');
    assert.equal(state.field('copy').disabled, true);
    assert.equal(state.field('status').classList.contains('error'), true);
    assert.doesNotMatch(state.field('status').textContent, /Unexpected token/);
  }
});

test('swap detected language copies current result into source without sending', async () => {
  const state = fixture();
  await state.initialize();
  await state.translate();
  state.runtime.translatorSwap();
  assert.equal(state.field('from').value, 'en');
  assert.equal(state.field('to').value, 'ru');
  assert.equal(state.field('input').value, 'Hello');
  assert.equal(state.field('output').value, '');
  assert.equal(state.pending.length, 2);
});

test('swap accepts detected rare language and requires explicit language for mixed text', async () => {
  const state = fixture();
  await state.initialize();
  await state.translate('Բարև', 'Hello', 'Western Armenian');
  state.runtime.translatorSwap();
  assert.equal(state.field('to').value, 'other');
  assert.equal(state.field('to-custom').value, 'Western Armenian');
  state.runtime._translatorSetLanguage('from', 'auto');
  await state.translate('Hi, привет', 'Hello', 'mixed');
  state.runtime.translatorSwap();
  assert.equal(state.field('input').value, 'Hi, привет');
  assert.match(state.toasts.at(-1), /указать исходный язык/);
});

test('swap before autodetection does not destroy draft', async () => {
  const state = fixture();
  await state.initialize();
  state.field('input').value = 'сохрани';
  state.runtime.translatorSwap();
  assert.equal(state.field('input').value, 'сохрани');
  assert.equal(state.field('from').value, 'auto');
});

test('clearing requires confirmation and ignores pending response after clearing', async () => {
  const state = fixture();
  await state.initialize();
  state.field('input').value = 'сохрани';
  const request = state.runtime.translatorTranslate();
  state.flags.confirm = false;
  state.runtime.translatorClear();
  assert.equal(state.field('input').value, 'сохрани');
  state.flags.confirm = true;
  state.runtime.translatorClear();
  state.respond(1, { ok: true, text: 'keep', detected_language: 'Russian' });
  await request;
  assert.equal(state.field('input').value, '');
  assert.equal(state.field('output').value, '');
  assert.equal(state.field('copy').disabled, true);
});

test('copy uses clipboard and truthful fallback on denial', async () => {
  const state = fixture();
  await state.initialize();
  await state.translate();
  await state.runtime.translatorCopy();
  assert.deepEqual(state.copied, ['Hello']);
  state.runtime.navigator.clipboard.writeText = async () => { throw new Error('denied'); };
  await state.runtime.translatorCopy();
  assert.equal(state.flags.selected, true);
  assert.match(state.toasts.at(-1), /скопирован/);
  state.flags.execCopy = false;
  await state.runtime.translatorCopy();
  assert.match(state.toasts.at(-1), /вручную/);
});

test('metadata failure permits custom input and retries without losing draft', async () => {
  const state = fixture();
  state.field('input').value = 'черновик';
  const first = state.runtime.loadTranslator();
  state.pending[0].reject(new Error('offline'));
  await first;
  assert.equal(state.field('input').value, 'черновик');
  assert.match(state.field('status').textContent, /вручную/);
  const retry = state.runtime.loadTranslator();
  state.respond(1, { ok: true, max_length: 8000, languages });
  await retry;
  assert.equal(state.field('input').value, 'черновик');
  assert.equal(state.field('to').value, 'en');
  assert.equal(state.field('status').textContent, '');
});

test('automatic app reload is blocked by draft even when panel is hidden or source set by swap', async () => {
  const state = fixture();
  await state.initialize();
  assert.equal(state.runtime._appBusy(), false);
  state.field('input').value = 'programmatic draft';
  assert.equal(state.runtime._appBusy(), true);
  state.field('input').value = '';
  state.runtime._translatorState.busy = true;
  assert.equal(state.runtime._appBusy(), true);
});



test('photo button and file picker exist; OCR invokes existing translation endpoint automatically', async () => {
  assert.match(html, /id="translator-image-button"/);
  assert.match(html, /id="translator-image" accept="image\/jpeg,image\/png,image\/webp"/);
  const state = fixture();
  await state.initialize();
  state.runtime.FormData = class {
    constructor() { this.parts = []; }
    append(...args) { this.parts.push(args); }
  };
  const photo = { name: 'test.png', type: 'image/png', size: 1024 };
  const picker = { files: [photo], value: 'photo.png' };
  const task = state.runtime.translatorImageSelected(picker);
  assert.equal(picker.value, '');
  assert.equal(state.pending[1].url, '/api/translator/image');
  assert.equal(state.pending[1].options.method, 'POST');
  assert.equal(state.pending[1].options.body.parts[0][0], 'image');
  assert.equal(state.pending[1].options.body.parts[0][1], photo);
  assert.equal(state.runtime._translatorState.imageBusy, true);
  state.respond(1, { ok: true, text: 'Bonjour' });
  for (let attempt = 0; attempt < 10 && state.pending.length < 3; attempt++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(state.pending.length, 3, 'OCR should trigger translation after recognition');
  assert.equal(state.pending[2].url, '/api/translator');
  assert.equal(JSON.parse(state.pending[2].options.body).text, 'Bonjour');
  state.respond(2, { ok: true, text: 'Привет', detected_language: 'French' });
  await task;
  assert.equal(state.field('output').value, 'Привет');
  assert.equal(state.runtime._translatorState.imageBusy, false);
});

test('user edit while photo recognition is running rejects the stale result', async () => {
  const state = fixture(); await state.initialize();
  state.runtime.FormData = class { append() {} };
  const task = state.runtime.translatorImageSelected({ files: [{ name: 'x.jpg', type: 'image/jpeg', size: 50 }], value: 'x.jpg' });
  state.field('input').value = 'Мой новый текст';
  state.runtime.translatorChanged();
  state.respond(1, { ok: true, text: 'Устаревший текст' });
  await task;
  assert.equal(state.field('input').value, 'Мой новый текст');
  assert.equal(state.pending.length, 2);
});

test('client refuses unsupported, empty or oversized photo before any upload', async () => {
  const state = fixture(); await state.initialize();
  for (const file of [
    { name: 'bad.svg', type: 'image/svg+xml', size: 100 },
    { name: 'empty.jpg', type: 'image/jpeg', size: 0 },
    { name: 'large.png', type: 'image/png', size: 9 * 1024 * 1024 }
  ]) {
    await state.runtime.translatorImageSelected({ files: [file], value: file.name });
    assert.equal(state.pending.length, 1);
    assert.equal(state.field('status').classList.contains('error'), true);
  }
});

test('translator image request keeps auto-reload blocked until completion', async () => {
  const state = fixture(); await state.initialize();
  state.runtime.FormData = class { append() {} };
  const task = state.runtime.translatorImageSelected({ files: [{ name: 'x.png', type: 'image/png', size: 10 }], value: 'x.png' });
  assert.equal(state.runtime._appBusy(), true);
  state.respond(1, { ok: false, error: 'Не удалось прочитать изображение' }, 422);
  await task;
  assert.equal(state.runtime._translatorState.imageBusy, false);
  assert.match(state.field('status').textContent, /Не удалось прочитать/);
});

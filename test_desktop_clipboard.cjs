const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const start = html.indexOf('// ─────── UXPACK v1: своё меню');
const end = html.indexOf('// Own-word editor and offline draft restoration', start);
assert.ok(start >= 0 && end > start);
const source = html.slice(start, end);
function fixture({platform = 'tdesktop', clipboard = {}, command = () => false, storage = new Map(), uid = 111} = {}) {
  const listeners = {}, toasts = [], commands = [], nodes = [];
  function element(tag) {
    return {tagName: tag.toUpperCase(), style: {}, children: [], handlers: {}, value: '', type: 'text',
      isConnected: true, selectionStart: 1, selectionEnd: 3, selectionDirection: 'backward', scrollTop: 25, scrollLeft: 4, events: [],
      addEventListener(name, fn) {this.handlers[name] = fn;},
      appendChild(child) {this.children.push(child); child.parentNode = this;},
      removeChild(child) {
        const disconnect = node => {node.isConnected = false; node.children.forEach(disconnect);};
        if (runtime.document.activeElement === child || child.contains(runtime.document.activeElement)) runtime.document.activeElement = runtime.document.body;
        this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; disconnect(child);
      },
      focus(options) {runtime.document.activeElement = this; this.focusOptions = options;},
      select() {this.focus(); this.setSelectionRange(0, this.value.length, 'forward');},
      setSelectionRange(a, b, direction) {this.selectionStart = a; this.selectionEnd = b; this.selectionDirection = direction || 'none';},
      setRangeText(text, a, b) {this.value = this.value.slice(0, a) + text + this.value.slice(b); this.setSelectionRange(a + text.length, a + text.length);},
      dispatchEvent(ev) {this.events.push(ev.type);}, contains(el) {return this.children.some(child => child === el || child.contains(el));},
      offsetWidth: 100, offsetHeight: 100};
  }
  const runtime = {navigator: {clipboard}, innerWidth: 800, innerHeight: 600, Event,
    Telegram: {WebApp: {platform, initDataUnsafe: {user: {id: uid}}}}, toast(text) {toasts.push(text);}, addEventListener() {},
    localStorage: {getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value)},
    document: {addEventListener(name, fn) {listeners[name] = fn;},
      getElementById() {return null;},
      createElement(tag) {const node = element(tag); nodes.push(node); return node;},
      execCommand(name) {commands.push(name); return command(name, runtime.document.activeElement);}}};
  runtime.window = runtime; runtime.document.body = element('body');
  vm.createContext(runtime); vm.runInContext(source, runtime);
  const input = element('textarea'); input.value = 'abcd'; input.focus();
  function menu(target = input, options = {}) {
    let prevented = false;
    listeners.contextmenu({target, clientX: 20, clientY: 20, preventDefault() {prevented = true;}, ...options});
    return {prevented, click(label, stealFocus = false) {
      const menu = runtime.document.body.children.find(node => node.className === 'ctx-menu');
      const button = menu.children.find(node => node.textContent === label);
      assert.ok(button, label); if (stealFocus) button.focus(); button.handlers.click({stopPropagation() {}});
    }};
  }
  return {runtime, input, menu, toasts, commands, nodes, listeners, element};
}
const flush = () => new Promise(resolve => setImmediate(resolve));
test('browser fields retain native context menu for text and image paste', () => {
  for (const platform of ['unknown', 'web', 'weba', 'webk']) {
    const f = fixture({platform}); assert.equal(f.menu().prevented, false);
  }
});
test('touch and an existing element menu remain native', () => {
  const f = fixture(); assert.equal(f.menu(f.input, {pointerType: 'touch'}).prevented, false);
  assert.equal(f.menu(f.input, {defaultPrevented: true}).prevented, false);
});
test('desktop native paste command inserts without requesting clipboard API', () => {
  let reads = 0;
  const f = fixture({clipboard: {readText() {reads++;}}, command(name, el) {
    if (name !== 'paste') return false;
    el.setRangeText('new', el.selectionStart, el.selectionEnd); el.dispatchEvent(new Event('input')); return true;
  }});
  f.menu().click('Вставить'); assert.equal(f.input.value, 'anewd'); assert.equal(reads, 0);
  assert.deepEqual(f.input.events, ['input']); assert.deepEqual(f.toasts, []);
});
test('async paste replaces the captured selection and emits input', async () => {
  const f = fixture({clipboard: {readText: async () => 'текст'}});
  f.menu().click('Вставить'); await flush();
  assert.equal(f.input.value, 'aтекстd'); assert.deepEqual(f.input.events, ['input']);
});
test('empty or non-text clipboard does not delete selection', async () => {
  const f = fixture({clipboard: {readText: async () => ''}});
  f.menu().click('Вставить'); await flush(); assert.equal(f.input.value, 'abcd');
});
test('denied and missing clipboard preserve text and report a real failure', async () => {
  for (const clipboard of [{}, {readText: async () => {throw new Error('denied');}}]) {
    const f = fixture({clipboard}); f.menu().click('Вставить'); await flush();
    assert.equal(f.input.value, 'abcd'); assert.equal(f.toasts.length, 1);
    assert.match(f.toasts[0], /Доступ к буферу запрещён/);
    assert.ok(!f.toasts.includes('Вставка: Ctrl+V'));
  }
});
test('delayed paste cannot overwrite continued typing or a closed editor', async () => {
  for (const detach of [false, true]) {
    let resolve;
    const f = fixture({clipboard: {readText: () => new Promise(r => {resolve = r;})}});
    f.menu().click('Вставить');
    if (detach) f.input.isConnected = false; else f.input.value = 'new draft';
    resolve('old clipboard'); await flush();
    assert.equal(f.input.value, detach ? 'abcd' : 'new draft');
  }
});
test('failed cut leaves text intact and never claims copy succeeded', async () => {
  const f = fixture({clipboard: {writeText: async () => {throw new Error('denied');}}});
  f.menu().click('Вырезать'); await flush(); assert.equal(f.input.value, 'abcd');
  assert.ok(!f.toasts.includes('Скопировано'));
  assert.equal(f.runtime.document.body.children.length, 0);
});
test('successful copy fallback cuts exactly once and cleans its temporary field', async () => {
  const f = fixture({command: name => name === 'copy'});
  f.menu().click('Вырезать'); await flush(); assert.equal(f.input.value, 'ad');
  assert.deepEqual(f.input.events, ['input']); assert.deepEqual(f.toasts, ['Скопировано']);
  assert.equal(f.runtime.document.body.children.length, 0);
});
test('delayed cut cannot delete newly typed text', async () => {
  let resolve;
  const f = fixture({clipboard: {writeText: () => new Promise(r => {resolve = r;})}});
  f.menu().click('Вырезать'); f.input.value = 'new draft'; resolve(); await flush();
  assert.equal(f.input.value, 'new draft');
});
test('copy restores the source field after menu button focus and preserves selection direction and scroll', async () => {
  const f = fixture({clipboard: {writeText: async () => {}}});
  f.menu().click('Копировать', true); await flush();
  assert.equal(f.runtime.document.activeElement, f.input);
  assert.equal(f.input.selectionStart, 1); assert.equal(f.input.selectionEnd, 3);
  assert.equal(f.input.selectionDirection, 'backward');
  assert.equal(f.input.scrollTop, 25); assert.equal(f.input.scrollLeft, 4);
  assert.equal(f.input.focusOptions.preventScroll, true);
});
test('async clipboard dialog losing focus returns it to the source on completion', async () => {
  let resolve;
  const f = fixture({clipboard: {writeText: () => new Promise(r => {resolve = r;})}});
  f.menu().click('Копировать', true); f.runtime.document.activeElement = f.runtime.document.body;
  resolve(); await flush(); assert.equal(f.runtime.document.activeElement, f.input);
  assert.equal(f.input.selectionStart, 1); assert.equal(f.input.selectionEnd, 3);
});
test('both successful and failed temporary-field copy restore source focus and selection', async () => {
  for (const copied of [true, false]) {
    const f = fixture({command: () => copied}); f.menu().click('Копировать', true); await flush();
    assert.equal(f.runtime.document.activeElement, f.input);
    assert.equal(f.input.selectionStart, 1); assert.equal(f.input.selectionEnd, 3);
    assert.equal(f.input.selectionDirection, 'backward');
    assert.equal(f.runtime.document.body.children.length, 0);
  }
});
test('copy from another text block returns focus to the previously active input', async () => {
  const f = fixture({clipboard: {writeText: async () => {}}});
  const block = f.element('p'); block.innerText = 'example'; block.closest = () => block;
  f.menu(block).click('Копировать текст', true); await flush();
  assert.equal(f.runtime.document.activeElement, f.input);
});
test('Escape restores input focus, while clicking another input leaves that input focused', () => {
  const f = fixture(); f.menu(); f.runtime.document.activeElement = f.runtime.document.body;
  f.listeners.keydown({key: 'Escape'}); assert.equal(f.runtime.document.activeElement, f.input);
  f.menu(); const other = f.element('textarea'); other.focus(); f.listeners.mousedown({target: other});
  assert.equal(f.runtime.document.activeElement, other);
});
test('a late copy response cannot steal focus from another input or a closed editor', async () => {
  for (const detach of [true, false]) {
    let resolve;
    const f = fixture({clipboard: {writeText: () => new Promise(r => {resolve = r;})}});
    f.menu().click('Копировать', true);
    if (detach) {f.input.isConnected = false; f.runtime.document.activeElement = f.runtime.document.body;}
    else f.element('textarea').focus();
    const active = f.runtime.document.activeElement; resolve(); await flush();
    assert.equal(f.runtime.document.activeElement, active);
  }
});
test('a late copy response preserves a newly moved cursor in the same input', async () => {
  let resolve;
  const f = fixture({clipboard: {writeText: () => new Promise(r => {resolve = r;})}});
  f.menu().click('Копировать', true); f.input.setSelectionRange(4, 4);
  resolve(); await flush(); assert.equal(f.input.selectionStart, 4); assert.equal(f.input.selectionEnd, 4);
});
test('cut returns focus and leaves the cursor at the deletion point', async () => {
  const f = fixture({command: name => name === 'copy'}); f.menu().click('Вырезать', true); await flush();
  assert.equal(f.runtime.document.activeElement, f.input); assert.equal(f.input.value, 'ad');
  assert.equal(f.input.selectionStart, 1); assert.equal(f.input.selectionEnd, 1);
});
test('right-click copy returns focus to the clicked input even if another input was previously active', async () => {
  const f = fixture({clipboard: {writeText: async () => {}}});
  f.element('textarea').focus(); f.menu(f.input).click('Копировать'); await flush();
  assert.equal(f.runtime.document.activeElement, f.input);
});
test('denied async copy restores focus even if its clipboard dialog blurred the input', async () => {
  let reject;
  const f = fixture({clipboard: {writeText: () => new Promise((resolve, r) => {reject = r;})}});
  f.menu().click('Копировать', true); f.runtime.document.activeElement = f.runtime.document.body;
  reject(new Error('denied')); await flush();
  assert.equal(f.runtime.document.activeElement, f.input);
  assert.equal(f.input.selectionStart, 1); assert.equal(f.input.selectionEnd, 3);
});
test('native mode leaves the trusted context event untouched instead of reading the clipboard', () => {
  let reads = 0;
  const f = fixture({clipboard: {readText() {reads++;}}}); f.runtime._ctxSetNative(true);
  assert.equal(f.menu().prevented, false); assert.equal(reads, 0);
  assert.equal(f.runtime.document.body.children.length, 0);
});
test('native mode includes readonly fields and contenteditable', () => {
  const f = fixture(); f.runtime._ctxSetNative(true);
  f.input.readOnly = true; assert.equal(f.menu().prevented, false);
  const content = f.element('div'); content.isContentEditable = true;
  assert.equal(f.menu(content).prevented, false);
});
test('native mode persists on reopening and remains isolated by Telegram user', () => {
  const storage = new Map(); const f = fixture({storage}); f.runtime._ctxSetNative(true);
  assert.equal(fixture({storage}).menu().prevented, false);
  assert.equal(fixture({storage, uid: 222}).menu().prevented, true);
});
test('switching from the menu is reversible from the System control', () => {
  const f = fixture(); f.menu().click('Включить системное меню', true);
  assert.equal(f.runtime.document.activeElement, f.input); assert.equal(f.menu().prevented, false);
  assert.match(f.runtime._ctxNativeSettingsHtml(), /id="ctx-native-toggle"/);
  assert.match(f.runtime._ctxNativeSettingsHtml(), / checked/);
  f.runtime._ctxSetNative(false); assert.equal(f.menu().prevented, true);
});
test('native settings are desktop-only and leave element-specific menus intact', () => {
  assert.equal(fixture({platform: 'android'}).runtime._ctxNativeSettingsHtml(), '');
  assert.equal(fixture({platform: 'weba'}).runtime._ctxNativeSettingsHtml(), '');
  const f = fixture(); f.runtime._ctxSetNative(true);
  assert.equal(f.menu(f.input, {defaultPrevented: true}).prevented, false);
});

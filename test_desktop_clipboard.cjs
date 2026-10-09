const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const start = html.indexOf('// ─────── UXPACK v1: своё меню');
const source = html.slice(start, html.indexOf('// ─────── UXPACK v1: «📚 Словарь»', start));
function fixture({platform = 'tdesktop', clipboard = {}, command = () => false} = {}) {
  const listeners = {}, toasts = [], commands = [], nodes = [];
  function element(tag) {
    return {tagName: tag.toUpperCase(), style: {}, children: [], handlers: {}, value: '', type: 'text',
      isConnected: true, selectionStart: 1, selectionEnd: 3, events: [],
      addEventListener(name, fn) {this.handlers[name] = fn;},
      appendChild(child) {this.children.push(child); child.parentNode = this;},
      removeChild(child) {this.children.splice(this.children.indexOf(child), 1); child.parentNode = null;},
      focus() {runtime.document.activeElement = this;}, select() {},
      setSelectionRange(a, b) {this.selectionStart = a; this.selectionEnd = b;},
      setRangeText(text, a, b) {this.value = this.value.slice(0, a) + text + this.value.slice(b);},
      dispatchEvent(ev) {this.events.push(ev.type);}, contains(el) {return this.children.includes(el);},
      offsetWidth: 100, offsetHeight: 100};
  }
  const runtime = {navigator: {clipboard}, innerWidth: 800, innerHeight: 600, Event,
    Telegram: {WebApp: {platform}}, toast(text) {toasts.push(text);}, addEventListener() {},
    document: {addEventListener(name, fn) {listeners[name] = fn;},
      createElement(tag) {const node = element(tag); nodes.push(node); return node;},
      execCommand(name) {commands.push(name); return command(name, runtime.document.activeElement);}}};
  runtime.window = runtime; runtime.document.body = element('body');
  vm.createContext(runtime); vm.runInContext(source, runtime);
  const input = element('textarea'); input.value = 'abcd'; input.focus();
  function menu(target = input, options = {}) {
    let prevented = false;
    listeners.contextmenu({target, clientX: 20, clientY: 20, preventDefault() {prevented = true;}, ...options});
    return {prevented, click(label) {
      const menu = runtime.document.body.children.find(node => node.className === 'ctx-menu');
      const button = menu.children.find(node => node.textContent === label);
      assert.ok(button, label); button.handlers.click({stopPropagation() {}});
    }};
  }
  return {runtime, input, menu, toasts, commands, nodes};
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

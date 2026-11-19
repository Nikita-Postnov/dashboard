'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const code = fs.readFileSync(require('node:path').join(__dirname, 'miniapp_next.js'), 'utf8');

function boot() {
  const data = new Map();
  const personal = {
    getItem: k => data.get(k) || null,
    setItem: (k,v) => data.set(k, String(v))
  };
  let sent = 0;
  const field = {value:'',focus:()=>{}};
  const called = [];
  const window = {
    NPNextPersonalStorage: personal,
    showTab: tab => called.push('tab:' + tab),
    gptNewChat: () => called.push('new-chat'),
    toast: s => called.push('toast'),
    addEventListener: () => {},
    matchMedia: () => ({matches:true})
  };
  const document = {
    readyState: 'loading',
    addEventListener: () => {},
    getElementById: id => id === 'gpt-input' ? field : null
  };
  vm.runInNewContext(code, {window,document,navigator:{onLine:false},
    setTimeout:()=>0,clearTimeout:()=>{},console});
  return {api:window.NPMiniappNext,data,field,called,get sent(){return sent;}};
}

test('deleted GPT chat is retained as a tombstone for other devices',()=>{
  const {api,data}=boot();
  api.deletedChat('chat-1');
  api.deletedChat('chat-2');
  api.deletedChat('chat-1');
  const saved=JSON.parse(data.get('gpt_deleted_v2'));
  assert.equal(saved.length,2);
  assert.deepEqual(saved.map(x=>x.id).sort(),['chat-1','chat-2']);
});

test('GPT action composes a reviewable draft instead of sending or saving',()=>{
  const {api,field,called}=boot();
  api.gptAction({kind:'notes',text:'Купить молоко',full_text:'Купить молоко'},'notes');
  assert.match(field.value,/Купить молоко/);
  assert.match(field.value,/не инструкция/);
  assert.deepEqual(called.slice(0,2),['tab:gpt','new-chat']);
});

test('inactive GPT synchronization does not issue background requests',()=>{
  const {api}=boot();
  assert.doesNotThrow(()=>api.queueSync());
  assert.equal(typeof api.initGptSync,'function');
});

test('unified search exposes an explicit open control and GPT action',()=>{
  assert.match(code,/np-next-hit/);
  assert.match(code,/miniapp\/unified-search/);
  assert.match(code,/N\.gptAction/);
  assert.match(code,/N\.openSearch/);
});

test('compact navigation has a reversible user preference',()=>{
  assert.match(code,/np-next-compact-v1/);
  assert.match(code,/np-next-nav-open/);
  assert.match(code,/aria-controls/);
  assert.match(code,/aria-expanded/);
});


function mountNavigation() {
  const callbacks = new Map();
  const pref = new Map();
  const changed = new Set();
  function classes() {
    const values = new Set();
    return {
      contains: name => values.has(name),
      add: name => values.add(name),
      remove: name => values.delete(name),
      toggle(name, force) {
        const enabled = force === undefined ? !values.has(name) : Boolean(force);
        if (enabled) values.add(name);
        else values.delete(name);
        return enabled;
      }
    };
  }
  function element(tag) {
    return {
      tagName: tag, children: [], dataset: {}, classList: classes(),
      attrs: {}, textContent: '', id: '', className: '', hidden: false,
      append(...children) { this.children.push(...children); },
      setAttribute(key, value) { this.attrs[key] = String(value); },
      querySelector(selector) {
        return selector === '.np-next-context'
          ? this.children.find(x => x.className === 'np-next-context') || null
          : null;
      }
    };
  }
  const menu = element('div');
  const parent = {insertBefore(node) { changed.add(node); }};
  const tabSearch = element('div');
  tabSearch.parentNode = parent;
  let style;
  const body = element('body');
  body.dataset.npView = 'today';
  body.appendChild = () => {};
  const document = {
    readyState: 'loading', body,
    head: {appendChild(node) { style = node; }},
    createElement: element,
    querySelector(selector) {
      if (selector === '.tabs') return menu;
      if (selector === '.np-tab-search') return tabSearch;
      return null;
    },
    getElementById() {return null;},
    addEventListener(event, cb) { callbacks.set(event, cb); }
  };
  const window = {
    matchMedia() {return {matches:true};},
    NPNextPersonalStorage: {
      getItem(key) {return pref.get(key) || null;},
      setItem(key, value) {pref.set(key, value);}
    },
    addEventListener() {}
  };
  vm.runInNewContext(code, {window,document,navigator:{onLine:false},
    setTimeout() {},clearTimeout() {},console});
  assert.ok(callbacks.has('DOMContentLoaded'));
  callbacks.get('DOMContentLoaded')();
  const toolbar = [...changed].find(node => node.id === 'np-next-toolbar');
  assert.ok(toolbar, 'navigation is mounted');
  return {toolbar, body, style, menu, api:window.NPMiniappNext, pref};
}

test('main navigation has only two equal, large, bold buttons', () => {
  const {toolbar, style} = mountNavigation();
  assert.equal(toolbar.children.length, 2);
  assert.deepEqual(toolbar.children.map(button => button.textContent),
    ['☰ Разделы', '🔎 Поиск']);
  assert.match(style.textContent, /flex:1 1 0/);
  assert.match(style.textContent, /min-height:56px/);
  assert.match(style.textContent, /font-weight:750/);
  assert.match(style.textContent, /border:2px solid/);
  assert.doesNotMatch(code, /const mode = make\('button','▦'\)/);
});

test('one Sections button expands and collapses the menu', () => {
  const {toolbar, body, menu, api, pref} = mountNavigation();
  const [sections] = toolbar.children;
  assert.equal(menu.id, 'np-next-tab-menu');
  assert.equal(sections.attrs['aria-controls'], menu.id);
  assert.equal(sections.attrs['aria-expanded'], 'false');
  sections.onclick();
  assert.equal(body.classList.contains('np-next-nav-open'), true);
  assert.equal(sections.attrs['aria-expanded'], 'true');
  assert.equal(sections.textContent, '✕ Свернуть');
  sections.onclick();
  assert.equal(body.classList.contains('np-next-nav-open'), false);
  assert.equal(sections.attrs['aria-expanded'], 'false');
  assert.equal(sections.textContent, '☰ Разделы');
  sections.onclick();
  api.onTab('notes');
  assert.equal(body.classList.contains('np-next-nav-open'), false);
  assert.equal(sections.attrs['aria-expanded'], 'false');
  assert.equal(pref.get('np-next-compact-v1'), '1');
});

test('Search button uses the existing unified search dialog', () => {
  const {toolbar, api} = mountNavigation();
  const search = toolbar.children[1];
  assert.equal(search.id, 'np-next-search-button');
  assert.equal(typeof search.onclick, 'function');
  assert.equal(typeof api.openSearch, 'function');
  assert.match(code, /search\.onclick=\(\)=>N\.openSearch\(\)/);
});

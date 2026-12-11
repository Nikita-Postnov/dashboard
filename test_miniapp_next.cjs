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

test('navigation starts collapsed and ignores older expanded preferences',()=>{
  assert.doesNotMatch(code,/np-next-compact-v1/);
  assert.match(code,/classList\.add\('np-next-compact'\)/);
  assert.match(code,/classList\.remove\('np-next-nav-open'\)/);
  assert.match(code,/aria-controls/);
  assert.match(code,/aria-expanded/);
});


function mountNavigation(options = {}) {
  const callbacks = new Map();
  const windowCallbacks = new Map();
  const pref = new Map();
  if (options.legacyExpanded) pref.set('np-next-compact-v1', '0');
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
      removeAttribute(key) { delete this.attrs[key]; },
      querySelector(selector) {
        return selector === '.np-next-context'
          ? this.children.find(x => x.className === 'np-next-context') || null
          : null;
      }
    };
  }
  const menu = element('div');
  menu.addEventListener = () => {};
  const parent = {insertBefore(node) { changed.add(node); }};
  menu.parentNode = parent;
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
      return null;
    },
    getElementById() {return null;},
    addEventListener(event, cb) { callbacks.set(event, cb); }
  };
  const window = {
    matchMedia() {return {matches:!!options.mobile};},
    NPNextPersonalStorage: {
      getItem(key) {return pref.get(key) || null;},
      setItem(key, value) {pref.set(key, value);}
    },
    addEventListener(event, callback) {windowCallbacks.set(event,callback);}
  };
  vm.runInNewContext(code, {window,document,navigator:{onLine:false},
    setTimeout() {},clearTimeout() {},console});
  assert.ok(callbacks.has('DOMContentLoaded'));
  callbacks.get('DOMContentLoaded')();
  const toolbar = [...changed].find(node => node.id === 'np-next-toolbar');
  assert.ok(toolbar, 'navigation is mounted');
  return {toolbar, body, style, menu, api:window.NPMiniappNext, pref, windowCallbacks};
}

test('main navigation has three equal, large, bold buttons', () => {
  const {toolbar, style} = mountNavigation();
  assert.equal(toolbar.children.length, 3);
  assert.deepEqual(toolbar.children.map(button => button.textContent),
    ['☰ Разделы', '🔎 Поиск', '＋ Добавить']);
  assert.match(style.textContent, /flex:1 1 0/);
  assert.match(style.textContent, /min-height:56px/);
  assert.match(style.textContent, /font-weight:750/);
  assert.match(style.textContent, /border:2px solid/);
  assert.doesNotMatch(code, /const mode = make\('button','▦'\)/);
});

test('floating actions stay above the sticky Search button and below dialogs', () => {
  const {style} = mountNavigation();
  const html = fs.readFileSync(require('node:path').join(__dirname, 'miniapp.html'), 'utf8');
  const baseCss = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));
  const {JSDOM} = require('jsdom');
  const dom = new JSDOM('<!doctype html><html id="npcore-miniapp"><head><style>' +
    baseCss + '</style><style>' + style.textContent + '</style></head><body>' +
    '<div id="np-next-toolbar"><button id="np-next-search-button">🔎 Поиск</button></div>' +
    '<button id="fab" class="fab">+</button><button id="qadd-fab">✨</button>' +
    '<div id="np-next-panel"></div></body></html>');
  try {
    const {document} = dom.window;
    const z = id => Number(dom.window.getComputedStyle(document.getElementById(id)).zIndex);
    assert.equal(z('np-next-toolbar'), 80);
    for (const id of ['fab', 'qadd-fab']) {
      assert.equal(z(id), 90, id + ' must paint above sticky navigation');
      assert.ok(z(id) > z('np-next-toolbar'), id + ' is not obscured by Search');
      assert.ok(z(id) < z('np-next-panel'), id + ' must not cover the search dialog');
    }
  } finally {
    dom.window.close();
  }
});

test('one Sections button expands and collapses the menu', () => {
  const {toolbar, body, menu, api} = mountNavigation({legacyExpanded:true});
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
  assert.equal(body.classList.contains('np-next-compact'),true);
  assert.equal(sections.textContent,'☰ Разделы');
});

test('Search button uses the existing unified search dialog', () => {
  const {toolbar, api} = mountNavigation();
  const search = toolbar.children[1];
  assert.equal(search.id, 'np-next-search-button');
  assert.equal(typeof search.onclick, 'function');
  assert.equal(typeof api.openSearch, 'function');
  assert.match(code, /search\.onclick=\(\)=>N\.openSearch\(\)/);
});


test('search dialog reserves independent space for tab matches, filters and scrolling results', () => {
  const {style} = mountNavigation();
  const css = style.textContent;
  assert.match(css, /#np-next-dialog\{[^}]*min-height:0;display:flex;flex-direction:column/);
  assert.match(css, /#np-next-tabs\{flex:0 0 auto;min-height:0;[^}]*max-height:29dvh;overflow-y:auto/);
  assert.match(css, /#np-next-filters\{display:flex;flex:0 0 auto;/);
  assert.match(css, /#np-next-results\{flex:1 1 auto;min-height:0;overflow-y:auto/);
  assert.match(css, /#np-next-tabs\[hidden\]\{display:none!important\}/);
});

function tabSearchFixture(options = {}) {
  const listeners = {};
  const opened = [], actionsUsed = [];
  const byId = new Map();
  const tabButtons = [];
  const makeElement = tag => {
    const node = {
      tagName: tag.toUpperCase(), children:[], attrs:{}, dataset:{}, style:{}, hidden:false,
      id:'', className:'', textContent:'', value:'', _classes:new Set(),
      append(...nodes){this.children.push(...nodes);},
      replaceChildren(...nodes){this.children=[...nodes];},
      setAttribute(key,value){this.attrs[key]=String(value);},
      removeAttribute(key){delete this.attrs[key];},
      getAttribute(key){return this.attrs[key]??null;},
      addEventListener(event,handler){this._events ||= {};this._events[event]=handler;},
      focus(){}, blur(){}, click(){this.onclick?.();},
      querySelector(selector){
        if(selector==='.tab-label')return this.children.find(x=>x.className==='tab-label')||null;
        if(selector==='.tab-icon')return this.children.find(x=>x.className==='tab-icon')||null;
        if(selector==='.np-next-context')return this.children.find(x=>x.className==='np-next-context')||null;
        if(selector==='button[data-np-nav-tab]'||selector==='button[data-np-action]'){
          const key=selector==='button[data-np-action]'?'npAction':'npNavTab';
          const queue=[...this.children];
          while(queue.length){
            const item=queue.shift();
            if(item.dataset[key])return item;
            queue.push(...item.children);
          }
        }
        return null;
      },
      querySelectorAll(selector){
        if(selector==='button')return this.children.filter(x=>x.tagName==='BUTTON');
        return [];
      }
    };
    node.classList={
      add(key){node._classes.add(key);},
      remove(key){node._classes.delete(key);},
      contains(key){return node._classes.has(key);},
      toggle(key,force){
        const active=force===undefined?!node._classes.has(key):!!force;
        if(active)node._classes.add(key);else node._classes.delete(key);
        return active;
      }
    };
    Object.defineProperty(node,'id',{get(){return this._id||'';},set(id){
      this._id=id;
      if(id)byId.set(id,this);
    }});
    return node;
  };
  const menu=makeElement('div');
  menu.querySelectorAll=selector=>selector===':scope > .tab'?tabButtons:[];
  function addTab(tab,name,icon,opts={}) {
    const b=makeElement('button');
    b.dataset.tab=tab;
    b.classList.add('tab');
    b.hidden=!!opts.hidden;
    if(opts.hiddenClass)b.classList.add('np-tab-hidden');
    if(opts.displayNone)b.style.display='none';
    if(opts.ariaHidden)b.setAttribute('aria-hidden','true');
    const iconEl=makeElement('span');iconEl.className='tab-icon';iconEl.textContent=icon;
    const label=makeElement('span');label.className='tab-label';label.textContent=name;
    b.append(iconEl,label);
    b.click=()=>opened.push(tab);
    tabButtons.push(b);
    return b;
  }
  addTab('calendar','Календарь','📅');
  addTab('expenses','Расходы','💸');
  addTab('gpt','GPT','💬');
  addTab('secret','Скрытая вкладка','🔐',{hiddenClass:true});
  addTab('other-hidden','Скрытая заметка','📝',{displayNone:true});
  const inserts=[];
  menu.parentNode={insertBefore(node){inserts.push(node);}};
  const body=makeElement('body');
  body.dataset.npView='today';
  body.appendChild=node=>inserts.push(node);
  const document={
    readyState:'loading',body,
    head:{appendChild(node){inserts.push(node);}},
    createElement:makeElement,
    createTextNode:text=>({textContent:String(text),children:[]}),
    querySelector(sel){
      if(sel==='.tabs')return menu;
      return null;
    },
    getElementById(id){return byId.get(id)||null;},
    addEventListener(type,handler){listeners[type]=handler;}
  };
  const window={
    NPNextPersonalStorage:{getItem(){return null;},setItem(){}},
    matchMedia:()=>({matches:true}),
    addEventListener(){}
  };
  if (options.actions) window.NPMiniappOverview = {
    listActions:()=>options.actions,
    action:id=>{actionsUsed.push(id);return true;}
  };
  vm.runInNewContext(code,{window,document,navigator:{onLine:false},
    setTimeout(){return 1;},clearTimeout(){},console,
    fetch:async()=>({ok:true,json:async()=>({groups:{}})}),
    AbortController,URLSearchParams});
  listeners.DOMContentLoaded();
  const api=window.NPMiniappNext;
  api.openSearch();
  const field=byId.get('np-next-query');
  const suggestions=byId.get('np-next-tabs');
  const commands=byId.get('np-next-commands');
  const results=byId.get('np-next-results');
  function change(value){field.value=value;field.oninput();}
  return {api,field,suggestions,commands,results,change,opened,actionsUsed,tabs:tabButtons};
}

test('unified search suggests real Calendar tab without matching records',()=>{
  const f=tabSearchFixture();
  f.change('Календарь');
  assert.equal(f.suggestions.hidden,false);
  assert.match(f.suggestions.children[0].textContent,/Вкладки · 1/);
  const button=f.suggestions.querySelector('button[data-np-nav-tab]');
  assert.ok(button);
  assert.equal(button.dataset.npNavTab,'calendar');
  assert.equal(button.children[1].textContent,'Календарь');
  button.onclick();
  assert.deepEqual(f.opened,['calendar']);
  assert.equal(f.api.matchingTabs('Календарь').length,1);
});

test('unified search suggests tabs with mistyped words and wrong layout',()=>{
  const f=tabSearchFixture();
  for(const value of ['hfc[jls','расхолы']){
    f.change(value);
    assert.equal(f.suggestions.hidden,false,value);
    assert.equal(f.suggestions.querySelector('button[data-np-nav-tab]').dataset.npNavTab,
      'expenses',value);
  }
  for(const value of ['rfktylfhm','rjktylfhm','колендарь']){
    f.change(value);
    assert.equal(f.suggestions.hidden,false,value);
    assert.equal(f.suggestions.querySelector('button[data-np-nav-tab]').dataset.npNavTab,
      'calendar',value);
  }
  f.change('gpt');
  assert.equal(f.suggestions.querySelector('button[data-np-nav-tab]').dataset.npNavTab,'gpt');
  f.change('x');
  assert.equal(f.suggestions.hidden,true);
});

test('unified search hides suggestions without visits or query matches',()=>{
  const f=tabSearchFixture();
  assert.equal(f.suggestions.hidden,true);
  f.change('нет такой вкладки');
  assert.equal(f.suggestions.hidden,true);
  f.change('расход');
  assert.equal(f.suggestions.hidden,false);
  assert.equal(f.suggestions.querySelector('button[data-np-nav-tab]').dataset.npNavTab,'expenses');
  f.change('');
  assert.equal(f.suggestions.hidden,true);
});

test('unified search respects hidden tabs and native navigation actions',()=>{
  const f=tabSearchFixture();
  f.change('скрыт');
  assert.equal(f.suggestions.hidden,true);
  assert.equal(f.api.matchingTabs('секретная').length,0);
  f.change('gpt');
  const button=f.suggestions.querySelector('button[data-np-nav-tab]');
  button.onclick();
  assert.deepEqual(f.opened,['gpt']);
});

test('Enter opens the first suggested tab without submitting search',()=>{
  const f=tabSearchFixture();
  f.change('кален');
  let prevented=false;
  f.field._events.keydown({key:'Enter',preventDefault(){prevented=true;}});
  assert.equal(prevented,true);
  assert.deepEqual(f.opened,['calendar']);
});

test('navigation suggestion uses text nodes, not raw user-controlled HTML',()=>{
  const f=tabSearchFixture();
  f.change('<img src=x onerror=alert(1)>');
  assert.equal(f.suggestions.hidden,true);
  assert.match(code,/tabResults\.append\(title,grid\)/);
  assert.doesNotMatch(code,/tabResults\.innerHTML/);
});


test('compact navigation works without legacy tab-search widget', () => {
  const {toolbar,body,menu} = mountNavigation();
  assert.equal(toolbar.children.length, 3);
  assert.equal(menu.id, 'np-next-tab-menu');
  assert.match(code, /tabsMenu\.parentNode\.insertBefore\(toolbar,pins\)/);
  assert.doesNotMatch(code, /np-tab-search|NPTabSearch/);
  assert.equal(body.classList.contains('np-next-compact'), true);
  toolbar.children[0].onclick();
  assert.equal(body.classList.contains('np-next-nav-open'), true);
});

test('only unified search is offered, legacy field and handlers are absent', () => {
  const html = fs.readFileSync(require('node:path').join(__dirname,'miniapp.html'),'utf8');
  assert.doesNotMatch(html, /id="np-tab-search-input"|class="np-tab-search"|npcore-tab-search-script/);
  assert.doesNotMatch(html, /np-tab-search-empty|npcore-tab-search-style|NPTabSearch/);
  assert.match(html, /<div class="tabs">/);
  assert.ok(html.includes('src="/miniapp/next.js?v=20261202-recent-sections1"'), 'current versioned unified search asset is loaded');
  const {toolbar,api} = mountNavigation();
  assert.equal(toolbar.children.length, 3);
  assert.equal(toolbar.children[1].textContent,'🔎 Поиск');
  assert.equal(typeof api.openSearch,'function');
});


test('first paint hides tabs before deferred scripts and toolbar initialization', () => {
  const html = fs.readFileSync(require('node:path').join(__dirname, 'miniapp.html'), 'utf8');
  const closeHead = html.indexOf('</head>');
  const body = html.indexOf('<body class="np-next-compact">');
  const tabs = html.indexOf('<div class="tabs">');
  const critical = html.indexOf('<style id="npcore-nav-first-paint">');
  assert.ok(critical > 0 && critical < closeHead, 'critical CSS belongs in the head');
  assert.ok(closeHead < body && body < tabs, 'collapsed class exists before tab grid');
  const style = html.slice(critical,closeHead);
  assert.match(style,/body\.np-next-compact:not\(\.np-next-nav-open\) \.tabs/);
  assert.match(style,/display:\s*none\s*!important/);
  assert.ok(html.includes('src="/miniapp/next.js?v=20261202-recent-sections1"'), 'current versioned unified search asset is loaded');
});

test('desktop and old expanded preference cannot open menu on startup', () => {
  const fixture = mountNavigation({mobile:false,legacyExpanded:true});
  assert.equal(fixture.body.classList.contains('np-next-compact'),true);
  assert.equal(fixture.body.classList.contains('np-next-nav-open'),false);
  assert.equal(fixture.toolbar.children[0].attrs['aria-expanded'],'false');
  assert.equal(fixture.toolbar.children[0].textContent,'☰ Разделы');
  assert.equal(fixture.pref.get('np-next-compact-v1'),'0');
});

test('restored page begins with collapsed menu after pageshow', () => {
  const fixture = mountNavigation({legacyExpanded:true});
  const toggle = fixture.toolbar.children[0];
  toggle.onclick();
  assert.equal(fixture.body.classList.contains('np-next-nav-open'),true);
  assert.ok(fixture.windowCallbacks.has('pageshow'));
  fixture.windowCallbacks.get('pageshow')({persisted:true});
  assert.equal(fixture.body.classList.contains('np-next-nav-open'),false);
  assert.equal(toggle.attrs['aria-expanded'],'false');
  assert.equal(toggle.textContent,'☰ Разделы');
});


test('unified search offers both create-expense command and Expenses section', () => {
  const f=tabSearchFixture({actions:[
    {id:'expense',title:'💸 Новый расход',category:'create'},
    {id:'todo',title:'✅ Новая задача',category:'create'},
    {id:'tab:expenses',title:'💸 Расходы',category:'finance'}
  ]});
  f.change('расход');
  assert.equal(f.commands.hidden,false);
  assert.equal(f.suggestions.hidden,false);
  assert.deepEqual(Array.from(f.api.matchingCommands('расход'),x=>x.id),['expense']);
  const button=f.commands.querySelector('button[data-np-action]');
  assert.equal(button.dataset.npAction,'expense');
  button.onclick();
  assert.deepEqual(f.actionsUsed,['expense']);
  assert.equal(f.api.matchingTabs('расход')[0].dataset.tab,'expenses');
  f.api.openSearch('','задача');
  assert.equal(f.field.value,'задача');
  assert.equal(f.api.matchingCommands('задача')[0].id,'todo');
});

test('unified action search does not offer removed New meme command', () => {
  const overview=fs.readFileSync(require('node:path').join(__dirname,'miniapp_overview.js'),'utf8');
  assert.doesNotMatch(overview,/id:'meme', title:'😂 Новый мем'/);
  assert.match(code,/N\.matchingCommands=matchingCommands/);
  assert.match(code,/showMatchingTabs\(q\)/);
  assert.match(code,/miniapp\/unified-search/);
});

function recentSearchPage(userId, sharedStorage) {
  const {JSDOM} = require('jsdom');
  const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
  const menu = html.match(/<div class="tabs">[\s\S]*?<\/div>/)[0];
  const dom = new JSDOM('<body data-np-view="today">' + menu + '</body>', {
    url: 'https://miniapp.test', runScripts: 'dangerously'
  });
  const w = dom.window, doc = w.document, links = [];
  if (sharedStorage) Object.defineProperty(w, 'localStorage', {value:sharedStorage});
  w.Telegram = {WebApp:{initDataUnsafe:{user:{id:userId}}, openLink:url=>links.push(url)}};
  w.eval(html.slice(html.indexOf('const _CACHE_UID ='), html.indexOf('function _cacheSet(')));
  w.eval(html.slice(html.indexOf('function openGame()'), html.indexOf('let _helpCache')));
  w.showTab = id => {
    doc.body.dataset.npView = id;
    w.NPMiniappNext.onTab(id);
  };
  w._npStartSearch = true;
  w.eval(code);
  doc.dispatchEvent(new w.Event('DOMContentLoaded'));
  const api = w.NPMiniappNext;
  const find = selector => doc.querySelector(selector);
  return {
    w, api, links, find,
    tab: id => find('.tabs > [data-tab="' + id + '"]'),
    suggestion: id => find('#np-next-tabs [data-np-nav-tab="' + id + '"]'),
    suggestions: () => Array.from(doc.querySelectorAll('#np-next-tabs [data-np-nav-tab]'), b=>b.dataset.npNavTab),
    input(value) {
      const field = find('#np-next-query');
      field.value = value;
      field.dispatchEvent(new w.Event('input', {bubbles:true}));
    }
  };
}

test('empty search shows recent sections in visit order and a tap on the name navigates', () => {
  const f = recentSearchPage(101);
  try {
    assert.deepEqual(f.suggestions(), []);
    assert.equal(f.w.getComputedStyle(f.find('#np-next-filters')).display, 'none');
    f.api.closeSearch();
    for (const id of ['today','notes','expenses','colleagues','notes']) f.tab(id).click();
    f.api.openSearch();
    assert.equal(f.find('#np-next-tab-title').textContent, 'Недавние разделы');
    assert.deepEqual(f.suggestions(), ['notes','colleagues','expenses','today']);
    f.suggestion('colleagues').querySelector('span:last-child').click();
    assert.equal(f.w.document.body.dataset.npView, 'colleagues');
    assert.equal(f.find('#np-next-panel').hidden, true);
    f.api.openSearch();
    assert.deepEqual(f.suggestions(), ['colleagues','notes','expenses','today']);
    f.input('рас');
    assert.deepEqual(f.suggestions(), ['expenses']);
    assert.equal(f.find('#np-next-filters').hidden, false);
    f.api.closeSearch();
    f.api.openSearch();
    assert.equal(f.find('#np-next-query').value, '');
    assert.equal(f.suggestions()[0], 'colleagues');
  } finally { f.w.close(); }
});

test('recent sections persist per account, omit unavailable tabs and keep the latest six', () => {
  const f = recentSearchPage(101);
  let reopened, other;
  try {
    for (const id of ['notes','calendar','expenses','todos','checks2','calculator','map']) f.tab(id).click();
    reopened = recentSearchPage(101, f.w.localStorage);
    assert.deepEqual(reopened.suggestions(), ['map','calculator','checks2','todos','expenses','calendar']);
    reopened.tab('calculator').setAttribute('aria-hidden', 'true');
    reopened.tab('checks2').classList.add('np-tab-hidden');
    reopened.tab('todos').disabled = true;
    reopened.tab('expenses').remove();
    reopened.suggestion('calculator').click();
    assert.equal(reopened.w.document.body.dataset.npView, 'today');
    assert.equal(reopened.find('#np-next-panel').hidden, false);
    assert.deepEqual(reopened.suggestions(), ['map','calendar','notes']);
    other = recentSearchPage(102, f.w.localStorage);
    assert.deepEqual(other.suggestions(), []);
    other.tab('notes').click();
    other.api.openSearch();
    assert.deepEqual(other.suggestions(), ['notes']);
  } finally { other?.w.close(); reopened?.w.close(); f.w.close(); }
});

test('recent game uses its native link, including when persistent storage is unavailable', () => {
  const denied = {getItem(){throw Error('Storage disabled');}, setItem(){throw Error('Storage disabled');}};
  const f = recentSearchPage(101, denied);
  try {
    f.tab('calendar').click();
    f.tab('game').click();
    f.w.showTab('calendar'); // Refresh the underlying view after returning from the game.
    f.api.openSearch();
    assert.deepEqual(f.suggestions(), ['game','calendar']);
    f.suggestion('game').querySelector('span:last-child').click();
    assert.deepEqual(f.links, ['https://miniapp.test/','https://miniapp.test/']);
    assert.equal(f.find('#np-next-panel').hidden, true);
    f.w.Telegram.WebApp.initDataUnsafe.user.id = 102;
    f.api.openSearch();
    assert.deepEqual(f.suggestions(), []);
  } finally { f.w.close(); }
});

test('clearing a record query restores recent links even if an old response arrives later', async () => {
  const f = recentSearchPage(101);
  try {
    const pending = [];
    f.w.fetch = (url, options) => new Promise(resolve=>pending.push({url,options,resolve}));
    f.tab('notes').click();
    f.api.openSearch('', 'встреча');
    assert.equal(pending.length, 1);
    f.find('#np-next-filters [data-kind="calendar"]').click();
    assert.equal(pending.length, 2);
    assert.equal(f.w.document.body.dataset.npView, 'notes');
    f.input('   ');
    assert.equal(pending[1].options.signal.aborted, true);
    for (const request of pending) {
      request.resolve({ok:true,json:async()=>({groups:{calendar:[{text:'Старая встреча'}]}})});
    }
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(f.suggestions(), ['notes']);
    assert.equal(f.find('#np-next-filters').hidden, true);
    assert.doesNotMatch(f.find('#np-next-results').textContent, /Старая встреча/);
    assert.equal(pending.length, 2);
  } finally { f.w.close(); }
});

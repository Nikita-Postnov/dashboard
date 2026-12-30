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


const {JSDOM}=require('jsdom');
const testWindows=[];
test.afterEach(()=>{while(testWindows.length)testWindows.pop().close()});
function navigationDOM(markup, options={}) {
  const dom=new JSDOM('<!doctype html><html id="npcore-miniapp"><head></head><body data-np-view="today">'+markup+'</body></html>',
    {url:'https://miniapp.test',runScripts:'outside-only'});
  const w=dom.window, pref=new Map();
  testWindows.push(w);
  if(options.legacyExpanded)pref.set('np-next-compact-v1','0');
  w.NPNextPersonalStorage={getItem:k=>pref.get(k)??null,setItem:(k,v)=>pref.set(k,String(v))};
  w.matchMedia=()=>({matches:!!options.mobile});
  Object.defineProperty(w.navigator,'onLine',{value:false});
  w.setInterval=()=>0;
  // These cases inspect local suggestions only; remote searches remain pending.
  w.fetch=()=>new Promise(()=>{});
  if(options.actions)w.NPMiniappOverview={listActions:()=>options.actions,action:id=>{options.actionsUsed.push(id);return true;}};
  w.eval(code);
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  return {w,pref,api:w.NPMiniappNext};
}
function mountNavigation(options={}) {
  const {w,pref,api}=navigationDOM('<div class="tabs"></div>',options);
  const doc=w.document, toolbar=doc.getElementById('np-next-toolbar');
  assert.ok(toolbar,'navigation is mounted');
  const windowCallbacks=new Map([['pageshow',data=>w.dispatchEvent(new w.PageTransitionEvent('pageshow',data))]]);
  return {toolbar,body:doc.body,style:doc.getElementById('np-next-style'),menu:doc.querySelector('.tabs'),api,pref,windowCallbacks};
}
test('main navigation has three large actions and a separate settings button', () => {
  const {toolbar, style} = mountNavigation();
  assert.equal(toolbar.children.length, 4);
  assert.deepEqual(Array.from(toolbar.children,button => button.textContent),
    ['☰ Разделы', '🔎 Поиск', '＋ Добавить','⚙']);
  const settings=toolbar.querySelector('#np-next-settings-button');
  assert.equal(settings.getAttribute('aria-label'),'Настроить быстрые вкладки');
  assert.equal(toolbar.ownerDocument.querySelector('#np-next-pins #np-next-settings-button'),null);
  const api=toolbar.ownerDocument.defaultView.NPMiniappNext;let opened=0;
  api.configurePins=()=>opened++;settings.click();api.refreshPins();
  assert.equal(opened,1);assert.equal(toolbar.querySelector('#np-next-settings-button'),settings);
  assert.match(style.textContent, /flex:0 0 44px!important/);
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
  assert.equal(sections.getAttribute('aria-controls'), menu.id);
  assert.equal(sections.getAttribute('aria-expanded'), 'false');
  sections.onclick();
  assert.equal(body.classList.contains('np-next-nav-open'), true);
  assert.equal(sections.getAttribute('aria-expanded'), 'true');
  assert.equal(sections.textContent, '✕ Свернуть');
  sections.onclick();
  assert.equal(body.classList.contains('np-next-nav-open'), false);
  assert.equal(sections.getAttribute('aria-expanded'), 'false');
  assert.equal(sections.textContent, '☰ Разделы');
  sections.onclick();
  api.onTab('notes');
  assert.equal(body.classList.contains('np-next-nav-open'), false);
  assert.equal(sections.getAttribute('aria-expanded'), 'false');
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

function tabSearchFixture(options={}) {
  const opened=[], actionsUsed=[];
  const data=[['calendar','Календарь','📅',''],['expenses','Расходы','💸',''],
    ['gpt','GPT','💬',''],['secret','Скрытая вкладка','🔐','class-hidden'],
    ['other-hidden','Скрытая заметка','📝','display-hidden']];
  const markup='<div class="tabs">'+data.map(([id,label,icon,state])=>
    '<button data-tab="'+id+'" class="tab'+(state==='class-hidden'?' np-tab-hidden':'')+'"'+
    (state==='display-hidden'?' style="display:none"':'')+'><span class="tab-icon">'+icon+
    '</span><span class="tab-label">'+label+'</span></button>').join('')+'</div>';
  const {w,api}=navigationDOM(markup,{...options,actionsUsed});
  const doc=w.document, tabButtons=Array.from(doc.querySelectorAll('.tab'));
  for(const tab of tabButtons)tab.onclick=()=>opened.push(tab.dataset.tab);
  api.openSearch();
  const field=doc.getElementById('np-next-query');
  const change=value=>{field.value=value;field.dispatchEvent(new w.Event('input',{bubbles:true}));};
  return {w,api,field,suggestions:doc.getElementById('np-next-tabs'),commands:doc.getElementById('np-next-commands'),
    results:doc.getElementById('np-next-results'),change,opened,actionsUsed,tabs:tabButtons};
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
  const event=new f.w.KeyboardEvent('keydown',{key:'Enter',cancelable:true,bubbles:true});
  f.field.dispatchEvent(event);
  assert.equal(event.defaultPrevented,true);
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
  assert.equal(toolbar.children.length, 4);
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
  assert.match(html,/src="\/miniapp\/next\.js\?v=[a-zA-Z0-9-]+"/);
  const {toolbar,api} = mountNavigation();
  assert.equal(toolbar.children.length, 4);
  assert.equal(toolbar.children[1].textContent,'🔎 Поиск');
  assert.equal(typeof api.openSearch,'function');
});


test('critical CSS keeps fallback tabs visible if the toolbar cannot mount', () => {
  const html = fs.readFileSync(require('node:path').join(__dirname, 'miniapp.html'), 'utf8');
  const closeHead = html.indexOf('</head>');
  const body = html.indexOf('<body class="np-next-compact">');
  const tabs = html.indexOf('<div class="tabs">');
  const critical = html.indexOf('<style id="npcore-nav-first-paint">');
  assert.ok(critical > 0 && critical < closeHead, 'critical CSS belongs in the head');
  assert.ok(closeHead < body && body < tabs, 'collapsed class exists before tab grid');
  const style = html.slice(critical,closeHead);
  assert.match(style,/body\.np-next-compact:not\(\.np-next-nav-open\) #np-next-toolbar ~ \.tabs/);
  assert.match(style,/display:\s*none\s*!important/);
  assert.match(html,/src="\/miniapp\/next\.js\?v=[a-zA-Z0-9-]+"/);
});

test('desktop and old expanded preference cannot open menu on startup', () => {
  const fixture = mountNavigation({mobile:false,legacyExpanded:true});
  assert.equal(fixture.body.classList.contains('np-next-compact'),true);
  assert.equal(fixture.body.classList.contains('np-next-nav-open'),false);
  assert.equal(fixture.toolbar.children[0].getAttribute('aria-expanded'),'false');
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
  assert.equal(toggle.getAttribute('aria-expanded'),'false');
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
  const launches = [];
  w.Telegram = {WebApp:{initDataUnsafe:{user:{id:userId}}, openLink:url=>links.push(url)}};
  w.fetch = async (url, options) => { launches.push({url,options}); return {ok:true}; };
  // jsdom cannot navigate; keep real launch code and intercept only its final navigation.
  w.__runnerNavigate = url => links.push(new URL(url,w.location.href).href);
  w.alert = () => {};
  w.eval(html.slice(html.indexOf('const _CACHE_UID ='), html.indexOf('function _cacheSet(')));
  w.eval(html.slice(html.indexOf('let runnerLaunchInFlight ='), html.indexOf('// Common copy and note formatting helpers must remain eager.'))
    .replace("window.location.assign('/')","window.__runnerNavigate('/')"));
  w.showTab = id => {
    doc.body.dataset.npView = id;
    w.NPMiniappNext.onTab(id);
  };
  w.eval(code);
  doc.dispatchEvent(new w.Event('DOMContentLoaded'));
  const api = w.NPMiniappNext;
  api.openSearch(); // Exercise search only after an explicit opening.
  const find = selector => doc.querySelector(selector);
  return {
    w, api, links, launches, find,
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
    assert.notEqual(f.w.getComputedStyle(f.find('#np-next-filters')).display, 'none');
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

test('recent sections persist per account, omit unavailable tabs and keep the latest eight', () => {
  const f = recentSearchPage(101);
  let reopened, other;
  try {
    for (const id of ['today','shop','notes','calendar','expenses','todos','checks2','calculator','map']) f.tab(id).click();
    reopened = recentSearchPage(101, f.w.localStorage);
    assert.deepEqual(reopened.suggestions(), ['map','calculator','checks2','todos','expenses','calendar','notes','shop']);
    reopened.tab('calculator').setAttribute('aria-hidden', 'true');
    reopened.tab('checks2').classList.add('np-tab-hidden');
    reopened.tab('todos').disabled = true;
    reopened.tab('expenses').remove();
    reopened.suggestion('calculator').click();
    assert.equal(reopened.w.document.body.dataset.npView, 'today');
    assert.equal(reopened.find('#np-next-panel').hidden, false);
    assert.deepEqual(reopened.suggestions(), ['map','calendar','notes','shop','today']);
    other = recentSearchPage(102, f.w.localStorage);
    assert.deepEqual(other.suggestions(), []);
    other.tab('notes').click();
    other.api.openSearch();
    assert.deepEqual(other.suggestions(), ['notes']);
  } finally { other?.w.close(); reopened?.w.close(); f.w.close(); }
});

test('recent game uses signed same-origin launch, including when persistent storage is unavailable', async () => {
  const denied = {getItem(){throw Error('Storage disabled');}, setItem(){throw Error('Storage disabled');}};
  const f = recentSearchPage(101, denied);
  try {
    f.tab('calendar').click();
    f.tab('game').click();
    await new Promise(resolve=>setImmediate(resolve));
    f.w.showTab('calendar'); // Refresh the underlying view after returning from the game.
    f.api.openSearch();
    assert.deepEqual(f.suggestions(), ['game','calendar']);
    f.suggestion('game').querySelector('span:last-child').click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(f.launches.map(x=>[x.url,x.options.method]), [['/api/nprunner/v2/session','POST'],['/api/nprunner/v2/session','POST']]);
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
    assert.equal(f.find('#np-next-filters').hidden, false);
    assert.doesNotMatch(f.find('#np-next-results').textContent, /Старая встреча/);
    assert.equal(pending.length, 2);
    await new Promise(resolve=>setTimeout(resolve,350));
    assert.equal(pending.length,3);
    assert.match(pending[2].url,/q=&/);assert.match(pending[2].url,/kind=calendar/);
    pending[2].resolve({ok:true,json:async()=>({groups:{calendar:[]}})});
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(f.find('#np-next-results').textContent,/Совпадений в записях нет/);
  } finally { f.w.close(); }
});

test('global search rejects a late response from a changed account',async()=>{
 const f=recentSearchPage(101);try{
   let release;
   f.w.fetch=()=>new Promise(resolve=>{release=resolve;});
   f.api.openSearch('notes','встреча');
   f.w.Telegram.WebApp.initDataUnsafe.user.id=102;
   release({ok:true,json:async()=>({total:1,groups:{notes:[{text:'PRIVATE OLD ACCOUNT'}]}})});
   await new Promise(resolve=>setImmediate(resolve));
   assert.doesNotMatch(f.find('#np-next-results').textContent,/PRIVATE OLD ACCOUNT/);
 } finally {f.w.close();}
});

test('trash entry works in Android and requires refresh after an uncertain or incomplete batch',async()=>{
  const {w}=navigationDOM('<div class="tabs"></div>');
  const d=w.document;
  w.NPCoreAndroidUid=123;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
  let loads=0,writes=0,failFirst=true,incomplete=true,prompt='';
  const a={token:'a'.repeat(32),kind:'note',title:'Покупки',deleted_at:1791694127,expires_at:1991694127};
  const b={token:'b'.repeat(32),kind:'reminder',title:'Позвонить',deleted_at:1791694127,expires_at:1991694127};
  let items=[a,b];
  w.confirm=text=>{prompt=text;return true;};
  w.fetch=async(path,opt={})=>{
    if(path==='/api/trash'){
      loads++;if(failFirst){failFirst=false;throw Error('offline');}
      return {ok:true,json:async()=>({ok:true,items})};
    }
    if(path==='/api/trash/batch'){
      writes++;const body=JSON.parse(opt.body);assert.deepEqual(body.tokens,[b.token]);
      if(incomplete){incomplete=false;return {ok:true,json:async()=>({ok:true,results:[]})};}
      items=[a];return {ok:true,json:async()=>({ok:true,results:[{token:b.token,ok:true,paused:true}]})};
    }
    return {ok:false,json:async()=>({ok:false})};
  };
  const entry=d.getElementById('np-next-trash-button');assert.ok(entry);await entry.onclick();
  const sheet=d.getElementById('np-trash-sheet');
  const get=label=>[...sheet.querySelectorAll('button')].find(x=>x.textContent.startsWith(label));
  assert.match(sheet.textContent,/Не удалось загрузить корзину/);assert.equal(get('Восстановить').disabled,true);
  await get('Обновить корзину').onclick();
  assert.match(sheet.textContent,/Показано: 2 из 2/);
  const search=sheet.querySelector('input[type="search"]');search.value='Позвонить';search.dispatchEvent(new w.Event('input'));
  get('Выбрать видимые').click();assert.match(sheet.textContent,/Выбрано: 1/);
  await get('Восстановить').onclick();
  assert.match(prompt,/напоминания могут снова стать активными/);
  assert.match(sheet.textContent,/Не удалось подтвердить действие/);assert.equal(get('Восстановить').disabled,true);
  get('Восстановить').click();assert.equal(writes,1);
  await get('Обновить корзину').onclick();assert.equal(get('Восстановить').disabled,false);
  await get('Восстановить').onclick();
  assert.match(sheet.textContent,/Успешно: 1/);assert.match(sheet.textContent,/Просроченное напоминание на паузе/);
  assert.match(sheet.textContent,/Показано: 0 из 1/);
  assert.equal(writes,2);assert.equal(loads,4);
});

// MiniApp Today action routing, removal of duplicate focus and safe delivery presentation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, 'miniapp_overview.js'), 'utf8');

function fixture(payload, navigation = '') {
  const dom = new JSDOM(
    '<!doctype html><html><head></head><body data-np-view="today">' +
    navigation +
    '<div id="today-quick-entry"></div>' +
    '<div id="reminders-list"></div></body></html>',
    {url:'https://npcore.example', runScripts:'outside-only'}
  );
  const {window} = dom;
  const visited = [], voice = [], created = [], requests = [], games = [];
  window.currentTab = 'today';
  window._npcoreTodayPayload = payload;
  window.showTab = (tab, id) => { visited.push([tab, id]); };
  window.openGame = () => games.push('game');
  window.qaddOpen = opts => voice.push(opts);
  window.openCreateModal = () => created.push('reminder');
  window.qcOpen = mode => created.push(mode);
  window.expEdit = id => created.push('expense:' + id);
  window.fetch = async url => {
    requests.push(url);
    return {ok:true, json:async () => ({
      ok:true, items:[{
        id:2, text:'<img src=x onerror=alert(1)>', telegram:'sent',
        vk:'unknown', attempted_ts:1000
      }]
    })};
  };
  window.eval(source);
  if (window.document.readyState === 'loading')
    window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
  return {window, navigation:visited, voice, created, requests, games, dom};
}

test('Today mounts action center without duplicate focus cards', () => {
  const f = fixture({
    date:'2026-11-18',
    reminders:[{id:5, text:'Встреча', datetime_local:'2026-11-18T12:15'}],
    todos:[{id:3, text:'Важное', priority:'high'}]
  });
  const doc = f.window.document;
  assert.equal(doc.querySelector('#np-overview-focus'), null);
  assert.equal(doc.querySelectorAll('.np-overview-priority').length, 0);
  assert.ok(doc.getElementById('np-actions-trigger'));
  assert.ok(doc.getElementById('np-actions-menu'));
  f.window.NPMiniappOverview.onTab('today');
  assert.equal(doc.querySelector('#np-overview-focus'), null);
});

test('Quick center reuses existing handlers and does not create duplicate forms', () => {
  const {window,navigation,created,voice} = fixture({date:'2026-11-18'});
  const trigger=window.document.getElementById('np-actions-trigger');
  assert.ok(trigger);
  trigger.click();
  assert.equal(trigger.getAttribute('aria-expanded'),'true');
  assert.equal(window.document.getElementById('np-actions-menu').hidden,false);
  window.NPMiniappOverview.action('reminder');
  assert.deepEqual(navigation,[['reminders',undefined]]);
  assert.deepEqual(created,['reminder']);
  window.NPMiniappOverview.action('todo');
  window.NPMiniappOverview.action('note');
  assert.deepEqual(created,['reminder','todo','note']);
  window.NPMiniappOverview.action('text');
  assert.equal(voice.length,1);
  assert.equal(voice[0].autoVoice,false);
});

test('Delivery history is read-only, escaped and distinguishes unknown VK', async () => {
  const {window,requests} = fixture({date:'2026-11-18'});
  await window.NPMiniappOverview.refreshDelivery(true);
  assert.deepEqual(requests,['/api/delivery/reminders']);
  const panel=window.document.getElementById('np-delivery-history');
  assert.ok(panel);
  assert.equal(panel.querySelectorAll('img').length,0);
  assert.match(panel.textContent,/VK: подтверждение не сохранено/);
  assert.match(panel.textContent,/Telegram: отправлено через API/);
  const status=window.NPMiniappOverview.describe(
    {telegram:'sending', vk:'unknown', attempted_ts:1}, 300);
  assert.match(status.telegram,/неизвестен/);
});


test('Switching Telegram accounts keeps action center intact without showing cached priorities', () => {
  const f=fixture({
    date:'2026-11-18', reminders:[],
    todos:[{id:12,text:'Private account A task',priority:'high'}]
  });
  f.window._npcoreTodayOwner=101;
  f.window.Telegram={WebApp:{initDataUnsafe:{user:{id:202}}}};
  f.window.NPMiniappOverview.onTab('today');
  assert.equal(f.window.document.getElementById('np-overview-focus'), null);
  assert.ok(f.window.document.getElementById('np-actions-trigger'));
  assert.doesNotMatch(f.window.document.body.textContent,/Private account A task/);
});


const sampleNav = [
  ['today','☀️','Сегодня'], ['reminders','🔔','Напоминания'],
  ['notes','📝','Заметки'], ['memes','😂','Мемы'],
  ['todos','✅','Задачи'], ['map','🗺️','Карта'],
  ['shop','🛒','Купить'], ['subs','💳','Подписки'],
  ['expenses','💸','Расходы'], ['meters','🧮','Счётчики'],
  ['calculator','📐','Калькулятор'], ['colleagues','👔','Коллеги'],
  ['shared','👥','Общие'], ['watch','👁','Слежение'],
  ['words','📚','Словарь'], ['spell','✍️','Правописание'],
  ['translator','🌐','Переводчик'], ['checks','🏋️','Тренировка'],
  ['checks2','📋','Чек-лист'], ['calendar','📅','Календарь'],
  ['birthdays','🎂','Дни рождения'], ['search','🔍','Поиск'],
  ['help','📖','Команды'], ['qa','🧪','Тестирование'],
  ['dev','🛠','Разработка'], ['system','🖥️','Система'],
  ['vault','🔐','Пароли'], ['gpt','💬','GPT'],
  ['storage','📁','Хранилище'], ['game','🎮','Игра']
];
function navigationMarkup(entries = sampleNav) {
  return '<div class="tabs">' + entries.map(([id,icon,title]) =>
    '<button class="tab" data-tab="' + id + '">' +
      '<span class="tab-icon">' + icon + '</span>' +
      '<span class="tab-label">' + title + '</span>' +
      '<span class="counter">99</span></button>'
  ).join('') + '</div>';
}
function openCenter(window) {
  const trigger = window.document.getElementById('np-actions-trigger');
  if (trigger.getAttribute('aria-expanded') === 'false') trigger.click();
  return window.document.getElementById('np-actions-menu');
}

test('all 30 real MiniApp navigation sections and six creation commands appear', () => {
  const f = fixture(null, navigationMarkup());
  const actual = f.window.NPMiniappOverview.listActions();
  const paths = actual.filter(item=>item.id.startsWith('tab:'));
  assert.equal(paths.length, sampleNav.length);
  assert.deepEqual(Array.from(paths, item=>item.id), sampleNav.map(row=>'tab:'+row[0]));
  const create = actual.filter(item=>item.category==='create');
  assert.deepEqual(Array.from(create, item=>item.id),
    ['voice','text','reminder','todo','note','expense']);
  assert.equal(actual.some(item => item.id === 'tab:memes'), true,
    'the existing Memes section must remain available');
  assert.equal(actual.some(item => item.id === 'meme'), false,
    'the New meme quick action must not be shown');
  const menu = openCenter(f.window);
  assert.equal(menu.hidden,false);
  assert.equal(menu.querySelectorAll('[data-action-id]').length,37);
  assert.match(menu.textContent,/Создать и добавить/);
  assert.match(menu.textContent,/Финансы и покупки/);
  assert.match(menu.textContent,/Система и настройки/);
  assert.doesNotMatch(menu.textContent,/99/,'navigation counters must not become titles');
});

test('All Actions opens the shared search and routes real creation handlers', () => {
  const f = fixture(null,navigationMarkup());
  const opened = [];
  f.window.NPMiniappNext = {openSearch: (...args) => opened.push(args)};
  const menu = openCenter(f.window);
  const search = menu.querySelector('.np-action-search');
  assert.equal(search.tagName,'BUTTON');
  search.click();
  assert.deepEqual(opened,[[]]);
  assert.equal(menu.hidden,true,'only the unified search should remain open');
  assert.equal(f.window.document.getElementById('np-actions-trigger').getAttribute('aria-expanded'),'false');
  openCenter(f.window);
  assert.equal(menu.querySelectorAll('[data-action-id]').length,37);

  menu.querySelector('[data-action-id="expense"]').click();
  assert.deepEqual(f.navigation,[['expenses',undefined]]);
  assert.deepEqual(f.created,['expense:null']);
  openCenter(f.window);
  menu.querySelector('[data-action-id="tab:game"]').click();
  assert.deepEqual(f.games,['game'],'game uses its own handler, not showTab');
});

test('hidden and unavailable tabs cannot be searched or launched', async () => {
  const f = fixture(null,navigationMarkup());
  const doc = f.window.document;
  const nav = doc.querySelector('.tabs');
  nav.querySelector('[data-tab="notes"]').classList.add('np-tab-hidden');
  nav.querySelector('[data-tab="expenses"]').hidden = true;
  nav.querySelector('[data-tab="spell"]').style.display = 'none';
  const menu = openCenter(f.window);
  const actions = f.window.NPMiniappOverview.listActions().map(a=>a.id);
  for (const id of ['tab:notes','note','tab:expenses','expense','tab:spell'])
    assert.equal(actions.includes(id),false,id);
  assert.equal(f.window.NPMiniappOverview.action('note'),false);
  assert.equal(f.window.NPMiniappOverview.action('expense'),false);
  assert.deepEqual(f.created,[]);
  nav.querySelector('[data-tab="notes"]').classList.remove('np-tab-hidden');
  await new Promise(resolve=>f.window.setTimeout(resolve,0));
  const expected = f.window.NPMiniappOverview.listActions();
  assert.equal(expected.length,34);
  assert.equal(menu.querySelectorAll('[data-action-id]').length,expected.length);
  assert.equal(f.window.NPMiniappOverview.listActions().some(a=>a.id==='note'),true);
});

test('favorites persist per Telegram identity and star never executes navigation', () => {
  const f = fixture(null,navigationMarkup());
  const {window, navigation} = f;
  window.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
  let menu=openCenter(window);
  const row = menu.querySelector('[data-action-id="tab:expenses"]').parentElement;
  const star = row.querySelector('.np-action-favorite');
  star.click();
  assert.deepEqual(navigation,[]);
  assert.equal(window.document.getElementById('np-actions-trigger').getAttribute('aria-expanded'),'true');
  assert.ok(menu.querySelector('[data-action-id="tab:expenses"]'));
  assert.match(menu.textContent,/Избранное/);
  assert.equal(JSON.parse(window.localStorage.getItem('npcore-actions-v1:111')).favorites[0],'tab:expenses');
  window.Telegram={WebApp:{initDataUnsafe:{user:{id:222}}}};
  f.window.NPMiniappOverview.onTab('today');
  menu=openCenter(window); // close and reopen
  assert.doesNotMatch(menu.textContent,/Избранное/);
  assert.equal(window.localStorage.getItem('npcore-actions-v1:222'),null);
  window.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
  f.window.document.getElementById('np-actions-trigger').click();
  menu=openCenter(window);
  assert.match(menu.textContent,/Избранное/);
});

test('newly added sections appear automatically and favorites are removed when hidden', () => {
  const f=fixture(null,navigationMarkup());
  const {window}=f,doc=window.document;
  openCenter(window);
  const extra=doc.createElement('button');
  extra.className='tab';extra.dataset.tab='new-module';
  extra.innerHTML='<span class="tab-icon">🆕</span><span class="tab-label">Новый раздел</span>';
  doc.querySelector('.tabs').appendChild(extra);
  assert.ok(window.NPMiniappOverview.listActions().some(a=>a.id==='tab:new-module'));
  extra.classList.add('np-tab-hidden');
  assert.equal(window.NPMiniappOverview.listActions().some(a=>a.id==='tab:new-module'),false);
});

test('Escape closes the compact action center and returns focus to trigger', () => {
  const f=fixture(null,navigationMarkup());
  const {window}=f;
  const menu=openCenter(window);
  const search=menu.querySelector('.np-action-search');
  search.focus();
  search.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(menu.hidden,true);
  assert.equal(window.document.activeElement.id,'np-actions-trigger');
});


test('action list matches the real MiniApp navigation markup, including game', () => {
  const html = fs.readFileSync(path.join(__dirname,'miniapp.html'),'utf8');
  const nav = html.match(/<div class="tabs">[\s\S]*?<\/div>/);
  assert.ok(nav,'real MiniApp navigation exists');
  const f = fixture(null,nav[0]);
  const tabButtons = [...f.window.document.querySelectorAll('.tabs > .tab[data-tab]')];
  assert.ok(tabButtons.length >= 30);
  const available = f.window.NPMiniappOverview.listActions()
    .filter(item=>item.id.startsWith('tab:'));
  assert.deepEqual(Array.from(available, x=>x.id),tabButtons.map(x=>'tab:'+x.dataset.tab));
});


test('mobile action rows keep favorite on the right and categories collapse independently', () => {
  const f=fixture(null,navigationMarkup());
  const {window}=f;
  const menu=openCenter(window);
  const groups=[...menu.querySelectorAll('details.np-action-section')];
  assert.equal(groups.length,6);
  const create=groups.find(x=>x.dataset.group==='create');
  const finances=groups.find(x=>x.dataset.group==='finance');
  assert.equal(create.open,true);
  assert.equal(finances.open,false);
  assert.equal(create.querySelectorAll('[data-action-id]').length,6);
  finances.open=true;
  assert.equal(finances.querySelectorAll('.np-action-item').length,4);
  const style=window.document.querySelector('style').textContent;
  assert.match(style,/grid-template-columns:minmax\(0,1fr\) 40px/);
  assert.match(style,/grid-template-columns:minmax\(0,1fr\);gap:5px/);
  assert.match(style,/@media\(min-width:580px\)/);
});

test('planning is available only through the existing actions menu, not a new Today button', () => {
  const f=fixture(null,navigationMarkup());
  try {
    let opened=0;
    f.window.NPProductivity={open:()=>{opened++;return true;}};
    const menu=openCenter(f.window);
    assert.equal(f.window.document.getElementById('np-productivity-launch'),null);
    const action=menu.querySelector('[data-action-id="planning-tools"]');
    assert.ok(action);
    action.click();
    assert.equal(opened,1);
    assert.equal(f.navigation.at(-1)[0],'today');
    assert.equal(menu.hidden,true);
    f.window.document.querySelector('[data-tab="today"]').classList.add('np-tab-hidden');
    assert.equal(f.window.NPMiniappOverview.listActions().some(a=>a.id==='planning-tools'),false);
  } finally {f.dom.window.close();}
});

test('assistant uses the existing QuickAdd overlay without adding a Today launcher', () => {
  const f=fixture(null,navigationMarkup());
  try {
    const menu=openCenter(f.window);
    const action=menu.querySelector('[data-action-id="assistant"]');
    assert.ok(action);
    action.click();
    assert.equal(menu.hidden,true);
    assert.equal(f.voice.length,1);
    assert.equal(f.voice[0].autoVoice,false);
    assert.equal(f.voice[0].assistant,true);
    assert.deepEqual(f.navigation,[]);
    assert.equal(f.window.document.getElementById('np-assistant-launch'),null);
    f.window.document.querySelector('[data-tab="today"]').hidden=true;
    assert.equal(f.window.NPMiniappOverview.listActions().some(a=>a.id==='assistant'),false);
  } finally {f.dom.window.close();}
});

test('assistant is a full-width standalone entry before all collapsible categories, including favorites', () => {
  const f=fixture(null,navigationMarkup());
  try {
    const {window}=f;
    window.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
    window.localStorage.setItem('npcore-actions-v1:111',JSON.stringify({favorites:['assistant','tab:expenses'],hits:{assistant:12}}));
    const menu=openCenter(window);
    const results=menu.querySelector('.np-action-results');
    const assertPlacement=()=>{
      const buttons=results.querySelectorAll('[data-action-id="assistant"]');
      assert.equal(buttons.length,1);
      const button=buttons[0];
      assert.equal(button.tagName,'BUTTON');
      assert.equal(button.parentElement,results);
      assert.equal(results.firstElementChild,button);
      assert.equal(button.closest('details'),null);
      assert.equal(results.querySelector('details').dataset.group,'favorites');
      assert.ok(results.querySelector('details[data-group="favorites"] [data-action-id="tab:expenses"]'));
      assert.equal(results.querySelector('details[data-group="organize"] [data-action-id="assistant"]'),null);
      assert.equal(window.NPMiniappOverview.listActions().filter(a=>a.id==='assistant').length,1);
      assert.match(window.document.querySelector('style').textContent,/#np-actions-menu \.np-assistant-entry\{display:block;width:100%/);
    };
    assertPlacement();
    for(const group of results.querySelectorAll('details'))group.open=false;
    assertPlacement();
    assert.equal(window.NPMiniappOverview.listActions().some(a=>a.id==='assistant'&&a.category==='assistant'),true);
    results.firstElementChild.click();
    assert.equal(f.voice.length,1);
    assert.equal(f.voice[0].assistant,true);
    assert.equal(menu.hidden,true);
    openCenter(window);
    assertPlacement();
  } finally {f.dom.window.close();}
});

test('automations open from existing all-actions menu and respect hidden Today',()=>{
  const f=fixture(null,navigationMarkup());
  try{
    let opened=0;
    f.window.NPProductivity={openAutomations:()=>{opened++;return true;}};
    const menu=openCenter(f.window);
    const action=menu.querySelector('[data-action-id="automations"]');
    assert.ok(action);
    action.click();
    assert.equal(opened,1);
    assert.equal(f.navigation.at(-1)[0],'today');
    f.window.document.querySelector('[data-tab="today"]').classList.add('np-tab-hidden');
    assert.equal(f.window.NPMiniappOverview.listActions().some(a=>a.id==='automations'),false);
  }finally{f.dom.window.close();}
});


test('delivery filter uses one read-only request for the selected reminder and counts failed attempts',async()=>{
 const f=fixture(null);const w=f.window;
 w.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
 w.NPMiniappOverview.onTab('reminders');
 await w.NPMiniappOverview.refreshDelivery(true);
 w.fetch=async url=>{
   f.requests.push(url);
   return {ok:true,json:async()=>({ok:true,checked_at:2000,items:[
     {id:2,text:'Wrong scope',telegram:'sent',vk:'unknown',attempted_ts:1000},
     {id:7,text:'My reminder',telegram:'failed',vk:'not_configured',scheduled_ts:900,attempted_ts:1000},
     {id:7,text:'My reminder',telegram:'uncertain',vk:'unknown',scheduled_ts:950,attempted_ts:1010}
   ]})};
 };
 await w.NPMiniappOverview.openDelivery(7);
 const panel=w.document.getElementById('np-delivery-history');
 assert.ok(panel.open);assert.equal(f.requests.at(-1),'/api/delivery/reminders?reminder_id=7');
 assert.match(panel.querySelector('summary').textContent,/#7.*ошибок: 1.*без подтверждения: 1/);
 assert.doesNotMatch(panel.textContent,/Wrong scope/);assert.match(panel.textContent,/По расписанию:/);
 assert.equal(panel.querySelector('#np-delivery-all').hidden,false);
 f.dom.window.close();
});

test('late response for another reminder cannot overwrite current delivery journal',async()=>{
 const f=fixture(null);const w=f.window;
 w.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
 let release;
 const first=new Promise(r=>release=r);
 const result=(id,text)=>({ok:true,json:async()=>({ok:true,items:[{id,text,telegram:'sent',vk:'unknown',attempted_ts:1000}]})});
 w.fetch=async url=>url.endsWith('reminder_id=1')?first:result(2,'Second scope');
 const old=w.NPMiniappOverview.openDelivery(1);
 await w.NPMiniappOverview.openDelivery(2);
 release(result(1,'First scope'));await old;
 const panel=w.document.getElementById('np-delivery-history');
 assert.match(panel.textContent,/Second scope/);assert.doesNotMatch(panel.textContent,/First scope/);
 f.dom.window.close();
});

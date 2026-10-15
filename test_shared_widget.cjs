const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const start = html.indexOf('// ─────── Общий список на «Сегодня»');
const source = html.slice(start, html.indexOf('// ─────── PAGEWATCH v1:', start));
const response = (data, status = 200) => ({ok: status < 400, status, json: async () => data});
const lists = [{id: 1, title: '<Продукты>'}, {id: 2, title: 'Дела'}];
const detail = (id = 1, rev = 3) => ({ok: true, id, rev, items: [{id: id * 10, text: '<молоко>', done: false}]});
function fixture(handler, storage = new Map(), uid = 111) {
  const elements = new Map(), calls = [], intervals = [], listeners = {};
  for (const name of ['items', 'select', 'open', 'status', 'members']) elements.set('shared-widget-' + name, {innerHTML: '', value: '', disabled: false, textContent: ''});
  const runtime = {currentTab: 'today', _shOpen: null, _shRev: 7, _shPicker: false,
    Telegram: {WebApp: {initDataUnsafe: {user: {id: uid}}}},
    document: {hidden: false, getElementById: id => elements.get(id), addEventListener(name, fn) {listeners[name] = fn;}},
    localStorage: {getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value)},
    escHtml: text => String(text).replace(/[<>&"']/g, c => ({'<':'&lt;', '>':'&gt;', '&':'&amp;', '"':'&quot;', "'":'&#39;'}[c])),
    setInterval(fn, ms) {intervals.push({fn, ms}); return intervals.length;},
    showTab(tab) {runtime.currentTab = tab;},
    fetch: async (url, options) => {calls.push({url, options}); return handler ? handler(url, options) : response(url === '/api/shared' ? {ok: true, lists} : detail(Number(url.match(/\d+/)[0])));},
    _shPost: async (url, method, body) => {calls.push({url, method, body}); return {ok: true};}};
  runtime.window = runtime; vm.createContext(runtime); vm.runInContext(source, runtime);
  return {runtime, elements, calls, intervals, listeners, storage, el: name => elements.get('shared-widget-' + name)};
}
const flush = () => new Promise(resolve => setImmediate(resolve));
test('widget shows a list, escapes names/items, and uses fresh authenticated API requests', async () => {
  const f = fixture(); await f.runtime.loadSharedWidget(false);
  assert.match(f.el('select').innerHTML, /&lt;Продукты&gt;/);
  assert.match(f.el('items').innerHTML, /&lt;молоко&gt;/);
  assert.equal(f.el('status').textContent, 'Осталось: 1 из 1');
  assert.ok(f.calls.every(call => call.options.cache === 'no-store'));
  assert.equal(f.intervals.length, 1); assert.equal(f.intervals[0].ms, 15000);
});
test('timer detects a change from another participant using revision polling', async () => {
  let tick = 0;
  const f = fixture(url => response(url === '/api/shared' ? {ok: true, lists} : {...detail(1, ++tick), items: [{id: 10, text: 'Хлеб', done: tick > 1}]}));
  await f.runtime.loadSharedWidget(false); f.intervals[0].fn(); await flush();
  assert.equal(f.calls.at(-1).url, '/api/shared/1?rev=1');
  assert.match(f.el('items').innerHTML, / checked/); assert.match(f.el('status').textContent, /Осталось: 0/);
});
test('unchanged revisions keep the same item DOM and restore the status after reconnecting', async () => {
  let unchanged = false;
  const f = fixture(url => response(url === '/api/shared' ? {ok: true, lists} : unchanged ? {ok: true, unchanged: true, rev: 3} : detail()));
  await f.runtime.loadSharedWidget(false);
  const box = f.el('items'); let writes = 0, markup = box.innerHTML;
  Object.defineProperty(box, 'innerHTML', {get: () => markup, set(value) {writes++; markup = value;}});
  unchanged = true; f.el('status').textContent = 'Нет связи'; await f.runtime.loadSharedWidget(false);
  assert.equal(writes, 0); assert.match(f.el('status').textContent, /Осталось/);
});
test('selection survives reopening and is isolated by Telegram account', async () => {
  const storage = new Map(); const f = fixture(null, storage);
  await f.runtime.loadSharedWidget(false); f.runtime.shWidgetSelect('2'); await flush();
  assert.equal(storage.get('shared_widget_v1:111'), '2');
  const again = fixture(null, storage); await again.runtime.loadSharedWidget(false);
  assert.equal(again.el('select').value, '2'); assert.equal(again.calls.at(-1).url, '/api/shared/2');
  const other = fixture(null, storage, 222); await other.runtime.loadSharedWidget(false);
  assert.equal(other.el('select').value, '1');
  assert.ok([...storage.values()].every(value => /^[12]$/.test(value))); // no list contents saved
});
test('polling pauses on other tabs and while hidden; return refreshes immediately', async () => {
  const f = fixture(); await f.runtime.loadSharedWidget(false); const count = f.calls.length;
  f.runtime.currentTab = 'shared'; f.intervals[0].fn(); await flush(); assert.equal(f.calls.length, count);
  f.runtime.currentTab = 'today'; f.runtime.document.hidden = true; f.intervals[0].fn(); await flush();
  assert.equal(f.calls.length, count);
  f.runtime.document.hidden = false; f.listeners.visibilitychange(); await flush(); assert.equal(f.calls.length, count + 2);
});
test('a late response from a previous selected list cannot overwrite the new one', async () => {
  let resolve;
  const f = fixture(url => url === '/api/shared/1' ? new Promise(r => {resolve = r;}) : response(url === '/api/shared' ? {ok: true, lists} : {...detail(2), items: [{id: 20, text: 'Новый список', done: false}]}));
  const first = f.runtime.loadSharedWidget(false); await flush();
  f.runtime.shWidgetSelect('2'); await flush(); resolve(response(detail(1))); await first;
  assert.equal(f.el('select').value, '2'); assert.match(f.el('items').innerHTML, /Новый список/);
});
test('polls do not overlap while a request is pending', async () => {
  let resolve;
  const f = fixture(() => new Promise(r => {resolve = r;}));
  const pending = f.runtime.loadSharedWidget(false); f.intervals[0].fn(); f.intervals[0].fn();
  assert.equal(f.calls.length, 1); resolve(response({ok: true, lists: []})); await pending;
});
test('empty, deleted and revoked lists cannot leave stale clickable items', async () => {
  let revoked = false;
  const f = fixture(url => response(url === '/api/shared' ? {ok: true, lists} : revoked ? {ok: false} : detail(), revoked && url !== '/api/shared' ? 403 : 200));
  await f.runtime.loadSharedWidget(false); revoked = true; await f.runtime.loadSharedWidget(true);
  assert.equal(f.el('items').innerHTML, ''); assert.equal(f.el('open').disabled, true);
  const empty = fixture(() => response({ok: true, lists: []})); await empty.runtime.loadSharedWidget(false);
  assert.equal(empty.calls.length, 1); assert.equal(empty.el('select').disabled, true);
  assert.match(empty.el('status').textContent, /Создать список/);
});
test('network failure keeps the last data with a visible stale-data message and recovers', async () => {
  let offline = false; const f = fixture(url => {
    if (offline) throw new Error('offline');
    return response(url === '/api/shared' ? {ok: true, lists} : detail());
  });
  await f.runtime.loadSharedWidget(false); const old = f.el('items').innerHTML;
  offline = true; await f.runtime.loadSharedWidget(false); assert.equal(f.el('items').innerHTML, old);
  assert.match(f.el('status').textContent, /последние данные/);
  offline = false; await f.runtime.loadSharedWidget(true); assert.match(f.el('status').textContent, /Осталось/);
});

test('expired session keeps the selected list and cached items instead of revoking preferences', async () => {
  let expired = false;
  const f = fixture(url => {
    if (expired) return {...response({detail: 'reopen'}, 403), headers: {get: key => key === 'X-NPCore-Auth' ? 'reopen' : null}};
    return response(url === '/api/shared' ? {ok: true, lists} : detail());
  });
  await f.runtime.loadSharedWidget(false);
  const items = f.el('items').innerHTML, saved = Array.from(f.storage.entries());
  expired = true; await f.runtime.loadSharedWidget(false);
  assert.equal(f.el('items').innerHTML, items);
  assert.deepEqual(Array.from(f.storage.entries()), saved);
  assert.match(f.el('status').textContent, /Обновить вход/);
  expired = false; await f.runtime.loadSharedWidget(true);
  assert.match(f.el('status').textContent, /Осталось/);
});
test('checkbox sends explicit done once, refreshes, and invalidates the shared tab revision', async () => {
  const f = fixture(); await f.runtime.loadSharedWidget(false); f.runtime._shOpen = 1;
  let resolve; f.runtime._shPost = async (url, method, body) => {f.calls.push({url, method, body}); return new Promise(r => {resolve = r;});};
  const pending = f.runtime.shWidgetDone(10, true); await f.runtime.shWidgetDone(10, true);
  const writes = f.calls.filter(call => call.method === 'PATCH'); assert.equal(writes.length, 1);
  assert.equal(writes[0].url, '/api/shared/items/10'); assert.equal(writes[0].body.done, true);
  assert.match(f.el('items').innerHTML, /disabled/);
  resolve({ok: true}); await pending; assert.equal(f.runtime._shRev, -1);
  assert.ok(!f.el('items').innerHTML.includes('disabled'));
});
test('failed mutation restores the displayed checkbox and open navigates to the selected list', async () => {
  const f = fixture(); await f.runtime.loadSharedWidget(false); f.runtime._shPost = async () => null;
  await f.runtime.shWidgetDone(10, true); assert.ok(!f.el('items').innerHTML.includes(' checked'));
  f.runtime.shWidgetOpen(); assert.equal(f.runtime.currentTab, 'shared'); assert.equal(f.runtime._shOpen, 1);
});
test('Today integration starts loading and hides widget on other tabs', () => {
  assert.match(html, /async function loadToday\(\) \{\s+loadSharedWidget\(false\)/);
  assert.match(html, /_sw\.style\.display = tab === 'today' \? '' : 'none'/);
  assert.match(html, /id="shared-widget"/);
});



test('Today shows participants in duplicate-title options and refreshes their names even with unchanged items', async()=>{
  let names=['Мама <img>','Соня'];
  const overview=()=>({ok:true,lists:names.map((name,index)=>({id:index+1,title:'Покупки',members:[{name:'Я',me:true,status:'active'},{name,me:false,status:'active'},{name:'Ожидает',me:false,status:'invited'}]}))});
  let first=true;
  const f=fixture(url=>{if(url==='/api/shared')return response(overview());if(first){first=false;return response({...detail(1),members:overview().lists[0].members});}return response({ok:true,unchanged:true,rev:3});});
  await f.runtime.loadSharedWidget(false);
  assert.match(f.el('select').innerHTML,/Покупки · Мама &lt;img&gt;/);
  assert.match(f.el('select').innerHTML,/Покупки · Соня/);
  assert.equal(f.el('members').textContent,'👥 Мама <img>');
  assert.ok(!f.el('select').innerHTML.includes('Ожидает'));
  names[0]='Анна';await f.runtime.loadSharedWidget(false);
  assert.equal(f.el('members').textContent,'👥 Анна');
  names=[];await f.runtime.loadSharedWidget(false);
  assert.equal(f.el('members').textContent,'');assert.equal(f.el('members').hidden,true);
});

test('Today explicitly labels a list without other active participants',async()=>{
  const only=[{name:'Я',me:true,status:'active'}];
  const f=fixture(url=>response(url==='/api/shared'?{ok:true,lists:[{id:1,title:'Дела',members:only}]}:{...detail(),members:only}));
  await f.runtime.loadSharedWidget(false);
  assert.match(f.el('select').innerHTML,/Дела · Только я/);
  assert.equal(f.el('members').textContent,'👥 Только я');
});

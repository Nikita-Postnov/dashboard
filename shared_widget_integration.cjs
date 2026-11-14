// Run by test_shared_widget_integration.py against isolated FastAPI + SQLite.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const readline = require('node:readline');
const pending = new Map();
let nextRequest = 0;
const input = readline.createInterface({input: process.stdin});
input.on('line', line => {
  const reply = JSON.parse(line), resolve = pending.get(reply.id);
  if (!resolve) throw new Error('Unexpected API reply');
  pending.delete(reply.id); resolve(reply);
});
function request(uid, method, url, body) {
  return new Promise(resolve => {
    const id = ++nextRequest; pending.set(id, resolve);
    process.stdout.write(JSON.stringify({id, uid, method, url, body}) + '\n');
  });
}
async function api(uid, method, url, body) {
  const r = await request(uid, method, url, body);
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.data.ok, true, JSON.stringify(r));
  return r.data;
}
const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
assert.match(html, /miniapp\/today-shared-widget\.js/);
const source = fs.readFileSync(path.join(__dirname, 'miniapp_today_shared_widget.js'), 'utf8');
//НП: Загружаем настоящий обработчик связанных напоминаний из MiniApp.
const linkStart = html.indexOf('async function _shLinksForItem(');
const linkEnd = html.indexOf('window.shDone = async function', linkStart);
assert.ok(linkStart >= 0 && linkEnd > linkStart);
const linkSource = html.slice(linkStart, linkEnd);
function widget(uid) {
  const elements = new Map(), timers = [], listeners = {}, calls = [], loads = new Set();
  let now = 0;
  for (const name of ['primary','title','items','select','open','remove','status','members','extra','add'])
    elements.set('shared-widget-' + name, {innerHTML:'',value:'',disabled:false,textContent:'',hidden:false,_markup:null});
  const storage = new Map();
  const runtime = {currentTab: 'today', _shOpen: null, _shRev: -1, _shPicker: false,
    Telegram: {WebApp: {initDataUnsafe: {user: {id: uid}}}},
    document: {hidden: false, getElementById: id => elements.get(id), addEventListener(name, fn) {listeners[name] = fn;}},
    localStorage: {getItem: key => storage.has(key) ? storage.get(key) : null, setItem: (key, value) => storage.set(key, value)},
    escHtml: text => String(text).replace(/[<>&"']/g, c => ({'<':'&lt;', '>':'&gt;', '&':'&amp;', '"':'&quot;', "'":'&#39;'}[c])),
    setInterval(fn, ms) {assert.equal(ms, 15000); timers.push({fn, ms, at: now + ms}); return timers.length;},
    showTab(tab) {runtime.currentTab = tab;},
    fetch: async (url, options = {}) => {
      calls.push({url, options}); const r = await request(uid, options.method || 'GET', url);
      return {ok: r.status < 400, status: r.status, json: async () => r.data};
    },
    _shPost: async (url, method, body) => api(uid, method, url, body)};
  runtime.window = runtime; vm.createContext(runtime);
  vm.runInContext(linkSource, runtime);
  vm.runInContext(source, runtime);
  const load = runtime.loadSharedWidget;
  runtime.loadSharedWidget = function (force) {
    const promise = load(force); loads.add(promise); promise.finally(() => loads.delete(promise)); return promise;
  };
  async function settle() {while (loads.size) await Promise.all([...loads]);}
  return {runtime, calls, settle, el: name => elements.get('shared-widget-' + name),
    async advance(ms) {
      const end = now + ms;
      while (timers.some(timer => timer.at <= end)) {
        now = Math.min(...timers.map(timer => timer.at));
        timers.filter(timer => timer.at === now).forEach(timer => {timer.at += timer.ms; timer.fn();});
        await settle();
      }
      now = end;
    },
    async resume() {runtime.document.hidden = false; listeners.visibilitychange(); await settle();}};
}
(async () => {
  const owner = 111, member = 222, outsider = 333;
  const list = await api(owner, 'POST', '/api/shared', {title: 'Интеграционный список'});
  const url = '/api/shared/' + list.id;
  await api(owner, 'POST', url + '/invite', {uid: member});
  await api(member, 'POST', url + '/respond', {accept: true});
  const second = await api(owner, 'POST', '/api/shared', {title: 'Дополнительный список'});
  const extraUrl = '/api/shared/' + second.id;
  await api(owner, 'POST', extraUrl + '/invite', {uid: member});
  await api(member, 'POST', extraUrl + '/respond', {accept: true});
  assert.equal((await request(outsider, 'GET', url)).status, 403);
  const a = widget(owner), b = widget(member);
  await a.runtime.loadSharedWidget(false); await b.runtime.loadSharedWidget(false);
  assert.match(a.el('items').innerHTML, /Список пуст/);
  a.runtime.shWidgetSelect(String(second.id));
  a.runtime.shWidgetAdd();
  await a.settle();
  assert.equal(a.el('title').textContent, 'Дополнительный список');
  assert.match(a.el('extra').innerHTML, /Интеграционный список/);
  const addedExtra = await api(owner, 'POST', extraUrl + '/items', {text: 'Купи сахар'});
  await a.advance(15000);
  assert.match(a.el('items').innerHTML, /Купи сахар/);
  await a.runtime.shWidgetDone(addedExtra.ids[0], true, second.id);
  assert.match(a.el('items').innerHTML, / checked/);
  // Удаление карточки не удаляет общий список в API.
  a.runtime.shWidgetRemove(second.id);
  assert.equal(a.el('title').textContent, 'Интеграционный список');
  assert.ok(!a.el('extra').innerHTML.includes('Дополнительный список'));
  assert.equal((await api(owner, 'GET', extraUrl)).id, second.id);
  const added = await api(owner, 'POST', url + '/items', {text: 'Молоко'});
  const item = added.ids[0], initialCalls = b.calls.length;
  await b.advance(14999); assert.equal(b.calls.length, initialCalls);
  assert.ok(!b.el('items').innerHTML.includes('Молоко'));
  await b.advance(1); assert.match(b.el('items').innerHTML, /Молоко/);
  assert.match(b.calls.at(-1).url, /\?rev=/);
  await b.runtime.shWidgetDone(item, true);
  assert.match(b.el('items').innerHTML, / checked/);
  await a.advance(15000); assert.match(a.el('items').innerHTML, / checked/);
  assert.match(a.el('status').textContent, /Осталось: 0 из 1/);
  const snapshot = await api(member, 'GET', url);
  await api(member, 'PATCH', '/api/shared/items/' + item, {text: '<Хлеб>', version: snapshot.items[0].version});
  await a.advance(15000); assert.match(a.el('items').innerHTML, /&lt;Хлеб&gt;/);
  assert.ok(!a.el('items').innerHTML.includes('Молоко'));
  await api(member, 'DELETE', '/api/shared/items/' + item);
  await a.advance(15000); assert.match(a.el('items').innerHTML, /Список пуст/);
  a.runtime.document.hidden = true;
  const hiddenCalls = a.calls.length;
  await api(member, 'POST', url + '/items', {text: 'Яблоки'});
  await a.advance(45000); assert.equal(a.calls.length, hiddenCalls);
  await a.resume(); assert.match(a.el('items').innerHTML, /Яблоки/);
  await api(owner, 'DELETE', url + '/members/' + member);
  await b.advance(15000);
  assert.equal(b.el('title').textContent, 'Дополнительный список');
  assert.match(b.el('items').innerHTML, /Купи сахар/);
  assert.equal(b.el('open').disabled, false);
  assert.doesNotMatch(b.el('select').innerHTML, /Интеграционный список/);
  assert.equal((await request(member, 'GET', url)).status, 403);
  await api(owner, 'DELETE', url);
  await a.advance(15000);
  assert.equal(a.el('title').textContent, 'Дополнительный список');
  assert.match(a.el('items').innerHTML, /Купи сахар/);
  assert.equal(a.el('select').disabled, false);
  assert.doesNotMatch(a.el('select').innerHTML, /Интеграционный список/);
  await api(owner, 'DELETE', extraUrl);
  await a.advance(15000);
  assert.equal(a.el('items').innerHTML, '');
  assert.equal(a.el('select').disabled, true);
  process.stdout.write(JSON.stringify({summary: 'PASS: two users, multiple pinned lists, independent tasks, safe unpin, 15-second polling, hidden/resume, revoke/archive, outsider denied'}) + '\n');
  input.close();
})().catch(error => {console.error(error.stack); input.close(); process.exitCode = 1;});

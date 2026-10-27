const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const a = html.indexOf('// ── Николас на компьютере');
const b = html.indexOf('async function _escLoad() {', a);
assert.ok(a >= 0 && b > a);
const code = html.slice(a, b);

function page(responses) {
  const dom = new JSDOM('<!doctype html><body><div id="host"></div></body>',
                        {url: 'https://np.example.test/miniapp', runScripts: 'outside-only'});
  const w = dom.window, calls = [], toasts = [];
  w.toast = text => toasts.push(text);
  w.escHtml = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  w.fetch = async (url, opt = {}) => {
    calls.push([url, opt.method || 'GET', opt.body ? JSON.parse(opt.body) : null]);
    const [status, body] = responses[url] || [200, {ok: true}];
    return {status, json: async () => body};
  };
  w.eval(code);
  w.document.getElementById('host').innerHTML = w._deskBoxHtml();
  return {w, calls, toasts};
}

test('блок подключения не использует встроенный ontoggle и экранирует имена компьютеров', async () => {
  assert.doesNotMatch(code, /ontoggle=/);
  const {w, calls} = page({'/api/desk/status': [200, {ok: true, devices: [
    {id: 3, name: '<b>NP-LAPTOP</b>', created: 1, last_seen: 1790000000}]}]});
  await w.deskLoad();
  assert.deepEqual(calls[0], ['/api/desk/status', 'GET', null]);
  const list = w.document.getElementById('desk-list');
  assert.match(list.innerHTML, /&lt;b&gt;NP-LAPTOP&lt;\/b&gt;/);
  assert.equal(list.querySelector('b'), null);
});

test('код превращается в строку подключения с адресом Mini App; отзыв очищает её', async () => {
  const {w, calls, toasts} = page({'/api/desk/code': [200, {ok: true, code: 'A'.repeat(24), expires_in: 600}],
                                   '/api/desk/status': [200, {ok: true, devices: []}]});
  await w.deskCode();
  const secret = w.document.getElementById('desk-secret');
  assert.deepEqual(JSON.parse(secret.value), {server: 'https://np.example.test', code: 'A'.repeat(24)});
  assert.equal(secret.type, 'password');
  assert.equal(w.document.getElementById('desk-config').hidden, false);
  await w.deskRevoke(7);
  assert.deepEqual(calls.at(-2), ['/api/desk/revoke', 'POST', {id: 7}]);
  assert.notEqual(secret.value, '');                       // один компьютер — код остаётся
  await w.deskRevoke();
  assert.deepEqual(calls.at(-2), ['/api/desk/revoke', 'POST', {}]);
  assert.equal(secret.value, '');
  assert.equal(w.document.getElementById('desk-config').hidden, true);
  assert.ok(toasts.includes('Все компьютеры отключены'));
  assert.equal(w.document.getElementById('desk-list').textContent, 'Компьютеры не подключены');
});

test('отказ сервера не показывает код', async () => {
  const {w, toasts} = page({'/api/desk/code': [403, {detail: 'Нет доступа'}]});
  await w.deskCode();
  assert.equal(w.document.getElementById('desk-config').hidden, true);
  assert.deepEqual(toasts, ['Нет доступа']);
});

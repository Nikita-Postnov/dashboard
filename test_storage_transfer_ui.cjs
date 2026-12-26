const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(__dirname + '/miniapp_storage_tools.js', 'utf8');
const start = html.indexOf('// storage\nvar _storagePath');
const end = html.indexOf('window.NPLazyModules.register(', start);
assert.ok(start !== -1 && end > start);
const storage = html.slice(start, end);

function fixture(transfer) {
  const calls = [];
  const env = {
    window: {},
    document: {},
    localStorage: { getItem: () => null, setItem: () => {} },
    escHtml: value => String(value),
    _icon: () => '',
    toast: message => calls.push(['toast', message]),
    prompt: (message, original) => { calls.push(['prompt', message, original]); return 'folder/sub'; },
    confirm: message => { calls.push(['confirm', message]); return true; },
    fetch: async (url, options) => {
      calls.push(['fetch', url, JSON.parse(options.body)]);
      return {ok: true, status: 200, json: async () => transfer};
    }
  };
  vm.createContext(env);
  vm.runInContext(storage, env);
  vm.runInContext("loadStorage=function(){}", env);
  return {env, calls};
}

test('server file move submits authenticated-app API request and shows moved destination', async () => {
  const {env, calls} = fixture({ok: true, moved: true, copied: true, dest_path: 'folder/sub/report.txt'});
  env._storagePaths.yandex = 'previous';
  await env.window._storageMove('docs/report.txt', 'report.txt');
  const request = calls.find(x => x[0] === 'fetch');
  assert.equal(request[1], '/api/storage/transfer');
  assert.equal(request[2].source, 'server');
  assert.equal(request[2].destination, 'yandex');
  assert.equal(request[2].path, 'docs/report.txt');
  assert.equal(request[2].dest_path, 'folder/sub');
  assert.match(env._storageNotice, /перемещён/);
  assert.equal(env._storagePaths.yandex, 'folder/sub');
  assert.equal(env._storageBusy, false);
});

test('yandex file move targets server and partial result warns that source remains', async () => {
  const {env, calls} = fixture({ok: true, moved: false, copied: true, warning: 'Копия проверена, но исходник остался'});
  env._storageBackend = 'yandex';
  await env.window._storageMove('work/a.pdf', 'a.pdf');
  const request = calls.find(x => x[0] === 'fetch')[2];
  assert.equal(request.source, 'yandex');
  assert.equal(request.destination, 'server');
  assert.match(env._storageNotice, /исходник остался/);
});

test('cancelled move does not send network request', async () => {
  const {env, calls} = fixture({ok: true, moved: true});
  env.prompt = () => null;
  await env.window._storageMove('a.txt', 'a.txt');
  assert.equal(calls.filter(x => x[0] === 'fetch').length, 0);
  assert.equal(env._storageBusy, false);
});

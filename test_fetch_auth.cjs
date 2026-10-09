const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const start = html.indexOf('  window.fetch = function (input, init) {');
const end = html.indexOf('\n})();', start);
assert(start > 0 && end > start);

function environment(response = {status: 200, headers: new Headers()}) {
  const calls = [], toasts = [], connection = [];
  const context = {
    URL, Headers,
    window: {location: {href: 'https://app.example/miniapp', origin: 'https://app.example'}},
    _getInitData: () => 'synthetic-signed-data',
    _origFetch: (input, init) => {calls.push({input, init}); return Promise.resolve(response);},
    _connOk: () => connection.push('ok'), _connFail: () => connection.push('fail'),
    toast: text => toasts.push(text)
  };
  vm.runInNewContext(html.slice(start, end), context);
  return {context, calls, toasts, connection};
}

test('signed data goes only to this app API and restart paths', async () => {
  const env = environment();
  for (const url of ['/api/notes', 'https://app.example/api/notes', '/restart/dashboard']) {
    await env.context.window.fetch(url);
    assert.equal(env.calls.at(-1).init.headers.get('X-Telegram-Init-Data'), 'synthetic-signed-data');
  }
  for (const url of ['https://external.example/api/collect', '//external.example/api/collect',
    'https://app.example.external.example/api/collect', '/other?target=/api/notes', '/miniapp']) {
    await env.context.window.fetch(url);
    assert.equal(env.calls.at(-1).init.headers, undefined, url);
  }
});

test('Request headers and explicit overrides survive authentication injection', async () => {
  const env = environment();
  const request = new Request('https://app.example/api/notes', {headers: {'Content-Type': 'application/json'}});
  await env.context.window.fetch(request);
  assert.equal(env.calls[0].init.headers.get('Content-Type'), 'application/json');
  await env.context.window.fetch(request, {headers: {'X-Custom': 'kept'}});
  assert.equal(env.calls[1].init.headers.get('X-Custom'), 'kept');
});

test('reusing caller options for another origin never carries injected credentials', async () => {
  const env = environment(), options = {headers: {'X-Custom': 'kept'}};
  await env.context.window.fetch('/api/notes', options);
  assert.equal(options.headers['X-Telegram-Init-Data'], undefined);
  await env.context.window.fetch('https://external.example/api/collect', options);
  assert.equal(new Headers(env.calls[1].init.headers).get('X-Telegram-Init-Data'), null);
});

test('expired authentication gives one message and does not claim the server is offline', async () => {
  const env = environment({status: 403, headers: new Headers({'X-NPCore-Auth': 'reopen'})});
  await env.context.window.fetch('/api/notes');
  await env.context.window.fetch('/api/notes');
  assert.equal(env.toasts.length, 1);
  assert.deepEqual(env.connection, ['ok', 'ok']);
});

test('network rejection remains catchable without a second unhandled rejection', async () => {
  const env = environment();
  env.context._origFetch = () => Promise.reject(new Error('offline'));
  await assert.rejects(env.context.window.fetch('/api/notes'), /offline/);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(env.connection, ['fail']);
});

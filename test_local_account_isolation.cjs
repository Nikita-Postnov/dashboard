const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const {webcrypto} = require('node:crypto');
const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
function section(from, to, source = html) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}
function storage() {
  const entries = new Map();
  return {entries, getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, String(value)), removeItem: key => entries.delete(key)};
}
function app(uid, local = storage(), session = storage()) {
  const article = {innerHTML: '', scrollIntoView() {}};
  const ctx = vm.createContext({localStorage: local, sessionStorage: session, crypto: webcrypto,
    Telegram: {WebApp: {initDataUnsafe: {user: {id: uid}}}},
    document: {getElementById: () => article}, fetch: async () => ({json: async () => ({content: 'private QA answer'})}),
    _qaRenderAnswer() {}, escHtml: String, _gptUpdateChatsBtn() {}, _gptRenderChatList() {},
    _bytesToB64: bytes => Buffer.from(bytes).toString('base64'), _b64ToBytes: text => Buffer.from(text, 'base64')});
  ctx.window = ctx;
  vm.runInContext(section('const _CACHE_UID', 'function _cacheSet') +
    section('var _GPT_STORE', 'function _gptShortModel') +
    "var _GPT_PREV = 'gpt_history_prev_v1';" +
    section('async function qaAsk', 'let _qaNotesCache', fs.readFileSync(__dirname+'/miniapp_reference.js','utf8')) +
    section('const _VAULT_SESS_KEY', 'async function loadVault'), ctx);
  return {ctx, local, session, run: code => vm.runInContext(code, ctx)};
}

test('chat history reopens only for its account, including active chat', () => {
  const owner = app(507121583);
  owner.run("window._gptHistory=[{role:'user',content:'owner secret'}];_gptSave();");
  const guest = app(333, owner.local);
  guest.run('_gptLoad()');
  assert.equal(guest.run('window._gptHistory.length'), 0);
  guest.run("window._gptHistory=[{role:'user',content:'guest secret'}];_gptSave();");
  const reopened = app(507121583, owner.local);
  reopened.run('_gptLoad()');
  assert.equal(reopened.run('window._gptHistory[0].content'), 'owner secret');
  assert.ok(reopened.run('window._gptActiveId'));
  const reopenedGuest = app(333, owner.local);
  reopenedGuest.run('_gptLoad()');
  assert.equal(reopenedGuest.run('window._gptHistory[0].content'), 'guest secret');
});

test('unattributed legacy history is preserved without importing it into any account', () => {
  const local = storage();
  local.setItem('gpt_chats_v1', '[{"id":"old","msgs":[{"content":"unattributed"}]}]');
  local.setItem('gpt_history_v1', '[{"role":"user","content":"unattributed"}]');
  local.setItem('qa_last_v1', '{"content":"unattributed"}');
  const before = [...local.entries];
  for (const uid of [507121583, 333, 0]) {
    const f = app(uid, local); f.run('_gptLoad()');
    assert.equal(f.run('window._gptHistory.length'), 0);
    assert.equal(f.run("_personalLocal.getItem('qa_last_v1')"), null);
  }
  assert.deepEqual([...local.entries], before);
});

test('QA response and vault session key stay within the account', async () => {
  const owner = app(507121583);
  await owner.run("qaAsk('private topic', false, 'qa')");
  assert.ok(owner.run("_personalLocal.getItem('qa_last_v1')").includes('private topic'));
  const key = await webcrypto.subtle.generateKey({name: 'AES-GCM', length: 256}, true, ['encrypt','decrypt']);
  owner.ctx.testKey = key;
  await owner.run('_vaultSaveSession(testKey)');
  assert.ok(await app(507121583, owner.local, owner.session).run('_vaultLoadSession()'));
  const guest = app(333, owner.local, owner.session);
  assert.equal(guest.run("_personalLocal.getItem('qa_last_v1')"), null);
  assert.equal(await guest.run('_vaultLoadSession()'), null);
  guest.run('_vaultClearSession()');
  assert.ok(await owner.run('_vaultLoadSession()'));
});

test('missing account or account switch cannot read, erase or overwrite saved data', async () => {
  const f = app(507121583);
  await f.run("qaAsk('owner topic')");
  const before = [...f.local.entries];
  f.ctx.Telegram.WebApp.initDataUnsafe.user.id = 333;
  assert.equal(f.run("_personalLocal.getItem('qa_last_v1')"), null);
  await f.run("qaAsk('late answer')");
  f.run("_personalLocal.removeItem('qa_last_v1');_gptSaveChats()");
  assert.deepEqual([...f.local.entries], before);
  const unknown = app(0, f.local);
  await unknown.run("qaAsk('unknown')");
  assert.deepEqual([...f.local.entries], before);
});

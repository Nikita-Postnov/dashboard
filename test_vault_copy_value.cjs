const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const notesStart = html.indexOf('const _VAULT_NOTE_PREFIX');
const splitStart = html.indexOf('function _vfSplit(val)');
const vaultStart = html.indexOf('async function vaultShow(id)');
assert.notEqual(notesStart, -1);
assert.notEqual(splitStart, -1);
assert.notEqual(vaultStart, -1);
const notesSource = html.slice(notesStart, html.indexOf('// ── Импорт паролей из файла браузера', notesStart));
const splitSource = html.slice(splitStart, html.indexOf('function _vfRow(', splitStart));
const vaultSource = html.slice(vaultStart, html.indexOf('// ── Форма записи', vaultStart));

function fixture(value) {
  const box = { innerHTML: '' };
  const context = {
    document: { getElementById(id) { return id === 'vb-7' ? box : null; } },
    _vaultItems: [{ id: 7, nonce: 'fixture', blob: 'fixture' }],
    _vaultKey: { unlocked: true },
    _b64ToBytes() { return new Uint8Array(0); },
    _vaultDecrypt: async () => value,
    _totp: { parse() { return null; } },
    _totpTick() { },
    escHtml: (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      .replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    toast() { },
  };
  vm.createContext(context);
  vm.runInContext(notesSource + '\n' + splitSource + '\n' + vaultSource, context);
  return { context, box };
}

function buttonValues(markup) {
  return [...markup.matchAll(/data-v="([^"]*)"/g)]
    .map((match) => match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
}

test('additional account copies password only, without the field label', async () => {
  const secret = 'Example-S3cret!456';
  const { context, box } = fixture(
    'primary@example.test | main-password | Логин: secondary@example.test | Пароль: ' + secret,
  );
  await context.vaultShow(7);
  const values = buttonValues(box.innerHTML);
  assert.deepEqual(values.slice(0, 4), [
    'primary@example.test', 'main-password', 'secondary@example.test', secret,
  ]);
  assert.equal(values.includes('Пароль: ' + secret), false);
  assert.match(box.innerHTML, /Пароль/);
});

test('named custom fields copy their values, unnamed fields are unchanged', async () => {
  const { context, box } = fixture(
    'login | password | Восстановление: recovery-code | https://service.test/path | Token: a:b:c',
  );
  await context.vaultShow(7);
  const values = buttonValues(box.innerHTML);
  assert.deepEqual(values.slice(2, 5), [
    'recovery-code', 'https://service.test/path', 'a:b:c',
  ]);
  assert.equal(values[values.length - 1],
    'login | password | Восстановление: recovery-code | https://service.test/path | Token: a:b:c');
});

test('named primary password copies its value but All intentionally keeps the label', async () => {
  const { context, box } = fixture('user | My service: secret-123');
  await context.vaultShow(7);
  const values = buttonValues(box.innerHTML);
  assert.deepEqual(values, ['user', 'secret-123', 'user | My service: secret-123']);
});

test('legacy single named password has a value-only copy button', async () => {
  const { context, box } = fixture('Service: secret-123');
  await context.vaultShow(7);
  const values = buttonValues(box.innerHTML);
  assert.deepEqual(values, ['secret-123', 'Service: secret-123']);
});


test('expanded vault displays each label and value on separate lines', async () => {
  const {box, context} = fixture('user@example.test | main-secret | VNC: vnc-secret-123');
  await context.vaultShow(7);
  assert.match(box.innerHTML, /<div class="vault-detail-name">Логин<\/div><div class="vault-detail-value">user@example\.test<\/div>/);
  assert.match(box.innerHTML, /<div class="vault-detail-name">Пароль<\/div><div class="vault-detail-value">main-secret<\/div>/);
  assert.match(box.innerHTML, /<div class="vault-detail-name">VNC<\/div><div class="vault-detail-value">vnc-secret-123<\/div>/);
  assert.equal((box.innerHTML.match(/class="vault-detail-row"/g) || []).length, 3);
  assert.deepEqual(buttonValues(box.innerHTML).slice(0, 3), ['user@example.test', 'main-secret', 'vnc-secret-123']);
});

test('single named legacy password is separated into name and value', async () => {
  const {box, context} = fixture('Удаленный доступ: only-secret');
  await context.vaultShow(7);
  assert.match(box.innerHTML, /<div class="vault-detail-name">Удаленный доступ<\/div><div class="vault-detail-value">only-secret<\/div>/);
  assert.equal((box.innerHTML.match(/class="vault-detail-row"/g) || []).length, 1);
});

test('vault details escape unsafe field names and password values', async () => {
  const {box, context} = fixture('login | pass | <script>: <img src=x onerror=evil()>');
  await context.vaultShow(7);
  assert.match(box.innerHTML, /class="vault-detail-name">&lt;script&gt;<\/div>/);
  assert.match(box.innerHTML, /class="vault-detail-value">&lt;img src=x onerror=evil\(\)&gt;<\/div>/);
  assert.doesNotMatch(box.innerHTML, /<script>|<img src=x/);
});

test('empty named fields never create copy buttons', async () => {
  const { context, box } = fixture('login | password | Пароль: ');
  await context.vaultShow(7);
  const values = buttonValues(box.innerHTML);
  assert.equal(values.length, 3); // login, password, Всё
  assert.equal(values[0], 'login');
  assert.equal(values[1], 'password');
});

test('escaped symbols are preserved when selecting the copied value', async () => {
  const secret = 'a&b"c';
  const { context, box } = fixture('login | password | Пароль: ' + secret);
  await context.vaultShow(7);
  const values = buttonValues(box.innerHTML);
  assert.equal(values[2], secret);
});

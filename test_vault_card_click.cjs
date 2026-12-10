const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
function section(begin, end) {
  const from = html.indexOf(begin);
  const to = html.indexOf(end, from + begin.length);
  assert.ok(from >= 0 && to > from, 'Missing vault source: ' + begin);
  return html.slice(from, to);
}

const notesSource = section('const _VAULT_NOTE_PREFIX', '// ── Импорт паролей из файла браузера');
const splitSource = section('function _vfSplit(val)', 'function _vfRow(val, keyHint)');
const cardSource = section('const _vaultCardBusy = new Set();', 'async function vaultShow(id)');
const copySource = section('function copyNoteText(text)', '// Тексты активных напоминаний');
const renderSource = section('function renderVault(keepFocus)', 'const _vaultCardBusy = new Set();');

function setup(raw, options = {}) {
  const copyWrites = [], notifications = [], expanded = [], selected = [];
  const key = {locked: false};
  const item = {id:7, title:'Мой сервис',nonce:'fake-nonce',blob:'fake-data'};
  const context = {
    _vaultItems:[item], _vaultKey:key, _vaultSelMode:!!options.selection,
    _b64ToBytes(){return new Uint8Array(0);},
    _vaultDecrypt: async () => raw,
    vaultShow:async id => expanded.push(id),
    vaultSelToggle:id => selected.push(id),
    navigator:{ clipboard:{ writeText: value => {
      copyWrites.push(value);return Promise.resolve();
    }}},
    toast: message => notifications.push(message),
    document:{createElement(){throw Error('fallback should not execute');}},
  };
  vm.createContext(context);
  vm.runInContext(notesSource + '\n' + splitSource + '\n' + copySource + '\n' + cardSource, context);
  const evt = {target:{closest(){return null;}}};
  return {context,evt,key,item,copyWrites,notifications,expanded,selected};
}

test('one primary password copies password, never the title, login, TOTP or note', async () => {
  const f=setup('primary-user | MySecret123 | 2FA: ABCDEF | Восстановление: recovery-123 | Логин: another');
  await f.context.vaultCardClick(f.evt,7);
  assert.deepEqual(f.copyWrites,['MySecret123']);
  assert.deepEqual(f.expanded,[]);
  assert.deepEqual(f.notifications,['⎘ Скопировано']);
});

test('legacy single-field entry copies its only password', async () => {
  const f=setup('only-password');
  await f.context.vaultCardClick(f.evt,7);
  assert.deepEqual(f.copyWrites,['only-password']);
  assert.deepEqual(f.expanded,[]);
});

test('named primary password copies its value without the title', async () => {
  const f = setup('user | Почта: only-secret-value');
  await f.context.vaultCardClick(f.evt, 7);
  assert.deepEqual(f.copyWrites, ['only-secret-value']);
  assert.deepEqual(f.expanded, []);
});

test('legacy single named password copies only its value', async () => {
  const f = setup('Мой сервис: secret-123');
  await f.context.vaultCardClick(f.evt, 7);
  assert.deepEqual(f.copyWrites, ['secret-123']);
});

test('ordinary passwords with colons and URLs remain unchanged', async () => {
  for (const password of ['test:pass', 'https://example.test/path', 'colon:no-space']) {
    const f = setup('user | ' + password);
    await f.context.vaultCardClick(f.evt, 7);
    assert.deepEqual(f.copyWrites, [password]);
  }
});

test('main password plus additional account expands instead of copying', async () => {
  const f=setup('user | pass-main | Логин: extra-user | Пароль: pass-extra');
  await f.context.vaultCardClick(f.evt,7);
  assert.deepEqual(f.copyWrites,[]);
  assert.deepEqual(f.expanded,[7]);
});

test('numbered additional password counts as second password', async () => {
  const f=setup('user | pass-main | Пароль 2: pass-two');
  await f.context.vaultCardClick(f.evt,7);
  assert.deepEqual(f.copyWrites,[]);
  assert.deepEqual(f.expanded,[7]);
});

test('one named additional password copies when main password is empty', async () => {
  const f=setup('user |  | Логин: second | Пароль: extra-secret');
  await f.context.vaultCardClick(f.evt,7);
  assert.deepEqual(f.copyWrites,['extra-secret']);
  assert.deepEqual(f.expanded,[]);
});

test('only 2FA, login, custom fields and note are not treated as passwords', async () => {
  const f=setup('user |  | 2FA: BASE32SECRET | Секрет: not-labeled-password');
  await f.context.vaultCardClick(f.evt,7);
  assert.deepEqual(f.copyWrites,[]);
  assert.deepEqual(f.expanded,[7]);
});

test('a protected note does not increase the number of passwords', async () => {
  const raw='NPCORE_ENC_NOTE_V1\n' + JSON.stringify({
    v:1,parts:['user','main-pass','2FA: ABC'],note:'Заметка с | и знаком :'
  });
  const f=setup(raw);
  await f.context.vaultCardClick(f.evt,7);
  assert.deepEqual(f.copyWrites,['main-pass']);
  assert.deepEqual(f.expanded,[]);
});

test('edit, view and selection controls never bubble into quick copy', async () => {
  const f=setup('user | password');
  await f.context.vaultCardClick({target:{closest(){return {tagName:'BUTTON'};}}},7);
  await f.context.vaultCardClick({target:{closest(){return {dataset:{vaultControl:'selection'}};}}},7);
  assert.deepEqual(f.copyWrites,[]);
  assert.deepEqual(f.expanded,[]);
});

test('selection mode selects a card instead of copying its password', async () => {
  const f=setup('user | password',{selection:true});
  await f.context.vaultCardClick(f.evt,7);
  assert.deepEqual(f.selected,[7]);
  assert.deepEqual(f.copyWrites,[]);
});

test('locked vault and missing items never copy passwords', async () => {
  const f=setup('user | secret');
  f.context._vaultKey=null;
  await f.context.vaultCardClick(f.evt,7);
  f.context._vaultKey=f.key;
  f.context._vaultItems=[];
  await f.context.vaultCardClick(f.evt,7);
  assert.deepEqual(f.copyWrites,[]);
  assert.deepEqual(f.expanded,[]);
});

test('closing the vault during decryption suppresses clipboard writes', async () => {
  const f=setup('user | secret');
  let unlock;
  f.context._vaultDecrypt=()=>new Promise(resolve=>{unlock=resolve;});
  const pending=f.context.vaultCardClick(f.evt,7);
  f.context._vaultKey=null;
  unlock('user | secret');
  await pending;
  assert.deepEqual(f.copyWrites,[]);
  assert.deepEqual(f.expanded,[]);
});

test('rapid repeated clicks on one card do not copy twice', async () => {
  const f=setup('user | secret');
  let unlock;
  f.context._vaultDecrypt=()=>new Promise(resolve=>{unlock=resolve;});
  const p1=f.context.vaultCardClick(f.evt,7);
  const p2=f.context.vaultCardClick(f.evt,7);
  unlock('user | secret');
  await Promise.all([p1,p2]);
  assert.deepEqual(f.copyWrites,['secret']);
});

test('decrypt failure is reported and neither copies nor opens editor', async () => {
  const f=setup('user | secret');
  f.context._vaultDecrypt=async()=>{throw new Error('Unable to decrypt');};
  await f.context.vaultCardClick(f.evt,7);
  assert.deepEqual(f.copyWrites,[]);
  assert.deepEqual(f.expanded,[]);
  assert.deepEqual(f.notifications,['Не удалось расшифровать']);
});

test('card markup routes clicks, does not open edit on hold or copy title', () => {
  assert.match(renderSource,/onclick="vaultCardClick\(event,/);
  assert.match(renderSource,/onkeydown="if\(event\.target===this/);
  assert.match(renderSource,/title="Изменить">✏️/);
  assert.match(renderSource,/onclick="vaultShow\(/);
  assert.match(renderSource,/data-vault-control="selection"/);
  assert.doesNotMatch(renderSource,/_vaultPressStart|_vaultPressEnd|oncontextmenu/);
  assert.doesNotMatch(renderSource,/copyNoteText\(this\.dataset\.full\)/);
});

test('additional password containing a colon and space is copied verbatim', async () => {
  const f=setup('user |  | Пароль: prefix: secret-value');
  await f.context.vaultCardClick(f.evt,7);
  assert.deepEqual(f.copyWrites,['prefix: secret-value']);
});

test('clipboard write starts before slow decryption resolves', async () => {
  const f=setup('user | only-pass');
  let unlock, calls=0;
  f.context._vaultDecrypt=()=>new Promise(resolve=>{unlock=resolve;});
  f.context.Blob=Blob;
  f.context.ClipboardItem=class { constructor(data){this.data=data;} };
  f.context.navigator.clipboard.write=async items=>{
    calls++;
    const blob=await items[0].data['text/plain'];
    f.copyWrites.push(await blob.text());
  };
  const pending=f.context.vaultCardClick(f.evt,7);
  assert.equal(calls,1);
  assert.deepEqual(f.copyWrites,[]);
  unlock('user | only-pass');
  await pending;
  assert.deepEqual(f.copyWrites,['only-pass']);
  assert.deepEqual(f.notifications,['⎘ Скопировано']);
});

test('deferred clipboard never copies or clears data with multiple passwords', async () => {
  const f=setup('user | main | Пароль: second');
  f.context.Blob=Blob;
  f.context.ClipboardItem=class {constructor(data){this.data=data;}};
  f.context.navigator.clipboard.write=async items=>{
    const blob=await items[0].data['text/plain'];
    f.copyWrites.push(await blob.text());
  };
  await f.context.vaultCardClick(f.evt,7);
  assert.deepEqual(f.copyWrites,[]);
  assert.deepEqual(f.expanded,[7]);
});

test('deferred clipboard refuses a password after locking the vault', async () => {
  const f=setup('user | secret');
  let unlock;
  f.context._vaultDecrypt=()=>new Promise(resolve=>{unlock=resolve;});
  f.context.Blob=Blob;
  f.context.ClipboardItem=class {constructor(data){this.data=data;}};
  f.context.navigator.clipboard.write=async items=>{
    const blob=await items[0].data['text/plain'];
    f.copyWrites.push(await blob.text());
  };
  const pending=f.context.vaultCardClick(f.evt,7);
  f.context._vaultKey=null;
  unlock('user | secret');
  await pending;
  assert.deepEqual(f.copyWrites,[]);
});

test('native clipboard synchronous failure still uses safe fallback', async () => {
  const f=setup('user | secret');
  let removed=false, value='';
  const body={
    appendChild(ta){ta.parentNode=this;},
    removeChild(ta){removed=true;ta.parentNode=null;},
  };
  f.context.navigator.clipboard.writeText=()=>{throw new Error('Unsupported');};
  f.context.document={
    body,
    createElement(){return {style:{},setAttribute(){},focus(){},select(){value=this.value;}};},
    execCommand(cmd){assert.equal(cmd,'copy');return true;},
  };
  await f.context.vaultCardClick(f.evt,7);
  assert.equal(value,'secret');
  assert.equal(removed,true);
  assert.deepEqual(f.notifications,['⎘ Скопировано']);
});

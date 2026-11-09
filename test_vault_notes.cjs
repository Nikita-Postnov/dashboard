// НП: Проверки заметок внутри зашифрованных записей хранилища паролей.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
function section(start, end) {
  const a = html.indexOf(start);
  const b = html.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, 'Не найден участок: ' + start);
  return html.slice(a, b);
}
const helpers = section('const _VAULT_NOTE_PREFIX', '// ── Импорт паролей из файла браузера');
const split = section('function _vfSplit(val)', 'function _vfRow(val, keyHint)');
const show = section('async function vaultShow(id)', '// ── Форма записи');
const form = section('function vaultForm(id)', 'async function vfSave(id)');
const save = section('async function vfSave(id)', 'async function vaultAddPrompt()');
const search = section('async function _vaultBuildSearchCache()', 'function vaultSearchInput(v)');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function runtime(raw = '', options = {}) {
  const inputs = new Map();
  const elem = (id, initial = '') => {
    const entry = {id, value:initial, innerHTML:'', insertAdjacentHTML(){},
      querySelectorAll(){return [];}, focus(){}};
    inputs.set(id,entry);return entry;
  };
  const list = elem('vault-list');
  const box = elem('vb-7');
  for (const id of ['vf-title','vf-login','vf-pass','vf-totp','vf-note','vf-extra'])elem(id);
  const requests = [], toasts = [];
  const c = {
    document: {getElementById(id){return inputs.get(id) || null;}},
    window: {scrollY:0},_vaultKey:{unlocked:true},
    _vaultItems:[{id:7,title:'Сервис',nonce:'x',blob:'x'}], _b64ToBytes:()=>new Uint8Array(0),
    _vaultDecrypt:async()=>raw,
    _vaultEncrypt:async(k,payload)=>{c.lastPlain=payload;return {nonce:'encrypted-nonce',blob:'encrypted-data'};},
    _totp: {parse(){return null;}},_totpTick(){},
    _vaultDropSearchCache(){}, async vaultReload(){}, renderVault(){},
    _focusField(){}, _vaultScrollY:0,_vfExtra:0,
    escHtml:esc,toast:s=>toasts.push(s),_icon:()=>'',_totpWidget:()=>'', 
    fetch:async(url,opt)=>{requests.push({url,body:JSON.parse(opt.body)});return {json:async()=>({ok:true})}}
  };
  vm.createContext(c);
  vm.runInContext(helpers + '\n' + split + '\n' + show + '\n' + form + '\n' + save, c);
  return {c,inputs,list,box,requests,toasts};
}

test('Старые логины, пароли и дополнительные поля читаются без изменения',()=>{
  const {c} = runtime();
  const v = c._vaultUnpackPayload('login | pass | Логин: second | Пароль: extra');
  assert.deepEqual(Array.from(v.parts),['login','pass','Логин: second','Пароль: extra']);
  assert.equal(v.note,'');
  assert.equal(c._vaultPackPayload(['login','pass'],'  '),'login | pass');
});

test('Заметка с переносами, разделителями и HTML переживает упаковку',()=>{
  const {c} = runtime();
  const note = 'Первая строка | код <script>alert(1)</script>\nВторая строка: проверка & "';
  const raw = c._vaultPackPayload(['логин','секрет','2FA: ABCDEF'],note);
  assert.match(raw,/^NPCORE_ENC_NOTE_V1\n/);
  const result = c._vaultUnpackPayload(raw);
  assert.deepEqual(Array.from(result.parts),['логин','секрет','2FA: ABCDEF']);
  assert.equal(result.note,note);
  assert.equal(c._vaultUnpackPayload('bad | pass').note,'');
});

test('При просмотре заметка экранируется и доступна отдельная кнопка копирования',async()=>{
  const sample = runtime();
  const raw = sample.c._vaultPackPayload(['login','pass'],'Мой текст <img src=x>\nстрока | два');
  const f = runtime(raw);
  await f.c.vaultShow(7);
  assert.match(f.box.innerHTML,/Заметка/);
  assert.match(f.box.innerHTML,/Мой текст &lt;img src=x&gt;/);
  assert.doesNotMatch(f.box.innerHTML,/<img src=x>/);
  assert.match(f.box.innerHTML,/Заметку/);
  assert.match(f.box.innerHTML,/data-v="Мой текст &lt;img src=x&gt;/);
});

test('Форма редактирования загружает заметку из существующей записи',async()=>{
  const sample=runtime();
  const raw=sample.c._vaultPackPayload(['user','pass'],'Оригинальная заметка | вторая строка');
  const f=runtime(raw);
  f.c.vaultForm(7);
  assert.match(f.list.innerHTML,/<textarea id="vf-note"/);
  await Promise.resolve();await Promise.resolve();
  assert.equal(f.inputs.get('vf-note').value,'Оригинальная заметка | вторая строка');
  assert.equal(f.inputs.get('vf-login').value,'user');
  assert.equal(f.inputs.get('vf-pass').value,'pass');
});

test('Сохранение отправляет только шифротекст, не отдельное открытое поле заметки',async()=>{
  const f=runtime();
  f.inputs.get('vf-title').value='Мой аккаунт';
  f.inputs.get('vf-login').value='user';
  f.inputs.get('vf-pass').value='secret';
  f.inputs.get('vf-note').value='Инструкция\n🔒 и код |';
  await f.c.vfSave(7);
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].url,'/api/vault/item/7');
  assert.deepEqual(Object.keys(f.requests[0].body).sort(),['blob','nonce','title']);
  assert.ok(!JSON.stringify(f.requests[0].body).includes('Инструкция'));
  assert.equal(f.c._vaultUnpackPayload(f.c.lastPlain).note,'Инструкция\n🔒 и код |');
  assert.deepEqual(f.toasts,['Сохранено']);
});

test('Пустая заметка сохраняется в старом формате без изменения API',async()=>{
  const f=runtime();
  f.inputs.get('vf-title').value='Название';
  f.inputs.get('vf-login').value='user';
  f.inputs.get('vf-pass').value='pass';
  await f.c.vfSave(0);
  assert.equal(f.c.lastPlain,'user | pass');
  assert.equal(f.requests[0].url,'/api/vault/item');
});

test('Поиск поддерживает зашифрованные заметки, а при блокировке кэш очищается',()=>{
  const s = runtime();
  const c = s.c;
  vm.runInContext('let _vaultSearchCache = null; let _vaultQuery = "";',c);
  vm.runInContext(search,c);
  vm.runInContext('_vaultQuery = "инструкция"; _vaultSearchCache = {7:{login:"user",pass:"pass",note:"Инструкция для входа"}};',c);
  const result = c._vaultMatch({id:7,title:'Сервис'});
  assert.equal(result.hit,true);
  assert.ok(result.where.includes('note'));
  assert.match(html,/function vaultLock\(\)\s*\{[\s\S]*?_vaultDropSearchCache\(\)/);
  assert.match(html,/function _vaultDropSearchCache\(\)\s*\{\s*_vaultSearchCache = null/);
});

test('Экспорт по явной команде включает заметку, не меняя резервное шифрование',()=>{
  assert.match(html,/var decoded = _vaultUnpackPayload\(plain\)/);
  assert.match(html,/lines\.push\('  Заметка:'\)/);
  assert.match(html,/plain\[i\]\.text/); // при миграции исходная строка сохраняется без изменений
});

test('AES-GCM шифрует заметку и восстанавливает русский многострочный текст',async()=>{
  const code = section('function _b64ToBytes(b64)', '// НП: Заметка хранится только внутри');
  const c = { crypto:webcrypto, TextEncoder, TextDecoder, Uint8Array, atob, btoa };
  vm.createContext(c);
  vm.runInContext(code + '\n' + helpers,c);
  const key = await webcrypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt','decrypt']);
  const text = c._vaultPackPayload(['login','pass','Код: x|y'],'Строка 1\nЗаметка 2 🔐 | < >');
  const enc = await c._vaultEncrypt(key,text);
  assert.ok(enc.nonce && enc.blob);
  assert.ok(!enc.blob.includes('Заметка'));
  assert.ok(!JSON.stringify(enc).includes('Строка'));
  const decode = await c._vaultDecrypt(key,c._b64ToBytes(enc.nonce),c._b64ToBytes(enc.blob));
  assert.equal(decode,text);
  assert.equal(c._vaultUnpackPayload(decode).note,'Строка 1\nЗаметка 2 🔐 | < >');
});

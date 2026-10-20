const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('miniapp.html', 'utf8');

const start = html.indexOf('window._qaChooseShared = function');
const end = html.indexOf('window._qaSet = function', start);
assert.ok(start >= 0 && end > start);

function fixture(candidates) {
  const item = {
    type: 'shared',
    text: 'молоко',
    shared_title: 'Покупки',
    shared_person: 'Соней',
    shared_candidates: candidates,
    shared_id: null,
    shared_participant_uid: null,
    shared_confirmed: false
  };
  const ctx = {
    _qaItems: [item],
    _qaRender() {},
    document: {
      getElementById() { return {disabled: false}; }
    }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(html.slice(start, end), ctx);
  return {item, ctx};
}

test('Выбор связывает ID списка с конкретным участником', () => {
  const {item, ctx} = fixture([
    {id: 12, participant_uid: 2},
    {id: 13, participant_uid: 3}
  ]);
  ctx._qaChooseShared(0, '1');
  assert.equal(item.shared_id, 13);
  assert.equal(item.shared_participant_uid, 3);
  assert.equal(item.shared_confirmed, false);
  ctx._qaConfirmShared(0, true);
  assert.equal(item.shared_confirmed, true);
});

test('Смена списка сбрасывает подтверждение', () => {
  const {item, ctx} = fixture([
    {id: 12, participant_uid: 2},
    {id: 13, participant_uid: 3}
  ]);
  ctx._qaChooseShared(0, '0');
  ctx._qaConfirmShared(0, true);
  ctx._qaChooseShared(0, '1');
  assert.equal(item.shared_confirmed, false);
});

test('Нельзя подтвердить несуществующего участника', () => {
  const {item, ctx} = fixture([{id: 12, participant_uid: 2}]);
  item.shared_id = 999;
  item.shared_participant_uid = 999;
  ctx._qaConfirmShared(0, true);
  assert.equal(item.shared_confirmed, false);
});

test('При отсутствии совпадений нет автоматического выбора', () => {
  const {item, ctx} = fixture([]);
  ctx._qaChooseShared(0, '0');
  ctx._qaConfirmShared(0, true);
  assert.equal(item.shared_id, null);
  assert.equal(item.shared_confirmed, false);
});

test('Адресное сохранение требует подтверждения и защищённого API', () => {
  assert.doesNotMatch(html, /Адресное сохранение ещё не подключено/);
  assert.match(html, /Подтверди общий список и участника/);
  assert.match(html, /id="qa-shared-confirm-/);
  assert.match(html, /_qaPost\('\/api\/quick_shared_add'/);
});

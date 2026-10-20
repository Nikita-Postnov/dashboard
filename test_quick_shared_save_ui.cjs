const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('miniapp.html', 'utf8');

const start = html.indexOf("else if (it.type === 'shared') {");
const end = html.indexOf("else if (it.type === 'note_append')", start);

assert.ok(start >= 0 && end > start);
const branch = html.slice(start, end);

test('Адресная команда сохраняется через защищённый маршрут', () => {
  assert.match(branch, /_qaPost\('\/api\/quick_shared_add'/);
  assert.match(branch, /participant_uid: selected\.participant_uid/);
  assert.match(branch, /participant_name: selected\.participant_name/);
  assert.match(branch, /title: selected\.title/);
  assert.match(branch, /confirmed: true/);
});

test('Перед отправкой требуется подтверждение', () => {
  assert.match(branch, /!matchingCandidate \|\| !it\.shared_confirmed/);
  assert.match(branch, /Подтверди общий список и участника/);
});

test('Обычные списки сохраняются прежним маршрутом', () => {
  assert.match(branch, /else \{/);
  assert.match(branch, /_qaSharedLists\.some/);
  assert.match(branch, /_qaPost\('\/api\/shared\/' \+ listId \+ '\/items'/);
});

test('Адресная команда не использует склонённое имя для сохранения', () => {
  assert.doesNotMatch(branch, /participant_name: it\.shared_person/);
});

test('Временная блокировка снята', () => {
  assert.doesNotMatch(branch, /Адресное сохранение ещё не подключено/);
});

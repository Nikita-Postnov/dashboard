const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('miniapp_storage_tools.js', 'utf8');
const start = html.indexOf('function _storageFileDate(');
const end = html.indexOf('async function loadStorage()', start);

assert.ok(start >= 0 && end > start);

const context = vm.createContext({Intl, Date, Number, String});
vm.runInContext(html.slice(start, end), context);

const format = context._storageFileDate;

test('Яндекс Диск показывает дату загрузки по Москве', () => {
  assert.equal(
    format({created: '2026-10-19T13:08:00+00:00'}, 'yandex'),
    'Загружено: 19.10.2026, 16:08'
  );
});

test('Сервер показывает дату последнего изменения', () => {
  assert.equal(
    format({mtime: '2026-10-19 16:08'}, 'server'),
    'Изменено: 19.10.2026, 16:08'
  );
});

test('Яндекс использует дату изменения, если создание неизвестно', () => {
  assert.equal(
    format({modified: '2026-10-19T13:08:00Z'}, 'yandex'),
    'Изменено: 19.10.2026, 16:08'
  );
});

test('Отсутствующие и неверные даты не отображаются', () => {
  assert.equal(format({}, 'yandex'), '');
  assert.equal(format({created:'invalid'}, 'yandex'), '');
  assert.equal(format({mtime:'invalid'}, 'server'), '');
});

test('Дата экранируется при отображении, действия с файлами сохранены', () => {
  const ui = html.slice(end, html.indexOf('window._storageGo=', end));
  assert.match(ui, /escHtml\(fileDate\)/);
  assert.match(ui, /_storagePreview/);
  assert.match(ui, /_storageMove/);
  assert.match(ui, /_storageDel/);
});

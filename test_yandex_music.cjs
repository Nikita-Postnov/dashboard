'use strict';

// Постнов Никита
// Проверяем сохранение, безопасность ссылок и независимость пользователей.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('miniapp.html', 'utf8');
const start = source.indexOf('// NPCORE_YANDEX_MUSIC_START');
const end = source.indexOf('// NPCORE_YANDEX_MUSIC_END');

assert.ok(start >= 0 && end > start);
const code = source.slice(start, end);

function setup() {
  const values = new Map();
  const opened = [];
  const messages = [];
  const input = {value: ''};
  const user = {id: 111};

  const context = {
    URL,
    Number,
    String,
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
    window: {
      Telegram: {
        WebApp: {
          initDataUnsafe: {user},
          platform: 'android',
          openLink: (url, options) => {
            opened.push(url);
            context.lastOpenOptions = options;
          },
        },
      },
    },
    document: {
      getElementById: id => id === 'ym-playlist' ? input : null,
    },
    toast: value => messages.push(value),
    escHtml: value => String(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;'),
  };

  vm.createContext(context);
  vm.runInContext(code, context);

  return {context, values, opened, messages, input, user};
}

test('сохраняет плейлист и открывает через Telegram', () => {
  const x = setup();
  x.input.value = 'https://music.yandex.ru/users/test/playlists/123';
  assert.equal(x.context._ymSave(), true);
  assert.equal(x.context._ymOpen(), true);
  assert.equal(x.opened[0], x.input.value);
  assert.match(x.context._ymMarkup(), /Открыть плейлист/);
  assert.doesNotMatch(x.context._ymMarkup(), /id="ym-playlist"/);
  assert.match(x.context._ymMarkup(true), /id="ym-playlist"/);
});

test('не принимает посторонние сайты и небезопасные ссылки', () => {
  const x = setup();
  for (const url of [
    'http://music.yandex.ru/users/a/playlists/1',
    'https://music.yandex.ru.evil.example/test',
    'javascript:alert(1)',
    'https://user:secret@music.yandex.ru/',
  ]) {
    x.input.value = url;
    assert.equal(x.context._ymSave(), false);
    assert.equal(x.context._ymOpen(), false);
  }
  assert.equal(x.values.size, 0);
  assert.equal(x.opened.length, 0);
});

test('ссылки пользователей хранятся раздельно', () => {
  const x = setup();
  x.input.value = 'https://music.yandex.ru/users/a/playlists/1';
  assert.equal(x.context._ymSave(), true);
  x.user.id = 222;
  assert.equal(x.context._ymRead(), '');
  assert.equal(x.context._ymMarkup().includes('playlists/1'), false);
});

test('без ссылки открывается главная страница', () => {
  const x = setup();
  assert.equal(x.context._ymOpen(), true);
  assert.equal(x.opened[0], 'https://music.yandex.ru/');
});

test('музыкальный блок используется только в тренировке', () => {
  // Постнов Никита
  // Проверяем только участок формирования панели тренировки.
  const begin = source.indexOf('async function loadChecks(');
  const end = source.indexOf('if (!_mine.length)', begin);
  assert.ok(begin >= 0 && end > begin);

  const render = source.slice(begin, end);
  assert.ok(render.includes("kindFilter === 'sport' ? _ymMarkup() : ''"));
  assert.equal(render.split('_ymMarkup()').length - 1, 1);
});

test('без сохранённого плейлиста показывается форма', () => {
  const x = setup();
  assert.match(x.context._ymMarkup(), /Сохранить плейлист/);
  assert.match(x.context._ymMarkup(), /id="ym-playlist"/);
});

test('сохранённый плейлист скрывает форму до редактирования', () => {
  const x = setup();
  x.input.value = 'https://music.yandex.ru/users/test/playlists/1';
  assert.equal(x.context._ymSave(), true);
  assert.match(x.context._ymMarkup(), /Изменить/);
  assert.doesNotMatch(x.context._ymMarkup(), /id="ym-playlist"/);
  assert.match(x.context._ymMarkup(true), /id="ym-playlist"/);
});

test('на Android плейлист открывается через внешний Chrome', () => {
  const x = setup();
  x.input.value = 'https://music.yandex.ru/users/test/playlists/1';

  assert.equal(x.context._ymOpen(), true);
  assert.equal(x.opened[0], x.input.value);
  assert.equal(x.context.lastOpenOptions.try_browser, 'chrome');
  assert.equal(x.context.lastOpenOptions.try_instant_view, false);
});

test('на других платформах сохраняется прежнее открытие', () => {
  const x = setup();
  x.context.window.Telegram.WebApp.platform = 'ios';

  assert.equal(x.context._ymOpen(), true);
  assert.equal(x.context.lastOpenOptions, undefined);
});

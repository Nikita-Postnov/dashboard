const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync('miniapp.html', 'utf8');
const start = html.indexOf('async function loadChecks(kindFilter, elId) {');
const end = html.indexOf('\nfunction _chkMark(', start);
assert.ok(start >= 0 && end > start);

const source = html.slice(start, end);

test('unchanged training data keeps the same DOM cards and input', async () => {
  const dom = new JSDOM(
    '<div id="checks-list"></div><span id="checks-count"></span>',
    { url: 'https://example.test' }
  );
  const { window } = dom;
  const { document } = window;

  const lists = [{
    name: 'Зал',
    kind: 'sport',
    done: 0,
    total: 1,
    items: [{ t: 'Приседания x3', d: false }]
  }];

  window.NPWorkspace = {
    isRefreshing: () => true,
    deferRender: () => false,
    refreshFailed: () => {}
  };

  window._repsParse = () => 3;
  window._repsGet = () => 0;

  const loadChecks = new Function(
    'window', 'document', '_cachedJson', 'escHtml', '_icon',
    'AbortController', 'setTimeout', 'clearTimeout',
    '_ymMarkup',
    source + '\nreturn loadChecks;'
  )(
    window, document,
    async () => JSON.parse(JSON.stringify(lists)),
    s => String(s),
    () => '',
    AbortController, setTimeout, clearTimeout,
    // Постнов Никита
    // В изолированном тесте имитируем независимую панель музыки.
    () => '<section id="ym-music-box"></section>'
  );

  await loadChecks('sport', 'checks-list');

  const card = document.querySelector('#check-card-0');
  const input = document.querySelector('#add-check-0');
  assert.ok(card);
  assert.ok(input);

  input.value = 'Ещё один подход';

  await loadChecks('sport', 'checks-list');

  assert.equal(document.querySelector('#check-card-0'), card);
  assert.equal(document.querySelector('#add-check-0'), input);
  assert.equal(input.value, 'Ещё один подход');

  lists[0].items[0].t = 'Приседания x4';

  await loadChecks('sport', 'checks-list');

  assert.notEqual(document.querySelector('#check-card-0'), card);
  assert.match(document.querySelector('#checks-list').textContent, /Приседания x4/);

  window.close();
});

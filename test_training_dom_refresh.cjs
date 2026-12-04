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

test('local checkbox, external updates and changed neighboring cards keep training DOM stable', async () => {
  const dom = new JSDOM('<div id="checks-list"></div><span id="checks-count"></span>', {url:'https://example.test'});
  const {window} = dom;
  const {document} = window;
  const lists = [
    {name:'Зал',kind:'sport',done:0,total:2,items:[{t:'Приседания x3',d:false,s:[{t:'15',d:false},{t:'20',d:false}]}]},
    {name:'Дома',kind:'sport',done:0,total:1,items:[{t:'Планка',d:false}]}
  ];
  let reps = 0;
  let offline = false;
  window.NPWorkspace = {isRefreshing:()=>true,deferRender:()=>false,refreshFailed:()=>{}};
  window._repsParse = t => t.includes('x3') ? 3 : 0;
  window._repsGet = () => reps;
  const loadChecks = new Function('window','document','_cachedJson','escHtml','_icon','AbortController','setTimeout','clearTimeout','_ymMarkup',
    source + '\nreturn loadChecks;')(
    window,document,async()=>{if(offline)throw Error('offline');return JSON.parse(JSON.stringify(lists));},
    String,()=>'',AbortController,setTimeout,clearTimeout,()=>'<section id="ym-music-box"></section>'
  );
  try {
    await loadChecks('sport','checks-list');
    const get = id=>document.getElementById(id);
    const card = get('check-card-0'), other = get('check-card-1'), row = get('sub-0-0-0');
    const input = get('add-check-0'), toolbar = get('new-check-name'), music = get('ym-music-box');
    input.value = 'Черновик';
    toolbar.value = 'Новая';
    // Same server snapshot after a failed optimistic toggle must repair the row.
    row.classList.add('done');
    row.querySelector('.check').classList.add('done');
    await loadChecks('sport','checks-list');
    assert.equal(row.classList.contains('done'),false);
    assert.equal(row.querySelector('.check').classList.contains('done'),false);
    // Successful toggle, followed by background synchronization.
    lists[0].items[0].s[0].d = true;
    lists[0].done = 1;
    await loadChecks('sport','checks-list');
    assert.equal(row.classList.contains('done'),true);
    assert.equal(get('cnt-0-0').textContent,'1/2');
    assert.equal(get('cl-cnt-0').textContent,'1/2');
    // Number edit and next approach reset must not replace the row/card.
    lists[0].items[0].s[0].t = '16';
    lists[0].items[0].s[0].d = false;
    lists[0].done = 0;
    reps = 1;
    await loadChecks('sport','checks-list');
    assert.equal(row.querySelector('.text').textContent,'16');
    assert.equal(row.classList.contains('done'),false);
    assert.equal(get('reps-0-0').textContent,'[1/3]');
    // Structural change affects only the second card.
    lists[1].items.push({t:'Новый пункт',d:false});
    lists[1].total = 2;
    await loadChecks('sport','checks-list');
    assert.notEqual(get('check-card-1'),other);
    assert.equal(get('check-card-0'),card);
    assert.equal(get('sub-0-0-0'),row);
    assert.equal(get('add-check-0'),input);
    assert.equal(input.value,'Черновик');
    assert.equal(get('new-check-name'),toolbar);
    assert.equal(toolbar.value,'Новая');
    assert.equal(get('ym-music-box'),music);
    offline = true;
    await loadChecks('sport','checks-list');
    assert.equal(get('check-card-0'),card);
    assert.equal(get('ym-music-box'),music);
  } finally {window.close();}
});

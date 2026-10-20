const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync('miniapp.html', 'utf8');
const start = html.indexOf('async function toggleSubCheck(li, ii, si){');
const end = html.indexOf('\nasync function addSubCheck(', start);

assert.ok(start >= 0 && end > start);
const source = html.slice(start, end);

function setup(toggleResult = {ok: true}) {
  const dom = new JSDOM(`
    <div id="check-card-0">
      <div id="itm-0-0"></div>
      <div id="sub-0-0-0"></div>
      <div id="sub-0-0-1"></div>
      <span id="reps-0-0">[0/3]</span>
    </div>
  `);

  const {window} = dom;
  const {document} = window;

  const item = {
    t: 'Приседания x3',
    d: false,
    s: [
      {t: 'Первый', d: true},
      {t: 'Второй', d: false}
    ]
  };

  window._checksCache = [{
    name: 'Зал',
    kind: 'sport',
    items: [item]
  }];

  let approaches = 0;
  let resolveToggle;
  let reloads = 0;
  const requests = [];

  window._repsParse = () => 3;
  window._repsGet = () => approaches;
  window._repsSet = (_, __, value) => {
    approaches = value;
  };

  const fetch = async (url, options) => {
    requests.push({url, body: JSON.parse(options.body)});

    if (url.endsWith('/sub_toggle')) {
      await new Promise(resolve => {
        resolveToggle = resolve;
      });

      return {
        ok: true,
        json: async () => toggleResult
      };
    }

    if (url.endsWith('/sub_reset_item')) {
      return {
        ok: true,
        json: async () => ({ok: true})
      };
    }

    throw Error('Unexpected request: ' + url);
  };

  const toggle = new Function(
    'window', 'document', 'fetch', 'loadChecks',
    '_chkMark', '_chkRefreshCounts',
    source + '\nreturn toggleSubCheck;'
  )(
    window, document, fetch,
    () => { reloads++; },
    () => true,
    () => {}
  );

  return {
    dom, document, item, requests, toggle,
    completeToggle: () => {
      assert.equal(typeof resolveToggle, 'function');
      resolveToggle();
    },
    get reloads() { return reloads; },
    get approaches() { return approaches; }
  };
}

test('completed approach saves toggle before reset without rebuilding card', async () => {
  const f = setup();

  try {
    const card = f.document.getElementById('check-card-0');
    const task = f.toggle(0, 0, 1);

    assert.deepEqual(
      f.requests.map(r => r.url.split('/').pop()),
      ['sub_toggle']
    );

    assert.equal(f.item.s[0].d, false);
    assert.equal(f.item.s[1].d, false);
    assert.equal(f.approaches, 1);

    f.completeToggle();
    await task;

    assert.deepEqual(
      f.requests.map(r => r.url.split('/').pop()),
      ['sub_toggle', 'sub_reset_item']
    );

    assert.equal(f.document.getElementById('check-card-0'), card);
    assert.equal(f.reloads, 0);
  } finally {
    f.dom.window.close();
  }
});

test('rejected toggle must not send the following reset', async () => {
  const f = setup({ok: false});

  try {
    const task = f.toggle(0, 0, 1);
    f.completeToggle();
    await task;

    assert.deepEqual(
      f.requests.map(r => r.url.split('/').pop()),
      ['sub_toggle']
    );

    assert.equal(f.reloads, 1);
  } finally {
    f.dom.window.close();
  }
});

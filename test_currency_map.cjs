const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const sharedStart = html.indexOf('var _todayFxData = null');
assert.notEqual(sharedStart, -1);
const sharedSource = html.slice(sharedStart, html.indexOf('function _todayText('));
const renderSource = html.slice(html.indexOf('function _renderToday('), html.indexOf('function _clearCardFocus('));
const fxSource = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  .find(match => match[2].includes('window.fxLoad = function'))[2];

function quote(value = 85.47, fetched = 100, extra = {}) {
  return { ok: true, source: 'ЦБ РФ', date: '09.10.2026', fetched,
    rates: { RUB: 1, USD: value, EUR: 96.15, CNY: 12.5 }, names: {}, ...extra };
}

function fixture() {
  const pending = [];
  const toasts = [];
  const fields = new Map();
  for (const id of ['fx-box', 'fx-from', 'fx-to', 'fx-amount', 'fx-result', 'fx-rate', 'fx-more', 'fx-src', 'fx-peek', 'today-list']) {
    let markup = '';
    const element = { value: id === 'fx-amount' ? '100' : '', dataset: {}, options: [],
      querySelector() { return null; } };
    Object.defineProperty(element, 'textContent', {
      get() { return markup.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'); },
      set(value) { markup = String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
    });
    Object.defineProperty(element, 'innerHTML', {
      get() { return markup; },
      set(value) {
        markup = value;
        if (id === 'fx-from' || id === 'fx-to') {
          element.options = [...value.matchAll(/<option value="([^"]+)"/g)].map(match => ({ value: match[1] }));
        }
      },
    });
    fields.set(id, element);
  }
  const card = { hidden: true };
  const rates = { innerHTML: '', closest() { return card; } };
  const runtime = {
    document: {
      readyState: 'loading', addEventListener() {},
      getElementById(id) { return fields.get(id) || null; },
      querySelectorAll(selector) { assert.equal(selector, '[data-today-rates]'); return [rates]; },
    },
    localStorage: { getItem() { return null; }, setItem() {} },
    fetch(url) { return new Promise((resolve, reject) => pending.push({ url, resolve, reject })); },
    async _cachedJson(url) { return (await runtime.fetch(url)).json(); },
    escHtml(value) {
      return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    },
    _todayHuman(value) { return value; },
    loadSharedWidget() {}, // widget has its own interaction suite
    toast(message) { toasts.push(message); },
    setTimeout, clearTimeout, performance,
    Event: class Event { constructor(type) { this.type = type; } },
    dispatchEvent(event) { assert.equal(event.type, 'npcore-today-settled'); },
  };
  runtime.window = runtime;
  vm.createContext(runtime);
  vm.runInContext(sharedSource + renderSource + fxSource, runtime);
  function respond(index, data) { pending[index].resolve({ json: async () => data }); }
  function today(data = {}) {
    return { date: '2026-10-09', reminders: [], todos: [], birthdays: [], weather: null, ...data };
  }
  return { runtime, fields, rates, card, pending, toasts, respond, today };
}

test('all inline MiniApp scripts remain syntactically valid', () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(match => !/\bsrc\s*=|application\/json/i.test(match[1]));
  scripts.forEach((match, index) => new vm.Script(match[2], { filename: 'miniapp-' + index + '.js' }));
  assert.ok(scripts.length > 10);
});

test('map panes stay in their own stacking context below application overlays', () => {
  const rule = html.match(/#map-canvas\s*\{([^}]+)\}/);
  assert.ok(rule);
  assert.match(rule[1], /position:\s*relative/);
  assert.match(rule[1], /z-index:\s*0/);
  assert.match(html, /overflow:hidden;margin-top:8px/);
});

test('one quote drives both the converter and summary', () => {
  const state = fixture();
  assert.equal(state.runtime._todayFxApply(quote(), 1), true);
  assert.match(state.rates.innerHTML, /\$ 85\.47/);
  assert.match(state.fields.get('fx-peek').textContent, /USD 85,47/);
  assert.equal(state.fields.get('fx-result').textContent.replace(/[\s\u00a0]/g, ''), '8547');
  assert.match(state.rates.innerHTML, /ЦБ РФ на 09\.10\.2026/);
});

test('updating rates does not replace unrelated summary cards', () => {
  const state = fixture();
  state.fields.get('today-list').innerHTML = '<div>Unchanged reminder card</div>';
  state.runtime._todayFxApply(quote(86.25), 1);
  assert.equal(state.fields.get('today-list').innerHTML, '<div>Unchanged reminder card</div>');
  assert.match(state.rates.innerHTML, /86\.25/);
  assert.equal(state.card.hidden, false);
});

test('the summary is updated when weather is unavailable', () => {
  const state = fixture();
  state.runtime._todayFxApply(quote(), 1);
  const markup = state.runtime._renderToday(state.today({ rates: { USD: 99.99 } }));
  assert.match(markup, /data-today-rates-card/);
  assert.match(markup, /85\.47/);
  assert.doesNotMatch(markup, /99\.99/);
});

test('failed refresh retains saved rates and marks both displays stale', async () => {
  const state = fixture();
  state.runtime._todayFxApply(quote(), 1);
  const loading = state.runtime.fxLoad(true);
  state.respond(0, { ok: false, error: 'Synthetic offline response' });
  await loading;
  assert.match(state.rates.innerHTML, /85\.47.*не обновились/);
  assert.match(state.fields.get('fx-src').innerHTML, /не обновились/);
  assert.match(state.fields.get('fx-peek').textContent, /85,47/);
  assert.deepEqual(state.toasts, ['Не удалось обновить курсы']);
});

test('transport failure never reports a successful refresh', async () => {
  const state = fixture();
  state.runtime._todayFxApply(quote(), 1);
  const loading = state.runtime.fxLoad(true);
  state.pending[0].reject(new Error('Synthetic transport failure'));
  await loading;
  assert.match(state.rates.innerHTML, /не обновились/);
  assert.deepEqual(state.toasts, ['Не удалось обновить курсы']);
});

test('without any rates both displays show unavailability and clear copying', () => {
  const state = fixture();
  state.fields.get('fx-result').dataset.value = 'old result';
  state.runtime._todayFxApply({ ok: false, error: 'Offline' }, 1);
  assert.match(state.rates.innerHTML, /недоступны/);
  assert.equal(state.fields.get('fx-result').dataset.value, '');
  assert.equal(state.fields.get('fx-peek').textContent, '');
});

test('late older quotes cannot overwrite the newer refresh', async () => {
  const state = fixture();
  const first = state.runtime.fxLoad(true);
  const second = state.runtime.fxLoad(true);
  state.respond(1, quote(86.25, 101));
  await second;
  state.respond(0, quote(85.42, 100));
  await first;
  assert.match(state.rates.innerHTML, /86\.25/);
  assert.match(state.fields.get('fx-peek').textContent, /86,25/);
  assert.equal(state.runtime._fxTest.state.loading, null);
});

test('late failure cannot mark a newer successful snapshot stale', () => {
  const state = fixture();
  state.runtime._todayFxApply(quote(86.25, 101), 2);
  assert.equal(state.runtime._todayFxApply({ ok: false }, 1), false);
  assert.equal(state.runtime._todayFxData.stale, undefined);
  assert.doesNotMatch(state.rates.innerHTML, /не обновились/);
});

test('an ignored refresh does not leave the source label stuck loading', async () => {
  const state = fixture();
  state.runtime._todayFxApply(quote(86.25, 101), 1);
  const loading = state.runtime.fxLoad(true);
  assert.equal(state.fields.get('fx-src').textContent, 'Обновляю…');
  state.respond(0, quote(85.42, 100));
  await loading;
  assert.match(state.fields.get('fx-src').textContent, /ЦБ РФ на 09\.10\.2026/);
  assert.match(state.rates.innerHTML, /86\.25/);
});

test('an obsolete transport failure does not overwrite the latest success message', async () => {
  const state = fixture();
  const first = state.runtime.fxLoad(true);
  const second = state.runtime.fxLoad(true);
  state.respond(1, quote(86.25, 101));
  await second;
  state.pending[0].reject(new Error('Synthetic late failure'));
  await first;
  assert.deepEqual(state.toasts, ['Курсы обновлены']);
  assert.doesNotMatch(state.fields.get('fx-src').textContent, /не обновились|Обновляю/);
});

test('quotes without a timestamp cannot roll back a dated snapshot', () => {
  const state = fixture();
  state.runtime._todayFxApply(quote(86.25, 101), 1);
  assert.equal(state.runtime._todayFxApply(quote(85.42, 0), 2), false);
  assert.match(state.rates.innerHTML, /86\.25/);
});

test('a newer server timestamp does not lower the request-order watermark', () => {
  const state = fixture();
  state.runtime._todayFxApply(quote(86.25, 101), 10);
  assert.equal(state.runtime._todayFxApply(quote(87.5, 102), 5), true);
  assert.equal(state.runtime._todayFxApplied, 10);
  assert.equal(state.runtime._todayFxApply(quote(85.42, 102), 7), false);
});

test('late Today response renders the current shared quote, not its old copy', async () => {
  const state = fixture();
  // The DOM patch and timer lifecycle are covered by dedicated tests.
  // This VM fixture only tests the shared quote, so render into its fake element.
  state.runtime._patchTodayDOM = (container, markup) => { container.innerHTML = markup; };
  state.runtime._tmTick = () => {};
  const todayLoading = state.runtime.loadToday();
  const refresh = state.runtime.fxLoad(true);
  state.respond(1, quote(86.25, 101));
  await refresh;
  state.respond(0, state.today({ fx: quote(85.42, 100), rates: { USD: 85.42 } }));
  await todayLoading;
  assert.match(state.fields.get('today-list').innerHTML, /86\.25/);
  assert.doesNotMatch(state.fields.get('today-list').innerHTML, /85\.42/);
});

test('fresh shared rates avoid duplicate client fetches', async () => {
  const state = fixture();
  state.runtime._todayFxApply(quote(), 1);
  await state.runtime.fxLoad(false);
  assert.equal(state.pending.length, 0);
});

test('a stale quote is retried and can recover', async () => {
  const state = fixture();
  state.runtime._todayFxApply(quote(85.47, 100, { stale: true }), 1);
  const loading = state.runtime.fxLoad(false);
  state.respond(0, quote(86.25, 101));
  await loading;
  assert.doesNotMatch(state.rates.innerHTML, /не обновились/);
  assert.match(state.rates.innerHTML, /86\.25/);
});

test('same-sized currency lists are refreshed when their codes change', () => {
  const state = fixture();
  state.runtime._todayFxApply(quote(85.47, 100, { rates: { RUB: 1, USD: 85.47, EUR: 96.15 } }), 1);
  state.runtime._todayFxApply(quote(86.25, 101, { rates: { RUB: 1, USD: 86.25, CNY: 12.5 } }), 2);
  assert.deepEqual(state.fields.get('fx-from').options.map(option => option.value), ['RUB', 'USD', 'CNY']);
});

test('source metadata and currency names are escaped as text', () => {
  const state = fixture();
  const markup = '<img src=x onerror=alert(1)>';
  state.runtime._todayFxApply(quote(85.47, 100, { source: markup, date: markup, names: { USD: markup } }), 1);
  for (const content of [state.rates.innerHTML, state.fields.get('fx-src').innerHTML, state.fields.get('fx-from').innerHTML]) {
    assert.doesNotMatch(content, /<img/);
    assert.match(content, /&lt;img/);
  }
});

test('converter calculations and amount parsing remain available', () => {
  const state = fixture();
  state.runtime._todayFxApply(quote(), 1);
  assert.equal(state.runtime._fxTest.parseAmount('1 500,5'), 1500.5);
  assert.equal(state.runtime._fxTest.parseAmount('2к'), 2000);
  assert.equal(state.runtime._fxTest.parseAmount('100*3'), 300);
  assert.equal(state.runtime._fxTest.parseAmount('not a number'), null);
  assert.equal(state.runtime._fxTest.fmt(85.475), '85,48');
});

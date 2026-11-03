'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const a = html.indexOf('async function pauseRem(id) {');
const b = html.indexOf('async function skipRem(id) {', a);
assert.ok(a >= 0 && b > a, 'таймер паузы должен быть доступен в MiniApp');
const code = html.slice(a, b);

function fixture(record = { id: 42, status: 'active' }, result = { ok: true }) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://example.test', runScripts: 'dangerously'
  });
  const w = dom.window, requests = [], toasts = [];
  w._remsCache = [record];
  w.toast = message => toasts.push(message);
  w.loadReminders = async () => {};
  w.fetch = async (url, options) => {
    requests.push({ url, options });
    return { ok: true, json: async () => result };
  };
  w.eval(code);
  return { w, requests, toasts, close: () => w.close() };
}

test('календарь отправляет дату паузы на API и закрывается после успеха', async () => {
  const f = fixture();
  try {
    f.w.openRemPauseUntil(42);
    const input = f.w.document.querySelector('#rem-pause-until-date');
    assert.ok(input);
    assert.equal(input.type, 'datetime-local');
    const later = new Date(Date.now() + 7 * 86400000);
    input.value = f.w._remMoscowDateTime(later);
    f.w.document.querySelector('#rem-pause-until-overlay form')
      .dispatchEvent(new f.w.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].url, '/api/reminders/42/pause');
    assert.equal(f.requests[0].options.method, 'POST');
    assert.deepEqual(JSON.parse(f.requests[0].options.body), { until: input.value });
    assert.equal(f.w.document.querySelector('#rem-pause-until-overlay'), null);
  } finally { f.close(); }
});

test('ошибка API не закрывает диалог и не сообщает об успехе', async () => {
  const f = fixture({ id: 42, status: 'active' }, { ok: false, error: 'Отказано' });
  try {
    f.w.openRemPauseUntil(42);
    const input = f.w.document.querySelector('#rem-pause-until-date');
    input.value = f.w._remMoscowDateTime(new Date(Date.now() + 7 * 86400000));
    f.w.document.querySelector('form').dispatchEvent(
      new f.w.Event('submit', { bubbles: true, cancelable: true })
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(f.w.document.querySelector('#rem-pause-until-overlay'));
    assert.ok(f.toasts.some(message => message.includes('Отказано')));
  } finally { f.close(); }
});

test('чужое напоминание нельзя открыть для настройки', () => {
  const f = fixture();
  try {
    f.w.openRemPauseUntil(999);
    assert.equal(f.w.document.querySelector('#rem-pause-until-overlay'), null);
  } finally { f.close(); }
});

test('UI показывает срок и не убирает существующую бессрочную паузу', () => {
  assert.match(html, /pause_until_utc_ts/);
  assert.match(html, /openRemPauseUntil\(\$\{r\.id\}\)/);
  assert.match(html, /onclick="pauseRem\(\$\{r\.id\}\)"/);
  assert.match(html, /onclick="resumeRem\(\$\{r\.id\}\)"/);
});

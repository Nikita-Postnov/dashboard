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


test('snooze checks receipt and cannot submit the same record twice',async()=>{
 const dom=new JSDOM('<div id="rem-42"><div class="rem-snooze"><button>+1ч</button></div></div>',{url:'https://example.test',runScripts:'dangerously'});
 const w=dom.window,calls=[],toasts=[];let release;
 w.toast=x=>toasts.push(x);w.loadReminders=async()=>{};
 const pending=new Promise(r=>release=r);w.fetch=async(url,opt)=>{calls.push({url,opt});return pending;};
 const start=html.indexOf('function _mskDatetimeStr(d) {');
 const end=html.indexOf('// Сохраняет позицию прокрутки',start);
 w.eval(html.slice(start,end));
 const due=Math.floor(Date.now()/1000)+3600;
 const saving=w.snoozeMin(42,60,due);await w.snoozeMin(42,60,due);
 assert.equal(calls.length,1);assert.equal(JSON.parse(calls[0].opt.body).expected_next_run_utc_ts,due);
 assert.equal(w.document.querySelector('button').disabled,true);
 release({ok:false,json:async()=>({ok:false,error:'Срок изменён'})});await saving;
 assert.match(toasts.at(-1),/Срок изменён/);assert.equal(w.document.querySelector('button').disabled,false);
 dom.window.close();
});

test('skip submits only the displayed occurrence and waits for confirmation',async()=>{
 const dom=new JSDOM('<div id="rem-42"><button data-rem-skip>Skip</button></div>',{url:'https://example.test',runScripts:'dangerously'});
 const w=dom.window,calls=[],toasts=[],due=Math.floor(Date.now()/1000)+3600;let release;
 w._remsCache=[{id:42,next_run_utc_ts:due,status:'active'}];w.confirm=()=>true;
 w.toast=x=>toasts.push(x);w.loadReminders=async()=>{};
 const pending=new Promise(r=>release=r);w.fetch=async(url,opt)=>{calls.push({url,opt});return pending;};
 const start=html.indexOf('function _mskDatetimeStr(d) {');
 w.eval(html.slice(start,html.indexOf('// Сохраняет позицию прокрутки',start))+
        html.slice(html.indexOf('async function skipRem(id) {'),html.indexOf('async function resumeRem(id) {')));
 const first=w.skipRem(42);await w.skipRem(42);
 assert.equal(calls.length,1);assert.equal(calls[0].url,'/api/reminders/42/skip?expected_next_run_utc_ts='+due);
 release({ok:true,json:async()=>({ok:true,next_run:due+86400})});await first;
 assert.match(toasts.at(-1),/Следующее:/);assert.equal(w.document.querySelector('button').disabled,false);
 dom.window.close();
});

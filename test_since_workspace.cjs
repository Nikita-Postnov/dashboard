const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const workspace = fs.readFileSync(path.join(__dirname, 'miniapp_workspace.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');

test('elapsed dates are a separately registered Today workspace block', () => {
  assert.match(html, /id="since-box"/);
  assert.match(html, /📆 С даты прошло/);
  assert.match(workspace, /'countdown','since','fx'/);
  assert.match(workspace, /'cd-box','since-box','fx-box'/);
  assert.match(workspace, /'Отсчёты','С даты прошло','Валюты'/);
  assert.match(workspace, /today\.hidden\.includes\(id\)/);
});

function elapsedPage(items) {
  const {JSDOM} = require('jsdom');
  const box = html.match(/<details id="since-box"[\s\S]*?<\/details>/)[0];
  const script = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), m=>m[1])
    .find(source=>/window\.sinceLoad\s*=/.test(source));
  const dom = new JSDOM('<body data-np-view="today"><details id="cd-box"></details>' + box + '</body>',
    {url:'https://miniapp.test', runScripts:'outside-only'});
  const w = dom.window, NativeDate = w.Date;
  let now = new NativeDate(2026, 11, 2, 12).getTime();
  w.Date = class extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
  };
  let refresh;
  w.setInterval = fn => { refresh = fn; };
  w.confirm = () => true;
  w.fetch = async () => ({json:async()=>({ok:true, items:items.slice()})});
  w.eval(script);
  return {w, items, el:id=>w.document.getElementById(id),
    nextDay() { now = new NativeDate(2026, 11, 3, 12).getTime(); refresh(); }};
}

test('collapsed elapsed summary shows the first displayed event and the same duration as its card', async () => {
  const f = elapsedPage([
    {id:1,title:'Без даты',date:'invalid'},
    {id:2,title:'Проект <А> & Б',date:'2026-09-26'},
    {id:3,title:'Встреча',date:'2026-12-01'}
  ]);
  try {
    await f.w.sinceLoad();
    const peek = f.el('since-peek'), list = f.el('since-list');
    assert.equal(f.el('since-box').open, false);
    assert.equal(peek.textContent, 'Проект <А> & Б — 2 месяца 6 дней');
    assert.equal(list.querySelector('.cd-left b').textContent, '2 месяца 6 дней');
    assert.match(list.textContent, /Всего 67 дней/);
    f.nextDay();
    assert.equal(peek.textContent, 'Проект <А> & Б — 2 месяца 7 дней');
    f.el('since-box').open = true;
    assert.equal(list.querySelector('.cd-left b').textContent, '2 месяца 7 дней');
    f.items.splice(0, 2);
    await f.w.sinceDelete(2);
    assert.equal(peek.textContent, 'Встреча — 2 дня');
    f.items.length = 0;
    await f.w.sinceDelete(3);
    assert.equal(peek.textContent, '');
  } finally { f.w.close(); }
});

test('adding or editing an elapsed date updates the summary immediately, including zero days', async () => {
  const f = elapsedPage([]);
  try {
    await f.w.sinceLoad();
    assert.equal(f.el('since-peek').textContent, '');
    for (const [id, title, date, expected] of [
      [0, 'Старт', '2026-12-02', 'Старт — 0 дней'],
      [1, 'Новый старт', '2025-11-01', 'Новый старт — 1 год 1 месяц 1 день']
    ]) {
      f.w.sinceForm(id);
      f.el('since-title').value = title;
      f.el('since-date').value = date;
      f.items[0] = {id:1, title, date};
      await f.w.sinceSave(id);
      assert.equal(f.el('since-peek').textContent, expected);
    }
  } finally { f.w.close(); }
});

test('elapsed summary follows Today when the countdown is hidden in workspace settings', async () => {
  const f = elapsedPage([{id:1,title:'Старт',date:'2026-12-01'}]);
  try {
    await f.w.sinceLoad();
    f.el('cd-box').hidden = true;
    const body = f.w.document.body, box = f.el('since-box');
    body.dataset.npView = 'notes';
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.w.getComputedStyle(box).display, 'none');
    body.dataset.npView = 'today';
    await new Promise(resolve=>setImmediate(resolve));
    assert.notEqual(f.w.getComputedStyle(box).display, 'none');
    assert.equal(f.el('since-peek').textContent, 'Старт — 1 день');
  } finally { f.w.close(); }
});

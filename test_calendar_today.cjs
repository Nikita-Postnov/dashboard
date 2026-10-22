const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('miniapp.html','utf8');

test('Кнопка Сегодня присутствует в календаре', () => {
  assert.match(html, /id="cal-today-btn"/);
  assert.match(html, /onclick="calToday\(\)"/);
});

test('Сегодня возвращает текущий месяц и год', () => {
  const match = html.match(
    /function calToday\(\) \{[\s\S]*?\n\}/
  );
  assert.ok(match);

  let calls = 0;
  const code = `
    let calYear = 2027;
    let calMonth = 12;
    ${match[0]}
    calToday();
    globalThis.result = {year:calYear,month:calMonth};
  `;

  const context = {
    Date,
    loadCalendar: () => calls++
  };
  vm.runInNewContext(code, context);

  const now = new Date();
  assert.equal(context.result.year, now.getFullYear());
  assert.equal(context.result.month, now.getMonth()+1);
  assert.equal(calls,1);
});

test('Кнопка не меняет настройку производственного календаря', () => {
  const functionBody = html.match(
    /function calToday\(\) \{([\s\S]*?)\n\}/
  )?.[1];
  assert.ok(functionBody);
  assert.doesNotMatch(functionBody,/npProdEnabled\s*=/);
});

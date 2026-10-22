const test = require('node:test');
const assert = require('node:assert/strict');
const calendar = require('node:vm');
const fs = require('node:fs');

const context = {
  Date,
  globalThis: {}
};
calendar.runInNewContext(
  fs.readFileSync('production_calendar.js','utf8'),
  context
);
const c = context.globalThis.NPProductionCalendar;

test('Доступны утверждённые годы', () => {
  assert.deepEqual(Array.from(c.availableYears()), [2026,2027]);
  assert.equal(c.dayInfo(2028,1,1), null);
});

test('Переносы 2026 года', () => {
  assert.equal(c.dayInfo(2026,1,9).working,false);
  assert.equal(c.dayInfo(2026,12,31).working,false);
  assert.equal(c.dayInfo(2026,5,11).working,false);
});

test('Переносы 2027 года', () => {
  assert.equal(c.dayInfo(2027,2,20).working,true);
  assert.equal(c.dayInfo(2027,2,20).hours,7);
  assert.equal(c.dayInfo(2027,2,22).working,false);
  assert.equal(c.dayInfo(2027,11,5).working,false);
  assert.equal(c.dayInfo(2027,12,31).working,false);
});

test('Подсчёт дней и часов', () => {
  const month = c.monthInfo(2027,2);
  assert.equal(month.working + month.off,28);
  assert.equal(month.hours,month.working*8-month.short);
});

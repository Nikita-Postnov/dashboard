const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('miniapp.html', 'utf8');
const start = html.indexOf('var head = d.partial');
const end = html.indexOf("if(d.status==='variant')", start);

test('partial results never use a confirmed verdict', () => {
  assert.ok(start > 0 && end > start);
  const code = html.slice(start, end);
  assert.match(code, /d\.partial/);
  assert.match(code, /проверка неполная: ошибок не обнаружено/);
  assert.match(code, /проверка неполная: возможны ошибки/);
  assert.match(code, /: d\.correct/);
});

test('complete results retain ordinary verdicts', () => {
  const code = html.slice(start, end);
  assert.match(code, /ошибок не найдено/);
  assert.match(code, /пишется по-разному/);
});

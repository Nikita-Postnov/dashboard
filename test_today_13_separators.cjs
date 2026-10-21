const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const js = fs.readFileSync('miniapp_workspace.js', 'utf8');

test('13 разделителей присутствуют в настройках', () => {
  for (let i = 1; i <= 13; i++) {
    assert.ok(js.includes("'separator" + i + "'"));
    assert.ok(js.includes("'Разделитель " + i + "'"));
  }
});

test('разделители создаются и сортируются', () => {
  assert.match(js, /line\.dataset\.workspaceBlock = id/);
  assert.match(js, /order\.indexOf\(id\)/);
});

test('галочки управляют видимостью', () => {
  assert.match(js, /value\.hidden\.push\(id\)/);
  assert.match(js, /today\.hidden\.includes\(id\)/);
});
